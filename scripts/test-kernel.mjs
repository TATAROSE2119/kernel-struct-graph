import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';

const execute = promisify(execFile);
const headers = process.argv[2] || process.env.KSG_KERNEL_HEADERS;
if (!headers) {
  console.error('Usage: npm run test:kernel -- /path/to/configured/kernel/build\nRequires make, its matching compiler, Clang, Python/libclang and pahole.');
  process.exit(1);
}
const directory = await mkdtemp(join(tmpdir(), 'struct-graph-kernel-'));
try {
  const kernel = await realpath(headers);
  const source = join(directory, 'probe.c');
  await writeFile(source, '#include <linux/pci.h>\nstruct pci_driver struct_graph_probe;\n');
  await writeFile(join(directory, 'Makefile'), 'obj-m += probe.o\nccflags-y += -g\n');
  await execute('make', ['-C', kernel, `M=${directory}`, 'V=1', 'probe.o'], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  const saved = (await readFile(join(directory, '.probe.o.cmd'), 'utf8')).split('\n')[0].split(' := ')[1];
  const end = saved?.indexOf(source);
  if (end === undefined || end < 0) throw new Error('Kbuild did not produce a recognizable C compilation record.');
  // Kbuild appends objtool after the compilation. Keep precisely the compiler
  // invocation ending at our known input path, like gen_compile_commands.py.
  const command = saved.slice(0, end + source.length);
  const dbPath = join(directory, 'compile_commands.json');
  await writeFile(dbPath, JSON.stringify([{ directory: kernel, file: source, command }]));
  await build({ entryPoints: ['src/CompilationDatabase.ts', 'src/ClangParser.ts'], outdir: join(directory, 'tools'), bundle: true, platform: 'node', format: 'cjs' });
  const require = createRequire(import.meta.url);
  const { CompilationDatabaseReader, normalizeCompileEntry } = require(join(directory, 'tools/CompilationDatabase.js'));
  const { ClangParser } = require(join(directory, 'tools/ClangParser.js'));
  const db = await new CompilationDatabaseReader().read(dbPath);
  const normalized = await normalizeCompileEntry(db, db.entries[0]);
  const local = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  const python = process.env.KSG_PYTHON || (existsSync(local) ? local : 'python3');
  const start = Date.now();
  const { dataset } = await new ClangParser(python, resolve('parser/clang_parser.py')).parse({
    filePath: source, content: await readFile(source, 'utf8'), translationUnit: source,
    arguments: normalized.arguments, cwd: kernel, compilation: normalized.context,
    clangPath: process.env.KSG_CLANG || 'clang', unsavedFiles: [],
  });
  const elapsedMs = Date.now() - start;
  const verified = [];
  for (const name of ['pci_driver', 'device_driver', 'bus_type']) {
    const record = dataset.structs.find((item) => item.name === name);
    if (!record) throw new Error(`Clang did not find ${name}`);
    const { stdout } = await execute('pahole', ['-C', name, join(directory, 'probe.o')], { maxBuffer: 4 * 1024 * 1024 });
    const size = Number(stdout.match(/\/\* size: (\d+)/)?.[1]);
    if (record.sizeBits !== size * 8) throw new Error(`${name}: Clang sizeof ${record.sizeBits / 8} != DWARF ${size}`);
    for (const field of record.fields) {
      const escaped = field.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const namePattern = new RegExp(`\\b${escaped}\\b`);
      const lines = stdout.split('\n').filter((line) => namePattern.test(line) && /\/\*\s*\d+\s+\d+\s*\*\//.test(line));
      if (lines.length !== 1) throw new Error(`${name}.${field.name}: ambiguous or missing pahole field`);
      const match = lines[0].match(/\/\*\s*(\d+)\s+(\d+)\s*\*\//);
      if (field.offsetBits !== Number(match[1]) * 8 || field.sizeBits !== Number(match[2]) * 8) {
        throw new Error(`${name}.${field.name}: Clang and DWARF layout differ`);
      }
    }
    verified.push({ name, sizeBytes: size, fieldsChecked: record.fields.length });
  }
  const report = { kernelBuild: kernel, architecture: dataset.architecture, parserVersion: dataset.parserVersion,
    compiler: normalized.context.compiler, configHeaders: dataset.compilation.configHeaders,
    elapsedMs, parsedRecords: dataset.structs.length, verified };
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/kernel-layout-verification.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  if (error.stderr) console.error(error.stderr.slice(-4000));
  process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
