import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const sourceRoot = process.argv[2] || process.env.KSG_KERNEL_SOURCE;
if (!sourceRoot) {
  console.error('Usage: npm run test:kernel-source -- /path/to/kernel/source-with-compile-commands');
  process.exit(1);
}
const temporary = await mkdtemp(join(tmpdir(), 'struct-kernel-source-'));
try {
  const root = await realpath(sourceRoot);
  await build({ entryPoints: ['src/CompilationDatabase.ts', 'src/ClangParser.ts', 'src/HeaderContexts.ts'], outdir: temporary, bundle: true, platform: 'node', format: 'cjs' });
  const require = createRequire(import.meta.url);
  const { CompilationDatabaseReader, normalizeCompileEntry } = require(join(temporary, 'CompilationDatabase.js'));
  const { ClangParser } = require(join(temporary, 'ClangParser.js'));
  const { HeaderContextIndex } = require(join(temporary, 'HeaderContexts.js'));
  const db = await new CompilationDatabaseReader().read(join(root, 'compile_commands.json'));
  const local = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const python = process.env.KSG_PYTHON || (existsSync(local) ? local : 'python3');
  const parser = new ClangParser(python, resolve('parser/clang_parser.py'));
  const index = new HeaderContextIndex();
  const scenarios = [
    { header: 'include/linux/pci.h', tu: 'drivers/pci/pci-driver.c', rootType: 'pci_driver', types: ['pci_driver', 'pci_dev', 'device_driver', 'bus_type'] },
    { header: 'drivers/net/ethernet/intel/e1000e/e1000.h', tu: 'drivers/net/ethernet/intel/e1000e/netdev.c', rootType: 'e1000_adapter', types: ['e1000_adapter', 'net_device'] },
  ];
  const results = [];
  for (const scenario of scenarios) {
    const entry = db.entries.find((entry) => entry.file === join(root, scenario.tu));
    if (!entry) { results.push({ ...scenario, status: 'skipped', reason: 'No compilation record in this configuration' }); continue; }
    const file = join(root, scenario.header);
    const start = Date.now();
    const contexts = await index.find(db, file);
    if (!contexts.entries.some((candidate) => candidate.index === entry.index)) throw new Error(`Kbuild dependency lookup missed ${scenario.tu}`);
    const normalized = await normalizeCompileEntry(db, entry);
    const { dataset } = await parser.parse({ filePath: file, content: await readFile(file, 'utf8'), translationUnit: entry.file,
      arguments: normalized.arguments, cwd: normalized.context.directory, compilation: normalized.context,
      clangPath: process.env.KSG_CLANG || 'clang', unsavedFiles: [] });
    const types = scenario.types.map((name) => {
      const type = dataset.structs.find((record) => record.name === name);
      if (!type?.sizeBits) throw new Error(`Missing complete ${name} in ${scenario.tu}`);
      return { name, sizeBytes: type.sizeBits / 8, fields: type.fields.length };
    });
    results.push({ ...scenario, status: 'passed', elapsedMs: Date.now() - start,
      records: dataset.structs.length, contextCandidates: contexts.entries.length, contextEvidence: contexts.evidence,
      architecture: dataset.architecture, configHeaders: dataset.compilation.configHeaders, types });
  }
  if (!results.some((result) => result.status === 'passed')) throw new Error('Neither PCI nor e1000e has a compilation record; build the relevant objects first.');
  const config = await readFile(join(root, '.config'), 'utf8').catch(() => '');
  const report = { sourceRoot: root, compileRecords: db.entries.length,
    debugInfoDisabled: /^CONFIG_DEBUG_INFO_NONE=y$/m.test(config), results };
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/kernel-source-verification.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { await rm(temporary, { recursive: true, force: true }); }
