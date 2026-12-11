import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { ClangParser, type ClangRequest } from '../../src/ClangParser';

let directory: string;
let parser: ClangParser;
let indexPath: string;
const python = process.env.KSG_PYTHON || (existsSync('.venv/bin/python') ? resolve('.venv/bin/python') : 'python3');
const runPython = promisify(execFile);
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

function indexRecord(file: string, content: string, args?: string[]) {
  return parser.request('index', { indexPath, request: request(file, content, args) });
}

function queryLayoutIndex(kind: 'conflicts' | 'resolve', values: Record<string, unknown> = {}) {
  return parser.request('queryIndex', { indexPath, kind, ...values });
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

  it('migrates a legacy records table and groups equal layouts across TUs by digest', async () => {
    await runPython(python, ['-c', [
      'import sqlite3, sys', 'db = sqlite3.connect(sys.argv[1])',
      "db.execute('CREATE TABLE records(variant TEXT PRIMARY KEY, usr TEXT, name TEXT, search_name TEXT, body BLOB)')",
      "db.execute('INSERT INTO records VALUES(?,?,?,?,?)', ('legacy', 'usr', 'legacy', 'legacy', b'legacy-record'))",
      'db.commit()',
    ].join('\n'), indexPath]);
    const header = join(directory, 'shared.h');
    await writeFile(header, 'struct entry { int common;\n#ifdef WIDE\nlong variant;\n#endif\n};');
    const source = '#include "shared.h"';
    const sources = { 'one.c': source, 'two.c': `/* Independent TU */\n${source}`, 'three.c': source };
    for (const [file, content] of Object.entries(sources)) await writeFile(join(directory, file), content);
    expect((await indexRecord('one.c', sources['one.c'])).summary.status).toBe('passed');
    expect((await indexRecord('two.c', sources['two.c'])).summary.status).toBe('passed');
    await runPython(python, ['-c', [
      'import sqlite3, sys', 'db = sqlite3.connect(sys.argv[1])',
      'assert db.execute("SELECT layout_digest, body FROM records WHERE variant=\'legacy\'").fetchone() == (None, b"legacy-record")',
      'assert [column[2] for column in db.execute("PRAGMA index_info(record_layout_digest)")] == ["name", "layout_digest"]',
    ].join('\n'), indexPath]);
    expect((await queryLayoutIndex('conflicts')).results).toEqual([]);
    const [first] = (await queryLayoutIndex('conflicts', { names: ['entry', 'missing'], onlyConflicts: false })).results;
    expect(first).toMatchObject({ name: 'entry', hasConflict: false });
    expect(first.variants).toHaveLength(1);
    expect(first.variants[0]).toMatchObject({
      recordKind: 'struct', layoutDigest: expect.stringMatching(/^[a-f0-9]{16}$/), variantId: expect.any(String),
      sizeBits: 32, alignBits: 32, sizeBytes: 4, alignBytes: 4, source: { file: header, line: 1, column: expect.any(Number) },
      occurrences: [expect.objectContaining({ definedAt: { file: header, line: 1, column: expect.any(Number), endLine: 5 } }),
        expect.objectContaining({ definedAt: { file: header, line: 1, column: expect.any(Number), endLine: 5 } })],
    });
    expect(first.variants[0].occurrences.map((occurrence: { tuPath: string }) => occurrence.tuPath).sort())
      .toEqual(['one.c', 'two.c'].map((file) => join(directory, file)));
    const wide = await indexRecord('three.c', source, ['-D', 'WIDE=1', '-DKBUILD_BASENAME=three',
      '-D', 'KBUILD_MODNAME=mod', '-D__KBUILD_MODNAME=mod']);
    expect(wide.summary).toMatchObject({ status: 'passed', activeDefines: ['WIDE=1'], configFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/), indexedAt: expect.any(Number) });
    const [group] = (await queryLayoutIndex('conflicts', { name: 'ntr' })).results;
    expect(group).toMatchObject({ name: 'entry', hasConflict: true });
    expect(group.variants).toHaveLength(2);
    expect(group.variants).toEqual(expect.arrayContaining([expect.objectContaining({
      occurrences: [expect.objectContaining({ tuPath: join(directory, 'three.c'), activeDefines: ['WIDE=1'] })],
    })]));
    expect((await queryLayoutIndex('conflicts', { names: ['entr'], onlyConflicts: false })).results).toEqual([]);
    await writeFile(header, 'struct entry { int updated[100]; };');
    expect((await queryLayoutIndex('conflicts')).results).toEqual([]);
  });

  it('scopes anonymous records to their header and preserves genuine variants of the same declaration', async () => {
    const left = join(directory, 'left', 'layout.h');
    const right = join(directory, 'right', 'layout.h');
    await mkdir(join(directory, 'left'));
    await mkdir(join(directory, 'right'));
    const header = (fields: string) => ['struct owner {', ...Array(100).fill(''), ' union {', fields, ' };', '};'].join('\n');
    await writeFile(left, header('  int value;\n#ifdef WIDE\n  char extension[8];\n#endif'));
    await writeFile(right, header('  char other[3];'));
    const leftSource = '#include "left/layout.h"\n';
    const rightSource = '#include "right/layout.h"\n';
    await writeFile(join(directory, 'left.c'), leftSource);
    await writeFile(join(directory, 'right.c'), rightSource);
    expect((await indexRecord('left.c', leftSource)).summary.status).toBe('passed');
    expect((await indexRecord('right.c', rightSource)).summary.status).toBe('passed');

    const name = 'anonymous@102:2';
    expect((await queryLayoutIndex('conflicts', { names: [name] })).results).toEqual([]);
    const scoped = (await queryLayoutIndex('conflicts', { names: [name], onlyConflicts: false })).results;
    expect(scoped).toEqual([
      expect.objectContaining({ name, anonymousScope: left, hasConflict: false, variants: [expect.objectContaining({ sizeBytes: 4 })] }),
      expect.objectContaining({ name, anonymousScope: right, hasConflict: false, variants: [expect.objectContaining({ sizeBytes: 3 })] }),
    ]);
    const firstPage = await queryLayoutIndex('conflicts', { name, onlyConflicts: false, limit: 1 });
    const secondPage = await queryLayoutIndex('conflicts', { name, onlyConflicts: false, limit: 1, offset: 1 });
    expect(firstPage).toMatchObject({ results: [scoped[0]], possiblyTruncated: true });
    expect(secondPage).toMatchObject({ results: [scoped[1]], possiblyTruncated: false });
    expect((await queryLayoutIndex('resolve', { name })).resolved).toBeNull();

    expect((await indexRecord('left.c', leftSource, ['-DWIDE'])).summary.status).toBe('passed');
    const conflicts = (await queryLayoutIndex('conflicts', { name })).results;
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ name, anonymousScope: left, hasConflict: true });
    expect(conflicts[0].variants.map((variant: { sizeBytes: number }) => variant.sizeBytes).sort()).toEqual([4, 8]);
    const [narrow] = scoped[0].variants;
    const resolved = await queryLayoutIndex('resolve', { name, anonymousScope: left, layoutDigest: narrow.layoutDigest });
    expect(resolved.group).toEqual(conflicts[0]);
    expect(resolved.resolved).toMatchObject({ layoutDigest: narrow.layoutDigest, sizeBits: 32, source: { file: left } });
    const rightDigest = scoped[1].variants[0].layoutDigest;
    const wrongHeader = await queryLayoutIndex('resolve', { name, anonymousScope: left, layoutDigest: rightDigest });
    expect(wrongHeader).toMatchObject({ resolved: null, group: conflicts[0] });
  });

  it('backfills anonymous declaration scopes in indexes that already have layout digests', async () => {
    const source = join(directory, 'layout.h');
    await runPython(python, ['-c', [
      'import json, sqlite3, sys, zlib', 'db = sqlite3.connect(sys.argv[1])',
      "db.execute('CREATE TABLE records(variant TEXT PRIMARY KEY, usr TEXT, name TEXT, search_name TEXT, body BLOB, layout_digest TEXT)')",
      'record = {"id": "record", "name": "anonymous@102:2", "source": {"file": sys.argv[2]}}',
      'db.execute("INSERT INTO records VALUES(?,?,?,?,?,?)", ("old", "record", record["name"], record["name"], zlib.compress(json.dumps(record).encode()), "layout"))',
      'db.commit()',
    ].join('\n'), indexPath, source]);
    expect((await parser.request('indexStatus', { indexPath })).records).toBe(1);
    await runPython(python, ['-c', [
      'import sqlite3, sys', 'db = sqlite3.connect(sys.argv[1])',
      'assert db.execute("SELECT anonymous_scope, layout_digest FROM records WHERE variant=\'old\'").fetchone() == (sys.argv[2], "layout")',
    ].join('\n'), indexPath, source]);
  });

  it('resolves a forward declaration on demand with configured ranking and same-context dependencies', async () => {
    await mkdir(join(directory, 'net'));
    await mkdir(join(directory, 'other'));
    const currentTu = join(directory, 'net/current.c');
    const current = 'struct entry; struct root { struct entry *next; };';
    await writeFile(currentTu, current);
    const near = 'struct leaf { int x; }; struct pointer_target { struct entry *back; }; struct center { struct leaf leaf; struct pointer_target *ptr; }; struct entry { struct center data; };';
    const far = 'struct entry { long changed[8]; };';
    await writeFile(join(directory, 'net/near.h'), near);
    const include = '#include "near.h"';
    await writeFile(join(directory, 'net/near.c'), include);
    await writeFile(join(directory, 'other/far.c'), far);
    const narrow = await indexRecord('net/near.c', include, ['-DNEAR=1', '--target=i386-unknown-linux-gnu']);
    const nearIndexed = await indexRecord('net/near.c', include, ['-DNEAR=1', '--target=x86_64-unknown-linux-gnu']);
    const farIndexed = await indexRecord('other/far.c', far, ['--target=x86_64-unknown-linux-gnu']);
    for (const result of [narrow, nearIndexed, farIndexed]) expect(result.summary.status).toBe('passed');
    const dataset = (await parser.parse(request('net/current.c', current))).dataset;
    const forward = dataset.structs.find((record) => record.name === 'entry')!;
    expect(forward).toMatchObject({ incomplete: true });
    expect(forward).not.toHaveProperty('layoutDigest');
    const input = { usr: forward.id, currentTu, architecture: nearIndexed.summary.architecture };
    const response = await queryLayoutIndex('resolve', input);
    expect(response.ok).toBe(true);
    expect(response.resolved).toMatchObject({ id: forward.id, hasConflict: true,
      resolvedOrigin: { kind: 'workspace-index', sourceTu: join(directory, 'net/near.c'),
        headerFile: join(directory, 'net/near.h'), candidateCount: 3 } });
    expect(response.resolved.layoutVariants).toEqual(response.group.variants);
    expect(response.extraStructs).toHaveLength(3);
    expect(response.extraStructs).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'center' }), expect.objectContaining({ name: 'leaf' }),
      expect.objectContaining({ name: 'pointer_target', fields: [expect.objectContaining({ targetStructId: forward.id })] }),
    ]));
    const newest = await queryLayoutIndex('resolve', { usr: forward.id });
    expect(newest.contextKey).toBe(farIndexed.summary.contextKey);
    const architectureMatch = await queryLayoutIndex('resolve', { ...input, currentTu: join(directory, 'other/current.c'),
      architecture: narrow.summary.architecture });
    expect(architectureMatch.contextKey).toBe(narrow.summary.contextKey);
    const configured = await queryLayoutIndex('resolve', { ...input, configFingerprint: narrow.summary.configFingerprint });
    expect(configured.contextKey).toBe(narrow.summary.contextKey);
    const switched = await queryLayoutIndex('resolve', { name: 'entry', currentTu, configFingerprint: narrow.summary.configFingerprint,
      layoutDigest: newest.resolved.layoutDigest });
    expect(switched.resolved?.layoutDigest).toBe(newest.resolved.layoutDigest);
    expect(switched.resolved?.fields[0]?.name).toBe('changed');
    expect(switched.extraStructs).toEqual([]);
    expect((await queryLayoutIndex('resolve', { name: 'entry', layoutDigest: '0000000000000000' })).resolved).toBeNull();
    expect((await parser.parse(request('net/current.c', current))).dataset.structs.find((record) => record.id === forward.id)?.incomplete).toBe(true);

    await runPython(python, ['-c', [
      'import json, sqlite3, sys', 'db = sqlite3.connect(sys.argv[1])', 'key = sys.argv[2]',
      'summary = json.loads(db.execute("SELECT summary FROM contexts WHERE key=?", (key,)).fetchone()[0])',
      'del summary["configFingerprint"]',
      'db.execute("UPDATE contexts SET summary=? WHERE key=?", (json.dumps(summary), key))', 'db.commit()',
    ].join('\n'), indexPath, farIndexed.summary.contextKey]);
    const withoutFingerprint = await queryLayoutIndex('resolve', { name: 'entry', layoutDigest: newest.resolved.layoutDigest });
    expect(withoutFingerprint.resolved.resolvedOrigin).not.toHaveProperty('configFingerprint');
    const variant = withoutFingerprint.group.variants.find((item: { layoutDigest: string }) => item.layoutDigest === newest.resolved.layoutDigest);
    expect(variant.occurrences[0]).not.toHaveProperty('configFingerprint');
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
