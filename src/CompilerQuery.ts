import { execFile } from 'node:child_process';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, delimiter, isAbsolute, resolve } from 'node:path';
import type { DriverQuery } from '../shared/types';
import policy from '../parser/compiler_arguments.json';

const cache = new Map<string, { expires: number; result: Promise<DriverQuery> }>();
const valued = new Set(policy.valueArguments);

// Never forward source files, macros, forced includes, plugins or arbitrary
// driver options to the probe. Preserve settings that affect multilib lookup.
export function driverProbeArguments(args: string[]): string[] {
  const probe = ['-x', 'c'];
  const pairs = new Set(['--sysroot', '-isysroot', '-std']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '-B' || arg.startsWith('-B') || /^--?specs(?:=|$)/.test(arg)
      || /^--?gcc-toolchain(?:=|$)/.test(arg)) {
      throw new Error(`Compiler query cannot safely reproduce ${arg}. Configure an explicit Clang parsing context or disable queryDrivers for this toolchain.`);
    }
    if (valued.has(arg)) {
      const value = args[++i];
      if (value === undefined) throw new Error(`Compiler argument ${arg} is missing a value.`);
      if (pairs.has(arg)) probe.push(arg, value);
    } else if (/^(?:--sysroot=|-isysroot.+|-std=|-m(?:arch|cpu|abi|float-abi|fpu|tune)=)/.test(arg)
      || ['-m32', '-m64', '-mx32', '-marm', '-mthumb', '-mbig-endian', '-mlittle-endian', '-msoft-float', '-mhard-float', '-nostdinc', '-nostdinc++'].includes(arg)) {
      probe.push(arg);
    }
  }
  return probe;
}

function run(compiler: string, args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((accept, reject) => {
    const child = execFile(compiler, args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024,
      windowsHide: true, env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Compiler query failed for ${compiler}: ${error.message}\n${stderr.slice(-2000)}`));
      else accept({ stdout, stderr });
    });
    child.stdin?.end();
  });
}

export async function queryCompiler(compiler: string, args: string[], cwd: string, allowed: string[] = []): Promise<DriverQuery> {
  if (!allowed.length) return { status: 'disabled' };
  if (allowed.some((path) => !isAbsolute(path))) throw new Error('kernelStructGraph.queryDrivers requires absolute compiler paths (no globs).');
  const candidates = isAbsolute(compiler) || /[/\\]/.test(compiler) ? [resolve(cwd, compiler)]
    : (process.env.PATH ?? '').split(delimiter).map((part) => resolve(cwd, part, compiler));
  let executable: string | undefined;
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) { executable = candidate; break; } } catch { /* try next PATH entry */ }
  }
  if (!executable) {
    if (!allowed.some((path) => candidates.includes(path) || basename(path) === compiler)) return { status: 'not-allowed', compiler };
    throw new Error(`Compiler ${compiler} was not found on the extension host. Install the toolchain or correct compile_commands.json; queryDrivers is enabled.`);
  }
  const canonical = await realpath(executable);
  const permitted = await Promise.all(allowed.map((path) => realpath(path).catch(() => path)));
  if (!permitted.includes(canonical)) return { status: 'not-allowed', compiler: executable };
  const probe = driverProbeArguments(args);
  const info = await stat(canonical, { bigint: true });
  const key = JSON.stringify([executable, canonical, info.mtimeNs.toString(), info.size.toString(), cwd, probe, process.env]);
  const previous = cache.get(key);
  if (previous && previous.expires > Date.now()) return previous.result;
  const result = (async (): Promise<DriverQuery> => {
    const output = await run(executable!, [...probe, '-E', '-v', '-'], cwd);
    const target = /^Target:\s*(\S+)\s*$/m.exec(output.stderr)?.[1];
    if (!target || !/^[a-zA-Z0-9_.+-]+$/.test(target)) throw new Error(`Compiler query for ${executable} returned no usable Target. Check the toolchain's -E -v output.`);
    const includes: string[] = [];
    let inside = false, ended = false;
    for (const line of output.stderr.split(/\r?\n/)) {
      if (line.trim() === '#include <...> search starts here:') { inside = true; continue; }
      if (inside && line.trim() === 'End of search list.') { ended = true; break; }
      if (inside) {
        if (line.includes('(framework directory)')) throw new Error('Compiler query found framework paths; configure Clang arguments explicitly for this toolchain.');
        if (line.trim()) includes.push(resolve(cwd, line.trim()));
      }
    }
    if ((!inside || !ended) && !probe.includes('-nostdinc')) throw new Error(`Compiler query for ${executable} returned no complete include search list.`);
    // GCC's builtin headers depend on GCC intrinsics. Use libclang's resource
    // headers instead, while keeping the toolchain's libc/system headers.
    const builtin = (await run(executable!, [...probe, '-print-file-name=include'], cwd)).stdout.trim();
    if (!isAbsolute(builtin)) throw new Error(`Compiler query for ${executable} returned no absolute builtin include directory.`);
    const builtinPath = await realpath(builtin).catch(() => resolve(builtin));
    const systemIncludes: string[] = [], excludedBuiltinIncludes: string[] = [];
    for (const path of includes) {
      if (await realpath(path).catch(() => path) === builtinPath) excludedBuiltinIncludes.push(path);
      else if (!systemIncludes.includes(path)) systemIncludes.push(path);
    }
    return { status: 'queried', compiler: executable!, target, arguments: probe,
      systemIncludes: probe.includes('-nostdinc') ? [] : systemIncludes, excludedBuiltinIncludes };
  })();
  cache.set(key, { expires: Date.now() + 60_000, result });
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  try { return await result; } catch (error) { cache.delete(key); throw error; }
}
