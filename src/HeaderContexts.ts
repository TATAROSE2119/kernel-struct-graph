import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { CompileDatabase, CompileEntry } from './CompilationDatabase';

export interface HeaderContexts {
  entries: CompileEntry[];
  evidence: 'kbuild' | 'database';
}

/** Read Kbuild's dependency section only; never evaluate saved commands or make expressions. */
export function kbuildIncludes(content: string, directory: string, header: string): boolean {
  const start = content.match(/^deps_[^\r\n]*?:=[ \t]*\\\r?\n/m);
  const section = start ? content.slice(start.index! + start[0].length).split(/\r?\n[ \t]*\r?\n/, 1)[0] : undefined;
  if (!section) return false;
  return section.split(/\r?\n/).some((line) => {
    const dependency = line.trim().replace(/\s*\\$/, '').trim();
    if (!dependency || dependency.includes('$(')) return false;
    return resolve(directory, dependency.replace(/\\ /g, ' ')) === header;
  });
}

function commandFile(entry: CompileEntry): string | undefined {
  // Linux gen_compile_commands.py places the object immediately after -o.
  let output = entry.output;
  if (!output) {
    try {
      const args = entry.arguments;
      const position = args.indexOf('-o');
      if (position >= 0) output = args[position + 1];
    } catch { return; }
  }
  if (!output || !output.endsWith('.o')) return;
  const object = resolve(entry.directory, output);
  return join(dirname(object), `.${basename(object)}.cmd`);
}

export class HeaderContextIndex {
  private readonly cache = new Map<string, { result: HeaderContexts; dependencies: { file: string; stamp: string }[] }>();

  async find(database: CompileDatabase, header: string): Promise<HeaderContexts> {
    const canonical = await realpath(header).catch(() => resolve(header));
    const key = `${database.path}:${database.fingerprint}:${canonical}`;
    const previous = this.cache.get(key);
    if (previous && (await Promise.all(previous.dependencies.map(async (input) => {
      const info = await stat(input.file, { bigint: true }).catch(() => undefined);
      return (info ? `${info.mtimeNs}:${info.size}` : 'missing') === input.stamp;
    }))).every(Boolean)) return previous.result;
    const entries = database.entries.filter((entry) => /\.c$/i.test(entry.file));
    const matches = new Set<number>();
    const dependencies: { file: string; stamp: string }[] = [];
    const directories = new Map<string, Promise<string>>();
    let cursor = 0;
    // Bound file IO so indexing a kernel build does not open thousands of files at once.
    await Promise.all(Array.from({ length: Math.min(16, entries.length) }, async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor++]!;
        const file = commandFile(entry);
        if (!file) continue;
        const info = await stat(file, { bigint: true }).catch(() => undefined);
        dependencies.push({ file, stamp: info ? `${info.mtimeNs}:${info.size}` : 'missing' });
        try {
          const content = await readFile(file, 'utf8');
          let directory = directories.get(entry.directory);
          if (!directory) { directory = realpath(entry.directory).catch(() => resolve(entry.directory)); directories.set(entry.directory, directory); }
          const actualDirectory = await directory;
          const within = relative(actualDirectory, canonical);
          const alias = !isAbsolute(within) && within !== '..' && !within.startsWith('../') ? resolve(entry.directory, within) : canonical;
          if (kbuildIncludes(content, actualDirectory, canonical) || kbuildIncludes(content, entry.directory, alias)) matches.add(entry.index);
        } catch { /* Databases generated outside Kbuild may have no .cmd files. */ }
      }
    }));
    const result: HeaderContexts = matches.size
      ? { entries: entries.filter((entry) => matches.has(entry.index)), evidence: 'kbuild' }
      : { entries, evidence: 'database' };
    if (this.cache.size >= 12) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { result, dependencies });
    return result;
  }
}

export function contextLabel(entry: CompileEntry, database: CompileDatabase): string {
  return relative(dirname(database.path), entry.file) || basename(entry.file);
}
