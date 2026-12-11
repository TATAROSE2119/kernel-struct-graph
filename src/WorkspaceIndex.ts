import { readFile } from 'node:fs/promises';
import type { ClangParser, ClangRequest, ServiceStats } from './ClangParser';
import type { CompilationContext, IndexedStructGroup, StructInfo } from '../shared/types';
import { CompilationDatabaseReader, normalizeCompileEntry, type CompileDatabase, type CompileEntry } from './CompilationDatabase';

export const kernelCorpus = [
  { suffix: 'drivers/pci/pci-driver.c', types: ['pci_driver', 'pci_dev', 'device_driver', 'bus_type'] },
  { suffix: 'drivers/net/ethernet/intel/e1000e/netdev.c', types: ['e1000_adapter', 'net_device'] },
  { suffix: 'kernel/fork.c', types: ['task_struct', 'mm_struct'] },
  { suffix: 'mm/mmap.c', types: ['mm_struct', 'vm_area_struct'] },
  { suffix: 'fs/open.c', types: ['file', 'inode'] },
  { suffix: 'net/core/skbuff.c', types: ['sk_buff', 'sk_buff_head'] },
  { suffix: 'kernel/workqueue.c', types: ['work_struct', 'workqueue_struct'] },
  { suffix: 'lib/list_debug.c', types: ['list_head'] },
];

export interface IndexSummary {
  contextKey?: string; status: 'passed' | 'cached' | 'failed' | 'snapshot-only'; translationUnit: string;
  records?: number; architecture?: string; compilation?: unknown; elapsedMs?: number;
  error?: string; diagnostics?: unknown[]; missingTypes?: string[];
  expectedTypes?: { name: string; found: boolean; sizeBits?: number; fields: number }[];
  analysis?: boolean;
  activeDefines?: string[]; configFingerprint?: string; indexedAt?: number;
}
export interface IndexReport {
  database: string; indexPath: string; mode: 'representative' | 'all'; relationships: boolean;
  total: number; completed: number; passed: number; cached: number; failed: number; cancelled: boolean;
  missingScenarios: string[]; elapsedMs: number; results: (IndexSummary & { stats?: ServiceStats })[];
}
export interface IndexRuntime { clangPath: string; libclangPath?: string; extraArguments: string[]; queryDrivers?: string[]; removeArgs?: string[] }
interface IndexCoverage { freshContexts: number; staleContexts: number; relationshipContexts: number; traversalLimited: boolean }
export interface IndexConflicts {
  ok: true; results: IndexedStructGroup[]; coverage: IndexCoverage; limit: number; possiblyTruncated: boolean;
}
export interface ResolveIndexQuery {
  name?: string; usr?: string; recordKind?: StructInfo['recordKind']; layoutDigest?: string;
  anonymousScope?: string;
  architecture?: string; currentTu?: string; configFingerprint?: string; compileArgs?: string[];
  configHeaders?: CompilationContext['configHeaders'];
}
export interface IndexResolution {
  ok: true; resolved: StructInfo | null; extraStructs: StructInfo[]; group: IndexedStructGroup | null;
  coverage: IndexCoverage; contextKey?: string;
}

export class WorkspaceIndex {
  private readonly reader = new CompilationDatabaseReader();
  constructor(private readonly parser: ClangParser, readonly indexPath: string, private readonly runtime: IndexRuntime) {}

