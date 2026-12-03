import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompilationDatabaseReader, findCompilationDatabase, normalizeCompileEntry, splitCommand } from '../../src/CompilationDatabase';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'struct-graph-db-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const entry = (args: string[]) => ({ index: 0, file: join(root, 'source.c'), directory: root, arguments: args });
const database = () => ({ path: join(root, 'compile_commands.json'), fingerprint: 'test', entries: [] });

describe('compilation database', () => {
  it('tokenizes shell quoting without evaluating macros or losing escaped quotes', () => {
    expect(splitCommand('ccache clang -I"include dir" -DNAME=\'"a b"\' -c source.c')).toEqual(['ccache', 'clang', '-Iinclude dir', '-DNAME="a b"', '-c', 'source.c']);
    expect(splitCommand('clang -DVALUE="a\\\"b" source.c')).toEqual(['clang', '-DVALUE=a"b', 'source.c']);
    expect(splitCommand("clang '-DVALUE=$(literal)' source.c")[1]).toBe('-DVALUE=$(literal)');
  });

  it('rejects shell substitutions, compound commands and incomplete quoting', () => {
    for (const command of ['clang source.c; touch marker', 'clang source.c && echo ok', 'clang $(whoami) source.c', 'clang `whoami` source.c', 'clang "unfinished']) {
      expect(() => splitCommand(command)).toThrow();
    }
  });

  it('discovers the nearest database including a build directory', async () => {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'build'));
    await writeFile(join(root, 'build', 'compile_commands.json'), '[]');
    expect(await findCompilationDatabase(join(root, 'src', 'file.c'), root)).toBe(join(root, 'build', 'compile_commands.json'));
    expect(await findCompilationDatabase(join(root, 'src', 'file.c'), root, 'build')).toBe(join(root, 'build', 'compile_commands.json'));
    await expect(findCompilationDatabase(join(root, 'src', 'file.c'), root, 'missing.json')).rejects.toThrow('not found');
  });

  it('prefers arguments, resolves relative directories and keeps duplicate configurations', async () => {
    const path = join(root, 'compile_commands.json');
    await writeFile(path, JSON.stringify([
      { directory: 'build', file: '../source.c', arguments: ['clang', '-DFIRST', '-c', '../source.c'], command: 'invalid $(shell)' },
      { directory: '.', file: 'source.c', command: 'clang -DSECOND -c source.c', output: 'second.o' },
    ]));
    const reader = new CompilationDatabaseReader();
    const db = await reader.read(path);
    const choices = await reader.matching(db, join(root, 'source.c'));
    expect(choices).toHaveLength(2);
    expect(choices[0]!.directory).toBe(join(root, 'build'));
    expect(choices[0]!.arguments).toContain('-DFIRST');
    expect(choices[1]!.arguments).toContain('-DSECOND');
  });

  it('matches a source opened through a symlink', async () => {
    await writeFile(join(root, 'source.c'), 'struct test { int value; };');
    await symlink(join(root, 'source.c'), join(root, 'alias.c'));
    const db = { ...database(), entries: [entry(['clang', 'source.c'])] };
    expect(await new CompilationDatabaseReader().matching(db, join(root, 'alias.c'))).toHaveLength(1);
  });

  it('invalidates the database index when its contents change', async () => {
    const file = join(root, 'compile_commands.json');
    const reader = new CompilationDatabaseReader();
    await writeFile(file, JSON.stringify([{ directory: '.', file: 'source.c', arguments: ['clang', '-DA'] }]));
    const old = await reader.read(file);
    await writeFile(file, JSON.stringify([{ directory: '.', file: 'source.c', arguments: ['clang', '-DCHANGED'] }]));
    expect((await reader.read(file)).fingerprint).not.toBe(old.fingerprint);
  });

  it('removes output/dependency/codegen flags and preserves layout-affecting flags', async () => {
    const normalized = await normalizeCompileEntry(database(), entry(['ccache', 'clang', '-I', 'include', '-include', 'config.h', '-D', 'CONFIG_TEST=1',
      '-m32', '-fpack-struct=1', '-fshort-enums', '-std=gnu17', '-c', 'source.c', '-o', 'source.o', '-MMD', '-MFdeps.d', '-Wp,-MMD,extra.d', '-Werror', '-Wa,-mrelax-relocations=no', '-fconserve-stack']));
    expect(normalized.arguments).toEqual(['-x', 'c', '-I', 'include', '-include', 'config.h', '-D', 'CONFIG_TEST=1', '-m32', '-fpack-struct=1', '-fshort-enums', '-std=gnu17', '-fsyntax-only']);
    expect(normalized.context.removedArguments).toContain('-fconserve-stack');
  });

  it('preserves forced includes even when their name matches the input file', async () => {
    const result = await normalizeCompileEntry(database(), entry(['clang', '-include', 'source.c', '-c', 'source.c']));
    expect(result.arguments).toContain('-include');
    expect(result.arguments.filter((arg) => arg === 'source.c')).toHaveLength(1);
  });

  it('removes reviewed ARM GCC codegen options without swallowing option values or unknown layout flags', async () => {
    const codegen = ['-mno-sched-prolog', '-fno-ipa-sra', '-mno-thumb-interwork'];
    const keep = ['-mcpu=cortex-a7', '-mabi=aapcs-linux', '-msoft-float', '-mbig-endian',
      '-fpack-struct=1', '-fshort-enums', '-munknown-layout', '-D', '-fno-ipa-sra', '-include', '-mno-sched-prolog'];
    const result = await normalizeCompileEntry(database(), entry(['arm-linux-gnueabihf-gcc', ...codegen, ...keep, '-c', 'source.c']));
    expect(result.arguments).toEqual(['-x', 'c', '--target=arm-linux-gnueabihf', ...keep, '-std=gnu11', '-fsyntax-only']);
    expect(result.context.removedArguments).toEqual([...codegen, '-c', 'source.c']);
  });

  it('expands response files in the build directory and tracks them', async () => {
    await writeFile(join(root, 'flags.rsp'), '-I"include dir" -DCOUNT=4 @more.rsp');
    await writeFile(join(root, 'more.rsp'), '-fpack-struct=1');
    const result = await normalizeCompileEntry(database(), entry(['clang', '@flags.rsp', '-c', 'source.c']));
    expect(result.arguments).toContain('-Iinclude dir');
    expect(result.arguments).toContain('-fpack-struct=1');
    expect(result.context.responseFiles).toHaveLength(2);
    await writeFile(join(root, 'more.rsp'), '@flags.rsp');
    await expect(normalizeCompileEntry(database(), entry(['clang', '@flags.rsp']))).rejects.toThrow('cycle');
  });

  it('infers the cross target from GCC names and respects explicit target overrides', async () => {
    const args = ['aarch64-linux-gnu-gcc-13', '-c', 'source.c'];
    expect((await normalizeCompileEntry(database(), entry(args))).arguments).toContain('--target=aarch64-linux-gnu');
    const changed = await normalizeCompileEntry(database(), entry(args), ['--target=i386-unknown-linux-gnu']);
    expect(changed.arguments).not.toContain('--target=aarch64-linux-gnu');
  });

  it('preserves Linux kernel ABI independently of the extension host operating system', async () => {
    const x64 = await normalizeCompileEntry(database(), entry(['gcc', '-D__KERNEL__', '-I./arch/x86/include', '-m64', 'source.c']));
    expect(x64.arguments).toContain('--target=x86_64-unknown-linux-gnu');
    const arm = await normalizeCompileEntry(database(), entry(['clang', '-D', '__KERNEL__', '-I', 'arch/arm64/include', 'source.c']));
    expect(arm.arguments).toContain('--target=aarch64-unknown-linux-gnu');
    const override = await normalizeCompileEntry(database(), entry(['clang', '-D__KERNEL__', 'source.c']), ['--target=riscv64-unknown-linux-gnu']);
    expect(override.arguments).toContain('--target=riscv64-unknown-linux-gnu');
    await expect(normalizeCompileEntry(database(), entry(['clang', '-D__KERNEL__', 'source.c']))).rejects.toThrow('target architecture');
  });

  it('rejects plugins and unidentified inputs rather than discarding their semantics', async () => {
    for (const flags of [['-fplugin=randstruct.so'], ['-fpass-plugin=plugin.so'], ['-Xclang', '-load', '-Xclang', 'plugin.so'], ['-Xclang', '-fplugin=plugin.so'], ['another.c']]) {
      await expect(normalizeCompileEntry(database(), entry(['clang', ...flags]))).rejects.toThrow();
    }
  });
});
