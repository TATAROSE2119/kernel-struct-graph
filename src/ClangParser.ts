import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { stat } from 'node:fs/promises';
import type { CompilationContext, ParseDiagnostic, StructDataset, StructSelection } from '../shared/types';

export interface ClangRequest {
  filePath: string; content: string; arguments: string[]; cwd: string; clangPath: string;
  libclangPath?: string; unsavedFiles: { filePath: string; content: string }[];
  translationUnit?: string; compilation?: CompilationContext; target?: { offsetBytes: number };
  analysis?: { relationships?: boolean };
}
export interface CacheInput { file: string; mtimeNs?: string; size?: string; exists?: boolean }
export interface ServiceStats {
  servicePid: number; parseCount: number; tuCacheHits: number;
  catalogCacheHits: number; cachedTranslationUnits: number; elapsedMs: number;
}
export interface ClangResult {
  ok: true; dataset: StructDataset;
  dependencies: { file: string; mtimeNs: string; size: string }[];
  cacheInputs?: CacheInput[]; selection?: StructSelection; stats?: ServiceStats;
}
export class ClangParseError extends Error {
  constructor(message: string, readonly diagnostics: ParseDiagnostic[] = []) { super(message); }
}

export async function inputsFresh(inputs: CacheInput[]): Promise<boolean> {
  const values = await Promise.all(inputs.map(async (input) => {
    try {
      const info = await stat(input.file, { bigint: true });
      return input.exists !== false && info.mtimeNs.toString() === input.mtimeNs && info.size.toString() === input.size;
    } catch { return input.exists === false; }
  }));
  return values.every(Boolean);
}

export class ClangParser {
  private readonly cache = new Map<string, { promise: Promise<ClangResult>; pending: boolean }>();
  private child?: ChildProcessWithoutNullStreams;
  private library = '';
  private serial = 0;
  private buffer = '';
  private stderr = '';
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private idle?: ReturnType<typeof setTimeout>;
  private active?: { id: number; resolve: (result: any) => void; reject: (error: Error) => void; cleanup: () => void };

  constructor(private readonly pythonPath: string, private readonly scriptPath: string) {}

  async parse(request: ClangRequest, signal?: AbortSignal): Promise<ClangResult> {
    if (signal?.aborted) throw new ClangParseError('Parsing cancelled.');
    const key = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const cached = this.cache.get(key);
    if (cached) {
      if (cached.pending) return cached.promise;
      const result = await cached.promise;
      if (await inputsFresh(result.cacheInputs ?? result.dependencies)) return result;
    }
    const entry = { promise: Promise.resolve(null as unknown as ClangResult), pending: true };
    entry.promise = this.request<ClangResult>('analyze', request, signal).then((result) => {
      if (!result.dataset?.structs?.length || !Array.isArray(result.dependencies)) throw new ClangParseError('The Clang parser returned incomplete data.');
      entry.pending = false;
      return result;
    }).catch((error: unknown) => {
      if (this.cache.get(key) === entry) this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, entry);
    if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
    return entry.promise;
  }

  request<T = any>(method: string, params: any, signal?: AbortSignal): Promise<T> {
    const result = this.queue.then(() => this.rpc(method, params, signal));
    this.queue = result.catch(() => undefined);
    return result as Promise<T>;
  }

  async invalidate(): Promise<void> {
    this.cache.clear();
    if (this.child) await this.request('invalidate', {});
  }

  private refs(active: boolean): void {
    const child = this.child;
    if (!child) return;
    if (active) child.ref(); else child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      const pipe = stream as unknown as { ref?: () => void; unref?: () => void };
      if (active) pipe.ref?.(); else pipe.unref?.();
    }
  }

  private start(library: string, cwd: string): void {
    if (this.child && this.library !== library) this.stop(new ClangParseError('The libclang configuration changed. Restarting the service.'));
    if (this.child) return;
    this.library = library; this.buffer = ''; this.stderr = '';
    const child = spawn(this.pythonPath, [join(dirname(this.scriptPath), 'service.py')], { cwd, stdio: 'pipe', windowsHide: true });
    this.child = child;
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      if (Buffer.byteLength(this.buffer) > 32 * 1024 * 1024) { this.stop(new ClangParseError('The parser result exceeds 32 MiB. Reduce the analysis scope.')); return; }
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
        try {
          const value = JSON.parse(line);
          if (!this.active || this.active.id !== value.id) continue;
          const pending = this.active; this.active = undefined; pending.cleanup();
          this.refs(false);
          this.idle = setTimeout(() => this.stop(new ClangParseError('The parser service stopped after being idle.')), 120_000); this.idle.unref();
          if (value.ok) pending.resolve(value);
          else pending.reject(new ClangParseError(value.error ?? 'The parser service failed.', value.diagnostics ?? []));
        } catch (error) { this.stop(new ClangParseError(`The parser service returned invalid data: ${String(error)}`)); }
      }
    });
    child.stderr.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-8000); });
    child.stdin.on('error', () => { /* process error/exit reports the failure */ });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (this.child === child) this.stop(new ClangParseError(error.code === 'ENOENT' ? 'Python was not found. Configure kernelStructGraph.pythonPath.' : `Cannot start the parser service: ${error.message}`));
    });
    child.on('exit', () => { if (this.child === child) this.stop(new ClangParseError(`The parser service exited unexpectedly. ${this.stderr.trim()}`)); });
  }

  private rpc(method: string, params: any, signal?: AbortSignal): Promise<any> {
    if (this.disposed) return Promise.reject(new ClangParseError('The parser service is closed.'));
    if (signal?.aborted) return Promise.reject(new ClangParseError('Parsing cancelled.'));
    clearTimeout(this.idle);
    const request = params.request ?? params;
    this.start(['analyze', 'index', 'verifyLayouts', 'runtimeInfo'].includes(method) ? request.libclangPath ?? '' : this.library, request.cwd ?? dirname(this.scriptPath));
    this.refs(true);
    return new Promise((resolve, reject) => {
      const abort = () => this.stop(new ClangParseError('Parsing cancelled.'));
      const timeout = setTimeout(() => this.stop(new ClangParseError('Clang parsing timed out. Select a smaller translation unit.')), 30_000);
      const id = ++this.serial;
      this.active = { id, resolve, reject, cleanup: () => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); } };
      signal?.addEventListener('abort', abort, { once: true });
      this.child!.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  private stop(reason: Error): void {
    clearTimeout(this.idle);
    const child = this.child; this.child = undefined;
    const active = this.active; this.active = undefined;
    active?.cleanup(); active?.reject(reason); child?.kill(); this.buffer = '';
  }
  dispose(): void { this.disposed = true; this.cache.clear(); this.stop(new ClangParseError('The parser service is closed.')); }
}

export class ClangParserPool {
  private readonly parsers = new Map<string, ClangParser>();
  get(python: string, script: string): ClangParser {
    const key = JSON.stringify([python, script]);
    let parser = this.parsers.get(key);
    if (!parser) {
      if (this.parsers.size >= 2) { const first = this.parsers.keys().next().value!; this.parsers.get(first)!.dispose(); this.parsers.delete(first); }
      parser = new ClangParser(python, script); this.parsers.set(key, parser);
    }
    return parser;
  }
  invalidate(): void { for (const parser of this.parsers.values()) void parser.invalidate().catch(() => undefined); }
  dispose(): void { for (const parser of this.parsers.values()) parser.dispose(); this.parsers.clear(); }
}