  async build(databasePath: string, options: {
    all?: boolean; relationships?: boolean; signal?: AbortSignal;
    progress?: (completed: number, total: number, entry: CompileEntry) => void;
  } = {}): Promise<IndexReport> {
    const started = Date.now();
    const database = await this.reader.read(databasePath);
    const candidates = database.entries.filter((entry) => /\.c$/i.test(entry.file));
    const anchor = kernelCorpus.map((scenario) => ({ scenario, entry: candidates.find((entry) => entry.file.replaceAll('\\', '/').endsWith('/' + scenario.suffix)) })).find((item) => item.entry);
    const sourceRoot = anchor ? anchor.entry!.file.replaceAll('\\', '/').slice(0, -anchor.scenario.suffix.length) : '';
    const matches = (entry: CompileEntry, suffix: string) => entry.file.replaceAll('\\', '/') === sourceRoot + suffix;
    const entries = options.all ? candidates : candidates.filter((entry) => kernelCorpus.some((scenario) => matches(entry, scenario.suffix)));
    if (!entries.length && !options.all) entries.push(...candidates.slice(0, 8));
    const report: IndexReport = {
      database: database.path, indexPath: this.indexPath, mode: options.all ? 'all' : 'representative', relationships: !!options.relationships,
      total: entries.length, completed: 0, passed: 0, cached: 0, failed: 0, cancelled: false, elapsedMs: 0, results: [],
      missingScenarios: kernelCorpus.filter((scenario) => !candidates.some((entry) => matches(entry, scenario.suffix))).map((scenario) => scenario.suffix),
    };
    for (const entry of entries) {
      if (options.signal?.aborted) { report.cancelled = true; break; }
      options.progress?.(report.completed, entries.length, entry);
      const start = Date.now();
      try {
        const request = await this.request(database, entry, !!options.relationships);
        const scenario = kernelCorpus.find((item) => matches(entry, item.suffix));
        const result = await this.parser.request<{ summary: IndexSummary; stats: ServiceStats }>('index', {
          indexPath: this.indexPath, databasePath: database.path, request, expectedTypes: scenario?.types ?? [],
        }, options.signal);
        report.results.push({ ...result.summary, stats: result.stats });
        if (result.summary.status === 'failed' || result.summary.missingTypes?.length) report.failed++;
        else if (result.summary.status === 'cached') report.cached++;
        else report.passed++;
      } catch (error) {
        if (options.signal?.aborted) { report.cancelled = true; break; }
        report.failed++;
        report.results.push({ status: 'failed', translationUnit: entry.file, error: String(error), elapsedMs: Date.now() - start });
      }
      report.completed++;
    }
    if (options.all && !report.cancelled) await this.parser.request('pruneIndex', {
      indexPath: this.indexPath, databasePath: database.path, keys: report.results.flatMap((result) => result.contextKey ? [result.contextKey] : []),
    });
    report.elapsedMs = Date.now() - started;
    return report;
  }

  async indexDataset(request: ClangRequest): Promise<IndexSummary> {
    return (await this.parser.request<{ summary: IndexSummary }>('index', { indexPath: this.indexPath, request })).summary;
  }

  async query(kind: 'types' | 'reverse' | 'relations' | 'flows' | 'functions', values: { name?: string; usr?: string; member?: string; limit?: number; variantId?: string } = {}): Promise<any> {
    return this.parser.request('queryIndex', { indexPath: this.indexPath, kind, ...values });
  }

  listConflicts(values: { onlyConflicts?: boolean; name?: string; names?: string[]; offset?: number; limit?: number } = {}): Promise<IndexConflicts> {
    return this.parser.request('queryIndex', { indexPath: this.indexPath, kind: 'conflicts', ...values });
  }

  resolveIncompleteType(values: ResolveIndexQuery): Promise<IndexResolution> {
    return this.parser.request('queryIndex', { indexPath: this.indexPath, kind: 'resolve', ...values });
  }

  async verifyLayouts(): Promise<any> {
    return this.parser.request('verifyLayouts', { clangPath: this.runtime.clangPath, libclangPath: this.runtime.libclangPath });
  }

  async verifyBinary(binary: string, record: StructInfo): Promise<any> {
    return this.parser.request('verifyBinary', { binary, record });
  }

  async invalidate(): Promise<void> {
    await this.parser.request('invalidateIndex', { indexPath: this.indexPath });
  }

  private async request(database: CompileDatabase, entry: CompileEntry, relationships: boolean): Promise<ClangRequest> {
    const normalized = await normalizeCompileEntry(database, entry, this.runtime.extraArguments, this.runtime.queryDrivers, this.runtime.removeArgs);
    return { filePath: entry.file, content: (await readFile(entry.file, 'utf8')).replace(/^\uFEFF/, ''), translationUnit: entry.file,
      cwd: entry.directory, arguments: normalized.arguments, compilation: normalized.context,
      clangPath: this.runtime.clangPath, libclangPath: this.runtime.libclangPath,
      unsavedFiles: [], analysis: relationships ? { relationships: true } : undefined };
  }
}
