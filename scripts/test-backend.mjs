import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const rootArg = process.argv[2] || process.env.KSG_KERNEL_SOURCE;
if (!rootArg) throw new Error('Usage: npm run test:backend -- /path/to/configured/kernel');
const temporary = await mkdtemp(join(tmpdir(), 'ksg-backend-'));
let parser;
try {
  const root = await realpath(rootArg);
  await build({ entryPoints: ['src/WorkspaceIndex.ts', 'src/ClangParser.ts'], outdir: temporary, bundle: true, platform: 'node', format: 'cjs' });
  const require = createRequire(import.meta.url);
  const { WorkspaceIndex } = require(join(temporary, 'WorkspaceIndex.js'));
  const { ClangParser } = require(join(temporary, 'ClangParser.js'));
  parser = new ClangParser(process.env.KSG_PYTHON || (existsSync('.venv/bin/python') ? resolve('.venv/bin/python') : 'python3'), resolve('parser/clang_parser.py'));
  await mkdir('artifacts/backend-cache', { recursive: true });
  const index = new WorkspaceIndex(parser, resolve('artifacts/backend-cache/kernel-index.sqlite'), { clangPath: process.env.KSG_CLANG || 'clang', extraArguments: [] });
  const runs = [];
  for (const relationships of [false, true]) {
    for (const phase of ['incremental-build', 'warm-reuse']) {
      const report = await index.build(join(root, 'compile_commands.json'), { relationships,
        progress: (done, total, entry) => console.log(`${relationships ? 'relations' : 'types'} ${phase} ${done}/${total} ${entry.file.slice(root.length + 1)}`) });
      runs.push({ phase, ...report });
      console.log(JSON.stringify({ phase, relationships, completed: report.completed, passed: report.passed, cached: report.cached, failed: report.failed, elapsedMs: report.elapsedMs }));
    }
  }
  const layouts = await index.verifyLayouts();
  const types = await index.query('types', { name: 'pci_driver' });
  const record = types.results.find((item) => item.name === 'pci_driver');
  const reverse = record ? await index.query('reverse', { usr: record.id, limit: 5 }) : undefined;
  const relations = record ? await index.query('relations', { usr: record.id, limit: 10 }) : undefined;
  const binary = record ? await index.verifyBinary(join(root, 'vmlinux'), record) : undefined;
  const report = { sourceRoot: root, runs, layouts, indexQueries: { types: types.results.map(({ fields, ...item }) => ({ ...item, fields: fields.length })), reverse, relations }, binary };
  await writeFile('artifacts/backend-validation.json', JSON.stringify(report, null, 2) + '\n');
  if (runs.some((run) => run.failed || run.cancelled) || layouts.checks?.some((check) => check.status !== 'passed')) process.exitCode = 1;
} finally { parser?.dispose(); await rm(temporary, { recursive: true, force: true }); }
