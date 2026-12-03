import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { CompilationContext } from '../shared/types';
import compilerArguments from '../parser/compiler_arguments.json';
import { queryCompiler } from './CompilerQuery';
import { filterUserArguments } from './UserArgumentFilters';

export interface CompileEntry {
  index: number;
  file: string;
  directory: string;
  output?: string;
  arguments: string[];
}

export interface CompileDatabase {
  path: string;
  fingerprint: string;
  entries: CompileEntry[];
}

export class CompilationDatabaseError extends Error {}

/** Tokenize only: commands from a database are never evaluated by a shell. */
export function splitCommand(command: string, responseFile = false): string[] {
  const tokens: string[] = [];
  let token = '';
  let active = false;
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote === "'") {
      if (char === "'") quote = ''; else token += char;
      continue;
    }
    if (char === '\\') {
      const next = command[++i];
      if (next === undefined) throw new CompilationDatabaseError('The compile command ends with an incomplete escape.');
      if (quote === '"' && !['"', '\\', '$', '`', '\n'].includes(next)) token += '\\';
      if (next !== '\n') token += next;
      active = true;
      continue;
    }
    if (char === '"') { quote = quote === '"' ? '' : '"'; active = true; continue; }
    if (!quote && char === "'") { quote = "'"; active = true; continue; }
    if (!responseFile && (char === '$' || char === '`' || (!quote && /[;&|<>]/.test(char)))) {
      throw new CompilationDatabaseError('The compile command contains shell expansion, redirection, or compound commands. Generate a compilation database using arguments arrays.');
    }
    if (!quote && /\s/.test(char)) {
      if (active) { tokens.push(token); token = ''; active = false; }
    } else { token += char; active = true; }
  }
  if (quote) throw new CompilationDatabaseError('The compile command contains an unclosed quote.');
  if (active) tokens.push(token);
  return tokens;
}

export async function findCompilationDatabase(file: string, workspace: string, configured = ''): Promise<string | undefined> {
  if (configured) {
    const candidate = isAbsolute(configured) ? configured : resolve(workspace, configured);
    const info = await stat(candidate).catch(() => undefined);
    if (!info) throw new CompilationDatabaseError(`The configured compilation database was not found: ${candidate}`);
    const result = info.isDirectory() ? join(candidate, 'compile_commands.json') : candidate;
    if (!(await stat(result).catch(() => undefined))?.isFile()) throw new CompilationDatabaseError(`The compilation database was not found: ${result}`);
    return result;
  }
  let directory = dirname(file);
  for (;;) {
    for (const candidate of [join(directory, 'compile_commands.json'), join(directory, 'build', 'compile_commands.json')]) {
      if ((await stat(candidate).catch(() => undefined))?.isFile()) return candidate;
    }
    if (directory === workspace || dirname(directory) === directory) return undefined;
    directory = dirname(directory);
  }
}

export class CompilationDatabaseReader {
  private cached?: { path: string; stamp: string; database: CompileDatabase };

  async read(path: string): Promise<CompileDatabase> {
    const info = await stat(path, { bigint: true });
    const stamp = `${info.mtimeNs}:${info.size}`;
    if (this.cached?.path === path && this.cached.stamp === stamp) return this.cached.database;
    const content = await readFile(path, 'utf8');
    let data: unknown;
    try { data = JSON.parse(content.replace(/^\uFEFF/, '')); }
    catch { throw new CompilationDatabaseError(`The compilation database is not valid JSON: ${path}`); }
    if (!Array.isArray(data)) throw new CompilationDatabaseError('The top level of compile_commands.json must be an array.');
    const entries: CompileEntry[] = [];
    for (const [index, value] of data.entries()) {
      if (typeof value !== 'object' || value === null || typeof value.file !== 'string' || typeof value.directory !== 'string') {
        throw new CompilationDatabaseError(`Compilation database entry ${index + 1} is missing file or directory.`);
      }
      // Do not interpret assembly or C++ entries while analyzing a C project.
      if (!/\.(c|h)$/i.test(value.file)) continue;
      const directory = resolve(dirname(path), value.directory);
      let args: string[];
      if (value.arguments !== undefined) {
        if (!Array.isArray(value.arguments) || !value.arguments.length || !value.arguments.every((arg: unknown) => typeof arg === 'string')) {
          throw new CompilationDatabaseError(`The arguments in compilation database entry ${index + 1} must be a nonempty array of strings.`);
        }
        args = value.arguments;
      } else if (typeof value.command === 'string') {
        // Defer tokenization so a malformed, unrelated command cannot mask an exact match.
        args = [];
      } else throw new CompilationDatabaseError(`Compilation database entry ${index + 1} is missing arguments or command.`);
      const entry: CompileEntry = { index, file: resolve(directory, value.file), directory,
        output: typeof value.output === 'string' ? value.output : undefined, arguments: args };
      if (!args.length) Object.defineProperty(entry, 'arguments', { get: () => splitCommand(value.command), enumerable: true });
      entries.push(entry);
    }
    const database = { path, fingerprint: createHash('sha256').update(content).digest('hex'), entries };
    this.cached = { path, stamp, database };
    return database;
  }

