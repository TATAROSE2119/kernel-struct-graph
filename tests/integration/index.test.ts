import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { ClangParser, type ClangRequest } from '../../src/ClangParser';

let directory: string;
let parser: ClangParser;
let indexPath: string;
const python = process.env.KSG_PYTHON || (existsSync('.venv/bin/python') ? resolve('.venv/bin/python') : 'python3');
beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'ksg-index-')));
  await mkdir(join(directory, 'cache'));
  indexPath = join(directory, 'cache/index.sqlite');
  parser = new ClangParser(python, resolve('parser/clang_parser.py'));
});
afterEach(async () => { parser.dispose(); await rm(directory, { recursive: true, force: true }); });
function request(file: string, content: string, args: string[] = []): ClangRequest {
  return { filePath: join(directory, file), content, arguments: ['-x', 'c', '-std=gnu11', ...args], cwd: directory, clangPath: 'clang', unsavedFiles: [] };
}

describe('persistent analysis and SQLite workspace index', () => {
  it('reuses translation units and catalogs for different positions, then invalidates changed headers', async () => {
    await writeFile(join(directory, 'types.h'), 'struct a { int n; }; struct b { struct a child; };');
    const source = '#include "types.h"\nvoid f(struct b *p) { (void)p; (void)p->child; }';
    await writeFile(join(directory, 'source.c'), source);
    const input = request('source.c', source);
    const first = await parser.parse({ ...input, target: { offsetBytes: source.indexOf('(void)p') + 6 } });
    const nextInput = { ...input, target: { offsetBytes: source.indexOf('child') } };
    const next = await parser.parse(nextInput);
    expect(next.stats!.servicePid).toBe(first.stats!.servicePid);
    expect(next.stats!.parseCount).toBe(first.stats!.parseCount);
    expect(next.stats!.catalogCacheHits).toBeGreaterThan(first.stats!.catalogCacheHits);
    await writeFile(join(directory, 'types.h'), 'struct a { long n[5]; }; struct b { struct a child; };');
    const changed = await parser.parse(nextInput);
    expect(changed.stats!.parseCount).toBeGreaterThan(next.stats!.parseCount);
    expect(changed.dataset.structs.find((record) => record.name === 'a')!.sizeBits).toBe(320);
  }, 30_000); // Include cold native-library startup in this first integration test.

  it('persists configuration variants, reverse references, freshness and incremental cache results across worker restarts', async () => {
    const header = join(directory, 'types.h');
    await writeFile(header, 'struct item { int n; }; struct owner { struct item *ptr; };');
    const source = '#include "types.h"\nstruct owner root;';
    await writeFile(join(directory, 'source.c'), source);
    const wide = request('source.c', source, ['--target=x86_64-unknown-linux-gnu']);
    const narrow = request('source.c', source, ['--target=i386-unknown-linux-gnu']);
    const run = (input: ClangRequest) => parser.request('index', { indexPath, request: input, expectedTypes: ['item', 'owner'] });
    expect((await run(wide)).summary.status).toBe('passed');
    expect((await run(narrow)).summary.status).toBe('passed');
    expect((await run(wide)).summary.status).toBe('cached');
    const types = await parser.request('queryIndex', { indexPath, kind: 'types', name: 'owner' });
    expect(types.results).toHaveLength(2);
    expect(new Set(types.results.map((record: any) => record.sizeBits))).toEqual(new Set([32, 64]));
    const reverse = await parser.request('queryIndex', { indexPath, kind: 'reverse', usr: 'c:@S@item' });
    expect(reverse.results).toHaveLength(2);
    expect(reverse.results.every((item: any) => item.member === 'ptr')).toBe(true);
    parser.dispose();
    parser = new ClangParser(python, resolve('parser/clang_parser.py'));
    expect((await run(wide)).summary.status).toBe('cached');
    await writeFile(header, 'struct item { long n[4]; }; struct owner { struct item *ptr; };');
    const stale = await parser.request('queryIndex', { indexPath, kind: 'types', name: 'item' });
    expect(stale.results).toHaveLength(0);
    expect(stale.coverage.staleContexts).toBe(2);
    expect((await run(wide)).summary.status).toBe('passed');
    expect((await parser.request('queryIndex', { indexPath, kind: 'types', name: 'item' })).results[0].sizeBits).toBe(256);
  });

  it('indexes ownership, callback bindings and bounded cross-function effects with source evidence', async () => {
    const source = await readFile(resolve('examples/kernel_patterns.c'), 'utf8');
    await writeFile(join(directory, 'source.c'), source);
    const input = { ...request('source.c', source), analysis: { relationships: true } };
    const indexed = await parser.request('index', { indexPath, request: input });
    expect(indexed.summary.status).toBe('passed');
    const ownership = await parser.request('queryIndex', { indexPath, kind: 'relations', usr: 'c:@S@driver', member: 'work' });
    expect(ownership.results.some((item: any) => item.category === 'ownership' && item.kind === 'container-of')).toBe(true);
    const flows = await parser.request('queryIndex', { indexPath, kind: 'flows', usr: 'c:@S@driver', member: 'count' });
    expect(flows.results[0].path.map((step: any) => step.callee.name)).toEqual(['forward_value', 'set_value']);
    expect(flows.results[0].effects[0].mode).toBe('write');
    const callbacks = await parser.request('queryIndex', { indexPath, kind: 'relations', usr: 'c:@S@operations', member: 'probe' });
    const binding = callbacks.results.find((item: any) => item.category === 'callbacks');
    const definitions = await parser.request('queryIndex', { indexPath, kind: 'functions', usr: binding.target.usr });
    expect(definitions.results[0].file).toBe(join(directory, 'source.c'));
    expect(definitions.results[0].name).toBe('sample_probe');
  });

  it('does not commit unsaved buffers to the durable workspace index', async () => {
    await writeFile(join(directory, 'source.c'), 'struct disk { int n; };');
    const dirty = await parser.request('index', { indexPath, request: request('source.c', 'struct dirty { long n; };') });
    expect(dirty.summary.status).toBe('snapshot-only');
    const types = await parser.request('queryIndex', { indexPath, kind: 'types', name: '' });
    expect(types.results).toHaveLength(0);
  });

  it('traces direct argument forwarding across source files and keeps distinct command-line configurations separate', async () => {
    await writeFile(join(directory, 'common.h'), 'struct item { int count; }; void forward(int *value); void set(int *value);');
    const sources = {
      'caller.c': '#include "common.h"\nvoid caller(struct item *p) { forward(&p->count); }',
      'forward.c': '#include "common.h"\nvoid forward(int *value) { set(value); }',
      'setter.c': '#include "common.h"\nvoid set(int *value) { *value = 7; }',
    };
    for (const [file, source] of Object.entries(sources)) await writeFile(join(directory, file), source);
    for (const [file, source] of Object.entries(sources)) {
      await parser.request('index', { indexPath, request: { ...request(file, source), analysis: { relationships: true } } });
    }
    const query = () => parser.request('queryIndex', { indexPath, kind: 'flows', usr: 'c:@S@item', member: 'count' });
    const flow = (await query()).results[0];
    expect(flow.path.map((step: any) => step.callee.name)).toEqual(['forward', 'set']);
    expect(flow.effects[0].mode).toBe('write');
    expect(flow.effects[0].source.file).toBe(join(directory, 'setter.c'));
    const relations = await parser.request('queryIndex', { indexPath, kind: 'relations', usr: 'c:@S@item', member: 'count' });
    const call = relations.results.find((item: any) => item.category === 'calls');
    expect(call.targetDefinitions[0].file).toBe(join(directory, 'forward.c'));
    await parser.request('invalidateIndex', { indexPath });
    await parser.request('index', { indexPath, request: { ...request('caller.c', sources['caller.c'], ['-DOTHER=1']), analysis: { relationships: true } } });
    for (const file of ['forward.c', 'setter.c'] as const) {
      await parser.request('index', { indexPath, request: { ...request(file, sources[file]), analysis: { relationships: true } } });
    }
    expect((await query()).results.every((item: any) => !item.effects?.length)).toBe(true);
  });

  it('invalidates database revisions, reuses unchanged normalized contexts and prunes removed compilation records', async () => {
    const source = 'struct item { int value; }; int declared(int); int defined(int value) /* body */ { return value; }';
    await writeFile(join(directory, 'source.c'), source);
    const databasePath = join(directory, 'cache/compile_commands.json');
    await writeFile(databasePath, '[]');
    const input = { ...request('source.c', source), compilation: { mode: 'database' as const, database: databasePath, directory, translationUnit: join(directory, 'source.c'), removedArguments: [] } };
    const first = await parser.request('index', { indexPath, databasePath, request: input });
    expect((await parser.request('queryIndex', { indexPath, kind: 'functions', usr: 'c:@F@defined' })).results).toHaveLength(1);
    expect((await parser.request('queryIndex', { indexPath, kind: 'functions', usr: 'c:@F@declared' })).results).toHaveLength(0);
    await writeFile(databasePath, '[ ]');
    expect((await parser.request('queryIndex', { indexPath, kind: 'types', name: 'item' })).results).toHaveLength(0);
    expect((await parser.request('index', { indexPath, databasePath, request: input })).summary.status).toBe('cached');
    await parser.request('pruneIndex', { indexPath, databasePath, keys: [] });
    expect((await parser.request('queryIndex', { indexPath, kind: 'types', name: 'item' })).results).toHaveLength(0);
    expect(first.summary.contextKey).toBeTruthy();
  });

  it('restarts the worker after cancellation and can complete the next analysis', async () => {
    const input = request('source.c', 'struct item { int n; };');
    const first = await parser.parse(input);
    const controller = new AbortController();
    const pending = parser.parse({ ...input, content: Array.from({ length: 10000 }, (_, i) => `struct item_${i} { long n[8]; };`).join('\n') }, controller.signal);
    const timer = setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toThrow('cancelled');
    clearTimeout(timer);
    const next = await parser.parse({ ...input, target: { offsetBytes: 7 } });
    expect(next.dataset.structs[0]!.name).toBe('item');
    expect(next.stats!.servicePid).not.toBe(first.stats!.servicePid);
  });

  it('keeps same-name private tags in separate translation units when querying a selected definition', async () => {
    const sources = {
      'one.c': 'struct item { int value; }; struct left { struct item *ptr; }; void f(struct item *p) { p->value = 1; }',
      'two.c': 'struct item { long value[4]; }; struct right { struct item *ptr; }; void g(struct item *p) { p->value[0] = 2; }',
    };
    for (const [file, source] of Object.entries(sources)) await writeFile(join(directory, file), source);
    for (const [file, source] of Object.entries(sources)) await parser.request('index', { indexPath, request: { ...request(file, source), analysis: { relationships: true } } });
    const types = (await parser.request('queryIndex', { indexPath, kind: 'types', name: 'item' })).results;
    expect(types).toHaveLength(2);
    expect(types[0].id).toBe(types[1].id); // Clang USRs alone do not distinguish private C tags.
    const selected = types.find((item: any) => item.sizeBits === 32);
    const reverse = await parser.request('queryIndex', { indexPath, kind: 'reverse', usr: selected.id, variantId: selected.variantId });
    expect(reverse.results.map((item: any) => item.owner.name)).toEqual(['left']);
    const relations = await parser.request('queryIndex', { indexPath, kind: 'relations', usr: selected.id, variantId: selected.variantId, member: 'value' });
    expect(relations.results).toHaveLength(1);
    expect(relations.results[0].source.file).toBe(join(directory, 'one.c'));
  });
});
