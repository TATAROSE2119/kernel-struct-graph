import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ClangParser, type ClangRequest } from '../../src/ClangParser';
import { CompilationDatabaseReader, normalizeCompileEntry } from '../../src/CompilationDatabase';
import { deviceModelHeader } from '../fixtures/compileDatabaseExample';

const local = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
const python = process.env.KSG_PYTHON || (existsSync(local) ? local : 'python3');
const script = resolve('parser/clang_parser.py');
let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(join(tmpdir(), 'struct-graph-test-'))); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function request(content: string): ClangRequest {
  return { filePath: join(directory, 'source with spaces.c'), content, arguments: ['-x', 'c', '-std=gnu11'],
    clangPath: process.env.KSG_CLANG || 'clang', cwd: directory, unsavedFiles: [] };
}

describe('real Python/libclang subprocess bridge', () => {
  it('parses an ARM translation unit using queried target and toolchain headers', async () => {
    const compiler = join(directory, 'gcc');
    const include = join(directory, 'target headers');
    const builtin = join(directory, 'gcc builtin');
    await mkdir(include); await mkdir(builtin);
    await writeFile(join(include, 'board.h'), 'struct board { char tag; void *pointer; };');
    await writeFile(join(builtin, 'stddef.h'), '#error GCC builtin header must not reach Clang');
    await writeFile(compiler, `#!/usr/bin/env node
const { writeSync } = require('node:fs');
if (process.argv.includes('-print-file-name=include')) writeSync(1, ${JSON.stringify(builtin + '\n')});
else writeSync(2, ${JSON.stringify('Target: arm-none-linux-gnueabi\n#include <...> search starts here:\n ' + builtin + '\n ' + include + '\nEnd of search list.\n')});
`, { mode: 0o755 });
    const input = request('#include <stddef.h>\n#include <board.h>\nstruct root { struct board value; size_t length; };');
    const entry = { index: 0, file: input.filePath, directory, arguments: [compiler, '-mapcs', '-mcpu=cortex-a8', '-mabi=aapcs-linux', '-c', input.filePath] };
    const normalized = await normalizeCompileEntry({ path: join(directory, 'compile_commands.json'), fingerprint: 'query', entries: [entry] }, entry, [], [compiler]);
    const parser = new ClangParser(python, script);
    try {
      const parsed = await parser.parse({ ...input, arguments: normalized.arguments, compilation: normalized.context });
      const board = parsed.dataset.structs.find((record) => record.name === 'board')!;
      expect(board.sizeBits).toBe(64);
      expect(board.fields.find((field) => field.name === 'pointer')).toMatchObject({ offsetBits: 32, sizeBits: 32 });
      expect(parsed.dataset.structs.find((record) => record.name === 'root')!.sizeBits).toBe(96);
      expect(parsed.dataset.compilation?.driverQuery?.status).toBe('queried');
      expect(parsed.dataset.diagnostics?.some((item) => item.message.includes('Queried compiler'))).toBe(true);
      await expect(parser.parse({ ...input, arguments: [...normalized.arguments, '-munknown-layout'] })).rejects.toThrow('unknown argument');
    } finally { parser.dispose(); }
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('queries the installed GCC and parses with Clang builtin headers', async () => {
    const compiler = '/usr/bin/gcc';
    const input = request('#include <stddef.h>\nstruct sample { char tag; size_t length; };');
    const entry = { index: 0, file: input.filePath, directory, arguments: [compiler, '-c', input.filePath] };
    const normalized = await normalizeCompileEntry({ path: 'db', fingerprint: 'native', entries: [entry] }, entry, [], [compiler]);
    expect(normalized.context.driverQuery?.status).toBe('queried');
    expect(normalized.context.driverQuery?.excludedBuiltinIncludes?.length).toBeGreaterThan(0);
    const parser = new ClangParser(python, script);
    try {
      const result = await parser.parse({ ...input, arguments: normalized.arguments, compilation: normalized.context });
      expect(result.dataset.structs[0]!.sizeBits).toBeGreaterThan(0);
    } finally { parser.dispose(); }
  }, 30_000);

  it('keeps semantic selections separate in the cache for the same unsaved source', async () => {
    const source = '/* 中文 🧩 */ struct a { int n; }; struct b { struct a child; }; void f(struct b *ptr) { (void)ptr; (void)ptr->child; }';
    const input = request(source);
    const parser = new ClangParser(python, script);
    try {
      const pointer = { ...input, target: { offsetBytes: Buffer.byteLength(source.slice(0, source.indexOf('(void)ptr') + 6), 'utf8') } };
      const member = { ...input, target: { offsetBytes: Buffer.byteLength(source.slice(0, source.lastIndexOf('child')), 'utf8') } };
      const [a, b] = await Promise.all([parser.parse(pointer), parser.parse(member)]);
      expect(a.selection?.status).toBe('resolved');
      expect(a.dataset.structs.find((record) => record.id === a.dataset.rootId)?.name).toBe('b');
      expect(b.dataset.structs.find((record) => record.id === b.dataset.rootId)?.name).toBe('a');
      expect(await parser.parse(pointer)).toBe(a);
      expect(await parser.parse(member)).toBe(b);
    } finally { parser.dispose(); }
  }, 30_000); // First native-library load can exceed 5 seconds on macOS CI.

  it('resolves an inline header variable through its C translation unit even without records defined in that header', async () => {
    await writeFile(join(directory, 'types.h'), 'struct imported { long n; };');
    const file = join(directory, 'api.h');
    const content = '#include "types.h"\nstatic inline void inspect(struct imported *ptr) { (void)ptr; }';
    const translationUnit = join(directory, 'source.c');
    await writeFile(translationUnit, '#include "api.h"');
    const input = { ...request(content), filePath: file, translationUnit,
      target: { offsetBytes: content.indexOf('(void)ptr') + '(void)'.length } };
    const result = await new ClangParser(python, script).parse(input);
    expect(result.selection?.status).toBe('resolved');
    const selected = result.dataset.structs.find((record) => record.id === result.dataset.rootId)!;
    expect(selected.name).toBe('imported');
    expect(selected.source?.file).toBe(join(directory, 'types.h'));
    expect(selected.sizeBits).toBe(64);
  });
  it('shares parsing work and invalidates its cache when an included file changes', async () => {
    const header = join(directory, 'types.h');
    await writeFile(header, 'struct item { char value; };');
    const input = request('#include "types.h"\nstruct root { struct item value; };');
    const parser = new ClangParser(python, script);
    const [first, concurrent] = await Promise.all([parser.parse(input), parser.parse(input)]);
    expect(first).toBe(concurrent);
    expect(await parser.parse(input)).toBe(first);
    const root = first.dataset.structs.find((struct) => struct.name === 'root')!;
    expect(root.sizeBits).toBe(8);
    await writeFile(header, 'struct item { long value; };');
    const changed = await parser.parse(input);
    expect(changed.dataset.structs.find((struct) => struct.name === 'root')!.sizeBits).toBe(64);
    expect(changed.dataset.id).not.toBe(first.dataset.id);
    expect(changed.dataset.structs.find((struct) => struct.name === 'root')!.id).toBe(root.id);
  });

  it('reports Clang diagnostics and permits a corrected source to be parsed', async () => {
    const parser = new ClangParser(python, script);
    await expect(parser.parse(request('struct root { missing_type value; };'))).rejects.toThrow('Clang parsing failed');
    const result = await parser.parse(request('/* 中文说明 */ struct root { int value; };'));
    expect(result.dataset.dataSource).toBe('clang');
    expect(result.dataset.structs[0]!.sizeBits).toBe(32);
  });

  it('adapts newer kernel flags through the service for semantic selection and relations', async () => {
    const source = 'struct root { char tag; void *ptr; }; void f(struct root *ptr) { (void)ptr->ptr; }';
    const input = request(source);
    const db = { path: join(directory, 'compile_commands.json'), fingerprint: 'test', entries: [] };
    const flags = ['-fexperimental-late-parse-attributes', '-Wno-default-const-init-unsafe', '-Wno-unterminated-string-initialization'];
    const normalized = await normalizeCompileEntry(db, { index: 0, file: input.filePath, directory,
      arguments: ['clang', '--target=x86_64-linux-gnu', '-D__KERNEL__', ...flags, '-c', input.filePath, '-o', 'source.o'] });
    const parser = new ClangParser(python, script);
    try {
      const result = await parser.parse({ ...input, arguments: normalized.arguments, compilation: normalized.context,
        target: { offsetBytes: source.indexOf('(void)ptr') + '(void)'.length }, analysis: { relationships: true } });
      expect(result.selection?.status).toBe('resolved');
      expect(result.dataset.structs.find((record) => record.name === 'root')?.sizeBits).toBe(128);
      expect(result.dataset.compileArgs).toContain('--target=x86_64-linux-gnu');
      expect(result.dataset.compilation?.removedArguments).toEqual([...normalized.context.removedArguments, ...flags]);
      expect(normalized.context.removedArguments).not.toContain(flags[0]);
      expect(result.dataset.analysis?.accesses.some((access) => access.member === 'ptr')).toBe(true);
      for (const flag of flags) expect(result.dataset.compileArgs).not.toContain(flag);
    } finally { parser.dispose(); }
  });

  it.each([
    { format: 'arguments', frameFlag: '-mapcs' },
    { format: 'command', frameFlag: '-mapcs-frame' },
    { format: 'response file', frameFlag: '-mno-apcs-frame' },
  ])('parses legacy ARM GCC $format while preserving target and layout semantics', async ({ format, frameFlag }) => {
    await mkdir(join(directory, 'include dir'));
    await writeFile(join(directory, 'include dir/types.h'), 'enum state { idle, ready };');
    await writeFile(join(directory, 'config.h'), '#define COUNT 3\n');
    const source = '#include <types.h>\nstruct root { char tag; double value; void *next; enum state state; char values[COUNT]; };\n'
      + 'void inspect(struct root *ptr) { (void)ptr->next; }';
    const input = request(source);
    const databaseFile = join(directory, 'compile_commands.json');
    const compiler = '/opt/arm-2009q3/bin/arm-none-linux-gnueabi-gcc';
    const codegenFlags = [frameFlag, '-mno-sched-prolog', '-fno-ipa-sra', '-mno-thumb-interwork'];
    const quote = (tokens: string[]) => tokens.map((token) => `'${token.replaceAll("'", "'\\''")}'`).join(' ');
    const parser = new ClangParser(python, script);
    const ids = new Set<string>();
    try {
      for (const layout of [
        { abi: 'aapcs-linux', packed: false, size: 192, align: 64, offsets: [0, 64, 128, 160, 168] },
        { abi: 'apcs-gnu', packed: false, size: 160, align: 32, offsets: [0, 32, 96, 128, 136] },
        { abi: 'aapcs-linux', packed: true, size: 136, align: 8, offsets: [0, 8, 72, 104, 112] },
      ]) {
        const flags = ['-D__KERNEL__', '-mcpu=cortex-a8', `-mabi=${layout.abi}`, '-mfloat-abi=soft', '-mlittle-endian',
          '-fshort-enums', '-I', 'include dir', '-include', 'config.h', ...codegenFlags, ...(layout.packed ? ['-fpack-struct=1'] : [])];
        await writeFile(join(directory, 'flags.rsp'), quote(flags));
        const args = ['ccache', compiler, ...(format === 'response file' ? ['@flags.rsp'] : flags),
          '-c', 'source with spaces.c', '-o', 'source.o'];
        await writeFile(databaseFile, JSON.stringify([{ directory, file: input.filePath,
          ...(format === 'command' ? { command: quote(args) } : { arguments: args }) }]));
        const db = await new CompilationDatabaseReader().read(databaseFile);
        const normalized = await normalizeCompileEntry(db, db.entries[0]!);
        const result = await parser.parse({ ...input, arguments: normalized.arguments, compilation: normalized.context,
          target: { offsetBytes: source.indexOf('(void)ptr') + '(void)'.length }, analysis: { relationships: true } });
        const record = result.dataset.structs.find((item) => item.name === 'root')!;
        expect(result.dataset.architecture).toMatch(/^arm.*32-bit$/);
        expect(result.dataset.compileArgs).toContain('--target=arm-none-linux-gnueabi');
        expect(result.dataset.compileArgs).toContain(`-mabi=${layout.abi}`);
        expect(record.sizeBits).toBe(layout.size);
        expect(record.alignBits).toBe(layout.align);
        expect(record.fields.map((field) => field.offsetBits)).toEqual(layout.offsets);
        expect(record.fields.map((field) => field.sizeBits)).toEqual([8, 64, 32, 8, 24]);
        expect(result.selection?.status).toBe('resolved');
        expect(result.dataset.analysis?.accesses.some((access) => access.member === 'next')).toBe(true);
        for (const flag of codegenFlags) {
          expect(result.dataset.compilation?.removedArguments).toContain(flag);
          expect(result.dataset.compileArgs).not.toContain(flag);
        }
        ids.add(result.dataset.id);
      }
      expect(ids.size).toBe(3);
    } finally { parser.dispose(); }
  });

  it('still rejects unknown ARM layout options after removing legacy frame switches', async () => {
    const input = request('struct root { char value; };');
    const db = { path: join(directory, 'compile_commands.json'), fingerprint: 'test', entries: [] };
    const unknown = '-mksg-unknown-record-layout=32';
    const normalized = await normalizeCompileEntry(db, { index: 0, file: input.filePath, directory,
      arguments: ['arm-none-linux-gnueabi-gcc', '-mapcs', unknown, '-c', input.filePath] });
    const parser = new ClangParser(python, script);
    try {
      await expect(parser.parse({ ...input, arguments: normalized.arguments, compilation: normalized.context }))
        .rejects.toThrow(`unknown argument: '${unknown}'`);
    } finally { parser.dispose(); }
  });

  it('handles cancellation and missing Python without an unhandled stdin error', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(new ClangParser(python, script).parse(request('struct root { int value; };'), controller.signal)).rejects.toThrow('cancelled');
    await expect(new ClangParser(join(directory, 'missing-python'), script).parse(request('struct root { int value; };'))).rejects.toThrow('Python was not found');
  });

  it('uses a database working directory, generated CONFIG and selected target for a header', async () => {
    const databaseFile = resolve('examples/compile_database/build/compile_commands.json');
    const db = await new CompilationDatabaseReader().read(databaseFile);
    const { readFile } = await import('node:fs/promises');
    const parser = new ClangParser(python, script);
    const parseEntry = async (index: number) => {
      const normalized = await normalizeCompileEntry(db, db.entries[index]!);
      return parser.parse({ filePath: deviceModelHeader, content: await readFile(deviceModelHeader, 'utf8'), translationUnit: db.entries[index]!.file,
        cwd: normalized.context.directory, arguments: normalized.arguments, compilation: normalized.context,
        clangPath: 'clang', unsavedFiles: [] });
    };
    const wide = await parseEntry(0);
    const narrow = await parseEntry(1);
    expect(wide.dataset.structs.find((struct) => struct.name === 'model_driver')!.sizeBits).toBe(40 * 8);
    expect(narrow.dataset.structs.find((struct) => struct.name === 'model_driver')!.sizeBits).toBe(24 * 8);
    expect(wide.dataset.compilation!.configHeaders).toHaveLength(1);
    expect(wide.dataset.compilation!.database).toBe(databaseFile);
    expect(narrow.dataset.id).not.toBe(wide.dataset.id);
    expect(wide.dataset.structs.find((struct) => struct.name === 'model_driver')!.id).toBe(narrow.dataset.structs.find((struct) => struct.name === 'model_driver')!.id);
  });

  it('invalidates the cached layout when a generated configuration header changes', async () => {
    await mkdir(join(directory, 'include/generated'), { recursive: true });
    const config = join(directory, 'include/generated/autoconf.h');
    await writeFile(config, '#define CONFIG_SIZE 2\n');
    const input = { ...request('struct root { int values[CONFIG_SIZE]; };'), arguments: ['-x', 'c', '-include', 'include/generated/autoconf.h'] };
    const parser = new ClangParser(python, script);
    const first = await parser.parse(input);
    await writeFile(config, '#define CONFIG_SIZE 10\n');
    const next = await parser.parse(input);
    expect(next.dataset.structs[0]!.sizeBits).toBe(320);
    expect(next.dataset.compilation!.configHeaders![0]!.sha256).not.toBe(first.dataset.compilation!.configHeaders![0]!.sha256);
  });

  it('rejects a selected translation unit that does not include the requested header', async () => {
    const file = join(directory, 'unused.h');
    const tu = join(directory, 'source.c');
    await writeFile(tu, 'struct unrelated { int value; };');
    const input = { ...request('struct expected { int value; };'), filePath: file, translationUnit: tu };
    await expect(new ClangParser(python, script).parse(input)).rejects.toThrow('does not include');
  });
});