  async matching(database: CompileDatabase, file: string): Promise<CompileEntry[]> {
    const canonical = await realpath(file).catch(() => resolve(file));
    const exact = database.entries.filter((entry) => entry.file === resolve(file) || entry.file === canonical);
    if (exact.length) return exact;
    // Canonicalize only on a miss. Most kernel databases use absolute paths already.
    const same = await Promise.all(database.entries.map(async (entry) => (await realpath(entry.file).catch(() => entry.file)) === canonical));
    return database.entries.filter((_, index) => same[index]);
  }
}

const valuedFlags = new Set(compilerArguments.valueArguments);
const outputFlags = new Set(['-o', '-MF', '-MT', '-MQ', '-MJ', '-serialize-diagnostics', '--serialize-diagnostics']);
const actionFlags = new Set(['-c', '-S', '-E', '-M', '-MM', '-MD', '-MMD', '-MP', '-MG', '-fsyntax-only']);
// Shared with the worker so database and manual contexts use the same rules.
// Only verified code-generation options belong here; preserve ABI and layout.
const gccCodegenFlags = new Set(compilerArguments.codegenOnly);

async function expandResponseFiles(args: string[], directory: string, dependencies: Set<string>, stack: string[] = []): Promise<string[]> {
  const result: string[] = [];
  for (const arg of args) {
    if (!arg.startsWith('@')) { result.push(arg); continue; }
    const file = resolve(directory, arg.slice(1));
    if (stack.includes(file) || stack.length >= 8) throw new CompilationDatabaseError(`Response files contain a cycle or are nested too deeply: ${file}`);
    let content: string;
    try { content = await readFile(file, 'utf8'); }
    catch { throw new CompilationDatabaseError(`Cannot read compiler response file: ${file}`); }
    dependencies.add(file);
    result.push(...await expandResponseFiles(splitCommand(content, true), directory, dependencies, [...stack, file]));
  }
  return result;
}

