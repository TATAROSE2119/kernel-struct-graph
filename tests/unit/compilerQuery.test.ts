import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { driverProbeArguments, queryCompiler } from '../../src/CompilerQuery';
import { normalizeCompileEntry } from '../../src/CompilationDatabase';

let root: string, compiler: string, marker: string, builtin: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ksg-query-'));
  compiler = join(root, 'arm-none-linux-gnueabi-gcc');
  marker = join(root, 'calls.jsonl'); builtin = join(root, 'gcc builtin');
  await mkdir(builtin);
  await writeFile(compiler, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(marker)}, JSON.stringify(args) + '\\n');
if (args.includes('-print-file-name=include')) fs.writeSync(1, ${JSON.stringify(builtin + '\n')});
else {
  const index = args.indexOf('--sysroot');
  const sysroot = index >= 0 ? args[index + 1] : 'default';
  fs.writeSync(2, 'Target: arm-none-linux-gnueabi\\n');
  if (!args.includes('-nostdinc')) fs.writeSync(2, '#include <...> search starts here:\\n ' + ${JSON.stringify(builtin)} + '\\n ' + ${JSON.stringify(root)} + '/' + sysroot + '/include\\nEnd of search list.\\n');
}
`, { mode: 0o755 });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('trusted compiler defaults', () => {
  it('does not execute compilers unless their absolute path is permitted', async () => {
    expect((await queryCompiler(compiler, [], root)).status).toBe('disabled');
    expect((await queryCompiler(compiler, [], root, [join(root, 'other-gcc')])).status).toBe('not-allowed');
    expect((await queryCompiler('unrelated-missing-gcc', [], root, [compiler])).status).toBe('not-allowed');
    await expect(readFile(marker)).rejects.toThrow();
    await expect(queryCompiler(compiler, [], root, ['gcc'])).rejects.toThrow('absolute');
  });

  it('extracts defaults, excludes GCC builtins and caches by sysroot and ABI', async () => {
    const args = ['--sysroot', 'sdk one', '-mabi=aapcs-linux', '-mcpu=cortex-a8', '-mfloat-abi=soft'];
    const report = await queryCompiler(compiler, args, root, [compiler]);
    expect(report).toMatchObject({ status: 'queried', target: 'arm-none-linux-gnueabi',
      systemIncludes: [join(root, 'sdk one/include')], excludedBuiltinIncludes: [builtin] });
    await queryCompiler(compiler, args, root, [compiler]);
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toHaveLength(2);
    await queryCompiler(compiler, ['--sysroot', 'sdk two'], root, [compiler]);
    await queryCompiler(compiler, [...args, '-mbig-endian'], root, [compiler]);
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toHaveLength(6);
    const calls = (await readFile(marker, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(calls[0]).toEqual(['-x', 'c', ...args, '-E', '-v', '-']);
  });

  it('does not probe source files, option operands, macros or forced headers', () => {
    expect(driverProbeArguments(['-D', '-mbig-endian', '-include', '--sysroot=wrong', '-I', '-m32',
      '-Xclang', '-m64', '-nostdinc', '-mcpu=cortex-a8', 'source.c'])).toEqual(['-x', 'c', '-nostdinc', '-mcpu=cortex-a8']);
    expect(driverProbeArguments(['-D', '-B/custom', '-isysroot/sdk'])).toEqual(['-x', 'c', '-isysroot/sdk']);
    for (const flags of [['-B', '/custom'], ['-B/custom'], ['--specs=custom.specs']]) {
      expect(() => driverProbeArguments(flags)).toThrow('cannot safely reproduce');
    }
  });

  it('respects nostdinc and keeps an explicit target over queried defaults', async () => {
    const entry = { index: 0, file: join(root, 'source.c'), directory: root,
      arguments: [compiler, '-nostdinc', '-mapcs', '-D__KERNEL__', '-mabi=aapcs-linux', '-c', 'source.c'] };
    const db = { path: join(root, 'compile_commands.json'), fingerprint: 'test', entries: [entry] };
    const result = await normalizeCompileEntry(db, entry, ['--target=armeb-none-linux-gnueabi'], [compiler]);
    expect(result.arguments).toContain('--target=armeb-none-linux-gnueabi');
    expect(result.arguments).not.toContain('--target=arm-none-linux-gnueabi');
    expect(result.arguments).not.toContain('-isystem');
    expect(result.arguments).not.toContain('-nostdlibinc');
    expect(result.arguments).toContain('-mabi=aapcs-linux');
    expect(result.context.removedArguments).toContain('-mapcs');
    expect(result.context.driverQuery?.systemIncludes).toEqual([]);
  });

  it('uses queried defaults for a compiler whose filename does not name the target', async () => {
    const generic = join(root, 'gcc');
    await writeFile(generic, await readFile(compiler), { mode: 0o755 });
    const entry = { index: 0, file: join(root, 'source.c'), directory: root, arguments: [generic, '-D__KERNEL__', '-c', 'source.c'] };
    const result = await normalizeCompileEntry({ path: 'db', fingerprint: 'test', entries: [entry] }, entry, [], [generic]);
    expect(result.arguments).toContain('--target=arm-none-linux-gnueabi');
    expect(result.arguments).toContain('-nostdlibinc');
  });

  it('fails on malformed or failed queries and retries after the driver is repaired', async () => {
    await writeFile(compiler, '#!/usr/bin/env node\nrequire("node:fs").writeSync(2, "toolchain broken\\n"); process.exit(2);\n', { mode: 0o755 });
    await expect(queryCompiler(compiler, [], root, [compiler])).rejects.toThrow('toolchain broken');
    await writeFile(compiler, '#!/usr/bin/env node\nrequire("node:fs").writeSync(2, "Target: arm-none-linux-gnueabi\\n");\n', { mode: 0o755 });
    await expect(queryCompiler(compiler, [], root, [compiler])).rejects.toThrow('include search list');
  });
});