export async function normalizeCompileEntry(database: CompileDatabase, entry: CompileEntry, extra: string[] = [], queryDrivers: string[] = [], removeArgs: string[] = []): Promise<{ arguments: string[]; context: CompilationContext }> {
  const responseFiles = new Set<string>();
  const tokens = await expandResponseFiles([...entry.arguments, ...extra], entry.directory, responseFiles);
  while (tokens.length && ['ccache', 'sccache', 'distcc'].includes(basename(tokens[0]!))) tokens.shift();
  const compiler = tokens.shift();
  if (!compiler || compiler.startsWith('-') || compiler === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(compiler)) {
    throw new CompilationDatabaseError('Cannot identify the compiler or wrapper. Use a direct C compile command without env or shell scripts.');
  }
  const compilerName = basename(compiler);
  if (!/(?:^|-)(?:clang|gcc|cc)(?:-\d+(?:\.\d+)*)?$/.test(compilerName)) {
    throw new CompilationDatabaseError(`Unsupported compiler command: ${compilerName}. Clang and GCC C compile commands are supported.`);
  }
  const filtered = filterUserArguments(tokens, removeArgs);
  const args: string[] = [];
  const removed: string[] = [];
  const original = filtered.arguments;
  for (let index = 0; index < original.length; index++) {
    const arg = original[index]!;
    if (/^-f(?:pass-)?plugin(?:[=-]|$)/.test(arg) || ['-load', '-plugin', '-add-plugin'].includes(arg)) {
      throw new CompilationDatabaseError('The compile command uses compiler plugins that may change structure layouts, such as GCC RANDSTRUCT. libclang cannot directly reproduce them. Use a matching Clang build command.');
    }
    if (outputFlags.has(arg) || ['-Xassembler', '-Xlinker', '-mllvm'].includes(arg)) {
      if (original[index + 1] === undefined) throw new CompilationDatabaseError(`Compiler argument ${arg} is missing a value.`);
      removed.push(arg, original[++index]!); continue;
    }
    if (actionFlags.has(arg) || gccCodegenFlags.has(arg) || /^-(?:MF|MT|MQ|MJ).+/.test(arg)
      || /^-o.+/.test(arg) || /^-Wp,-M(?:MD|D),[^,]+$/.test(arg) || /^-W[al],/.test(arg)
      || /^-Werror(?:=|$)/.test(arg) || /^-m(?:indirect-branch|function-return)=/.test(arg)
      || /^-m(?:preferred|incoming)-stack-boundary=\d+$/.test(arg)
      || /^--param=allow-store-data-races=/.test(arg)) {
      removed.push(arg); continue;
    }
    if (valuedFlags.has(arg)) {
      const value = original[++index];
      if (value === undefined) throw new CompilationDatabaseError(`Compiler argument ${arg} is missing a value.`);
      if (arg === '-Xclang' && (['-load', '-plugin', '-add-plugin'].includes(value) || /^-f(?:pass-)?plugin/.test(value))) {
        throw new CompilationDatabaseError('Compiler plugin loading arguments are not supported. Use a Clang build context without plugins.');
      }
      if (arg === '-x' && !['c', 'c-header', 'cpp-output'].includes(value)) throw new CompilationDatabaseError(`Only C compilation contexts are supported. This command uses language ${value}.`);
      args.push(arg, value); continue;
    }
    if (arg === '--') continue;
    if (arg.startsWith('-fsanitize=') && arg.slice('-fsanitize='.length).split(',').includes('bounds-strict')) {
      removed.push(arg);
      const supported = arg.slice('-fsanitize='.length).split(',').filter((value) => value !== 'bounds-strict');
      if (supported.length) args.push(`-fsanitize=${supported.join(',')}`);
      continue;
    }
    if (!arg.startsWith('-')) {
      const input = resolve(entry.directory, arg);
      const sameFile = input === entry.file || (await realpath(input).catch(() => input)) === (await realpath(entry.file).catch(() => entry.file));
      if (sameFile) { removed.push(arg); continue; }
      throw new CompilationDatabaseError(`Cannot interpret extra input argument ${arg}. Check the compile command or use an arguments array.`);
    }
    args.push(arg);
  }
  const driverQuery = await queryCompiler(compiler, args, entry.directory, queryDrivers);
  const crossTarget = driverQuery.target ?? compilerName.match(/^(.+)-(?:gcc|clang)(?:-\d+(?:\.\d+)*)?$/)?.[1];
  if (crossTarget && !args.some((arg) => ['--target', '-target'].includes(arg) || /^--?target=/.test(arg))) args.unshift(`--target=${crossTarget}`);
  const kernel = args.some((arg, index) => /^-D__KERNEL__(?:=|$)/.test(arg) || (arg === '-D' && /^__KERNEL__(?:=|$)/.test(args[index + 1] ?? '')));
  if (kernel && !args.some((arg) => ['--target', '-target'].includes(arg) || /^--?target=/.test(arg))) {
    // Kernel databases describe a Linux target even when opened on macOS.
    const paths = args.flatMap((arg, index) => arg === '-I' || ['-isystem', '-iquote', '-idirafter'].includes(arg) ? [args[index + 1] ?? ''] : arg.startsWith('-I') ? [arg.slice(2)] : []).join(' ').replaceAll('\\', '/');
    const target = /(?:^|\/|\s)arch\/arm64\//.test(paths) ? 'aarch64-unknown-linux-gnu'
      : /(?:^|\/|\s)arch\/x86\//.test(paths) && args.includes('-m64') ? 'x86_64-unknown-linux-gnu'
        : /(?:^|\/|\s)arch\/x86\//.test(paths) && args.includes('-m32') ? 'i386-unknown-linux-gnu' : undefined;
    if (!target) throw new CompilationDatabaseError('The kernel compile command has no explicit Linux target architecture. Set --target in kernelStructGraph.clangArgs, for example --target=x86_64-unknown-linux-gnu. Kernel layouts are not inferred from the host ABI.');
    args.unshift(`--target=${target}`);
  }
  if (!args.some((arg) => arg === '-x' || /^-x(?:c|cpp-output)/.test(arg))) args.unshift('-x', 'c');
  if (!args.some((arg) => arg === '-std' || arg.startsWith('-std='))) args.push('-std=gnu11');
  // The queried driver supplies the system search path. Avoid silently adding
  // Clang's host system directories, but retain its intrinsic/resource headers.
  if (driverQuery.status === 'queried' && !driverQuery.arguments?.includes('-nostdinc')) args.push('-nostdlibinc');
  for (const include of driverQuery.systemIncludes ?? []) args.push('-isystem', include);
  args.push('-fsyntax-only');
  return { arguments: args, context: { mode: 'database', database: database.path, databaseFingerprint: database.fingerprint,
    directory: entry.directory, translationUnit: entry.file, compiler, driverQuery, output: entry.output,
    removedArguments: [...removed, ...filtered.removed], userRemovedArguments: filtered.removed, responseFiles: [...responseFiles] } };
}
