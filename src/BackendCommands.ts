import { createHash } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { ClangParserPool } from './ClangParser';
import { CFileAnalyzer } from './CFileAnalyzer';
import { findCompilationDatabase } from './CompilationDatabase';
import { WorkspaceIndex, type IndexReport } from './WorkspaceIndex';
import type { IndexedStructGroup, StructDataset, StructInfo, WorkspaceIndexBuildOptions } from '../shared/types';
import { resolveRuntime } from './RuntimeResolver';

function anonymousScope(record: StructInfo): string | undefined {
  return record.name.startsWith('anonymous@') ? record.source?.file ?? record.id : undefined;
}

export class BackendCommands {
  private lastService?: { index: WorkspaceIndex; database: string; root: string };
  constructor(private readonly context: vscode.ExtensionContext, private readonly pool: ClangParserPool,
    private readonly analyzer: CFileAnalyzer, private readonly output: vscode.OutputChannel,
    private readonly currentDataset: () => StructDataset | undefined) {}

  invalidateCreated(): void {
    void this.lastService?.index.invalidate().catch((error) => this.output.appendLine(`Index invalidation: ${String(error)}`));
  }

  private get indexPath(): string {
    return join((this.context.storageUri ?? this.context.globalStorageUri).fsPath, 'kernel-index.sqlite');
  }

  private async hasIndex(): Promise<boolean> {
    return stat(this.indexPath).then((file) => file.isFile(), () => false);
  }

  private async service(dataset?: StructDataset, discoverDatabase = !dataset): Promise<{ index: WorkspaceIndex; database: string; root: string } | undefined> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showErrorMessage('Trust the workspace before running local analysis.'); return; }
    const editor = vscode.window.activeTextEditor?.document;
    const active = dataset?.sourceFile ? vscode.Uri.file(dataset.sourceFile)
      : editor?.uri.scheme === 'file' && /\.(c|h)$/i.test(editor.uri.fsPath) ? editor.uri : undefined;
    const resource = active ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!resource || resource.scheme !== 'file') throw new Error('Open a C file in a local or remote workspace first.');
    const root = vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath ?? dirname(resource.fsPath);
    const config = vscode.workspace.getConfiguration('kernelStructGraph', resource);
    const path = (value: string) => {
      const expanded = value.replaceAll('${workspaceFolder}', root).replace(/^~(?=[/\\])/, homedir());
      return !isAbsolute(expanded) && /[/\\]/.test(expanded) ? resolve(root, expanded) : expanded;
    };
    const runtime = await resolveRuntime({ root, extensionPath: this.context.extensionUri.fsPath,
      pythonPath: config.get<string>('pythonPath'), clangPath: config.get<string>('clangPath'), libclangPath: config.get<string>('libclangPath') });
    const configured = config.get<string>('compilationDatabasePath', '');
    const database = dataset?.compilation?.database ?? (discoverDatabase
      ? await findCompilationDatabase(active?.fsPath ?? join(root, '__struct_index__.c'), root, configured ? path(configured) : '') : undefined);
    if (discoverDatabase) await mkdir(dirname(this.indexPath), { recursive: true });
    const index = new WorkspaceIndex(this.pool.get(runtime.python, runtime.script), this.indexPath, {
      clangPath: runtime.clang, libclangPath: runtime.library,
      extraArguments: config.get<string[]>('clangArgs', []),
      queryDrivers: config.get<string[]>('queryDrivers', []).map(path),
      removeArgs: config.get<string[]>('removeArgs', []),
    });
    return this.lastService = { index, database: database ?? '', root };
  }

  private async show(title: string, report: unknown): Promise<void> {
    this.output.appendLine(`${title}: ${JSON.stringify(report)}`);
    const document = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify({ title, ...report as object }, null, 2) });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  async enrichDataset(dataset: StructDataset): Promise<StructDataset> {
    if (!vscode.workspace.isTrusted || !await this.hasIndex()) return dataset;
    try {
      const service = await this.service(dataset);
      if (!service) return dataset;
      const names = [...new Set(dataset.structs.map((record) => record.name))];
      const { results } = await service.index.listConflicts({ onlyConflicts: false, names });
      const groupKey = (name: string, scope?: string) => JSON.stringify([name, scope]);
      const groups = new Map(results.map((group) => [groupKey(group.name, group.anonymousScope), group]));
      return { ...dataset, indexAvailable: true, structs: dataset.structs.map((record) => {
        const group = groups.get(groupKey(record.name, anonymousScope(record)));
        const variants = group?.variants.filter((variant) => !record.recordKind || variant.recordKind === record.recordKind) ?? [];
        return record.incomplete
          ? { ...record, indexCandidateCount: variants.reduce((count, variant) => count + variant.occurrences.length, 0) }
          : { ...record, hasConflict: variants.length > 1, layoutVariants: variants };
      }) };
    } catch (error) {
      this.output.appendLine(`Workspace index annotation: ${String(error)}`);
      return dataset;
    }
  }

  async resolveIncompleteType(dataset: StructDataset, record: StructInfo, layoutDigest?: string): Promise<{
    struct?: StructInfo; extraStructs?: StructInfo[]; message?: string;
  }> {
    if (!vscode.workspace.isTrusted || !await this.hasIndex()) return { message: 'Build the Workspace Struct Index to resolve this type.' };
    const service = await this.service(dataset);
    if (!service) return {};
    const result = await service.index.resolveIncompleteType({ name: record.name, usr: record.id, recordKind: record.recordKind, layoutDigest,
      anonymousScope: anonymousScope(record),
      currentTu: dataset.compilation?.translationUnit ?? dataset.sourceFile, architecture: dataset.architecture,
      compileArgs: dataset.compileArgs, configHeaders: dataset.compilation?.configHeaders });
    const resolved = result.resolved;
    if (!resolved) return { message: layoutDigest
      ? 'The selected layout is no longer available. Refresh the Workspace Struct Index.'
      : `No fresh definition of ${record.name} was found in the Workspace Struct Index.` };

    // A USR can have a different ABI in another TU. Keep imported dependencies
    // scoped to this resolution while retaining the original card's public ID.
    const namespace = createHash('sha256').update(JSON.stringify([record.id, result.contextKey])).digest('hex').slice(0, 20);
    const importedId = (id: string) => id === resolved.id ? record.id : `workspace:${namespace}:${id}`;
    const remap = (item: StructInfo): StructInfo => ({ ...item, id: importedId(item.id),
      fields: item.fields.map((field) => field.targetStructId ? { ...field, targetStructId: importedId(field.targetStructId) } : field) });
    return { struct: remap(resolved), extraStructs: result.extraStructs.map(remap) };
  }

  async listConflicts(): Promise<void> {
    try {
      if (!await this.hasIndex()) {
        void vscode.window.showInformationMessage('Build the Workspace Struct Index to find conflicting definitions.');
        return;
      }
      const dataset = this.currentDataset();
      const service = await this.service(dataset?.dataSource === 'clang' ? dataset : undefined);
      if (!service) return;
      const groups: IndexedStructGroup[] = [];
      let page = await service.index.listConflicts();
      groups.push(...page.results);
      while (page.possiblyTruncated && page.results.length) {
        page = await service.index.listConflicts({ offset: groups.length });
        groups.push(...page.results);
      }
      if (!groups.length) {
        void vscode.window.showInformationMessage('No conflicting struct definitions were found in the fresh workspace index.');
        return;
      }
      const selected = await vscode.window.showQuickPick(groups.map((group) => ({
        label: group.name, description: `${group.variants.length} layout variants`, detail: group.anonymousScope, group,
      })), { placeHolder: 'Select a conflicting struct definition', matchOnDetail: true });
      if (selected) await this.show('Conflicting Struct Definitions', { ...selected.group, coverage: page.coverage });
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }

  async checkEnvironment(): Promise<void> {
    try {
      if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before checking the local parser environment.');
      const resource = vscode.window.activeTextEditor?.document.uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      const root = resource ? vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath ?? dirname(resource.fsPath) : this.context.extensionUri.fsPath;
      const config = vscode.workspace.getConfiguration('kernelStructGraph', resource);
      const runtime = await resolveRuntime({ root, extensionPath: this.context.extensionUri.fsPath,
        pythonPath: config.get<string>('pythonPath'), clangPath: config.get<string>('clangPath'), libclangPath: config.get<string>('libclangPath') });
      const report = await this.pool.get(runtime.python, runtime.script).request('runtimeInfo', {
        cwd: root, clangPath: runtime.clang, libclangPath: runtime.library,
      });
      await this.show('Struct Parser Environment Check', { extensionHost: { platform: process.platform, architecture: process.arch, remote: vscode.env?.remoteName },
        tools: runtime, queryDrivers: config.get<string[]>('queryDrivers', []),
        scope: 'Host parser probe only. Use View Struct Map on a project source file to query its configured compiler and validate its compilation context.', ...report });
    } catch (error) { void vscode.window.showErrorMessage(`Environment check failed: ${String(error)}`); }
  }

  private async pickIndexOptions(validation: boolean): Promise<WorkspaceIndexBuildOptions | undefined> {
    const scope = await vscode.window.showQuickPick([
      { label: 'Representative translation units', description: 'PCI, networking, processes, memory, filesystems, and workqueues', all: false },
      { label: 'All C compile commands', description: 'Duration depends on kernel configuration; cancel and resume incrementally', all: true },
    ], { placeHolder: validation ? 'Select the backend validation scope' : 'Select the index build scope' });
    if (!scope) return;
    const mode = await vscode.window.showQuickPick([
      { label: 'Types and reverse references', relationships: false, description: 'Quickly index structure definitions, field references, and function definitions' },
      { label: 'Types and kernel relationships', relationships: true, description: 'Read function bodies to analyze owners, callbacks, member accesses, and argument flows' },
    ], { placeHolder: 'Select the analysis depth' });
    if (mode) return { all: scope.all, relationships: mode.relationships };
  }

  async build(validation: boolean, options?: WorkspaceIndexBuildOptions, dataset?: StructDataset): Promise<IndexReport | undefined> {
    const service = await this.service(dataset, true);
    if (!service) return;
    if (!service.database) throw new Error('compile_commands.json was not found. Generate it for the workspace first.');
    const selected = options ?? await this.pickIndexOptions(validation);
    if (!selected) return;
    const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: validation ? 'Validating the kernel analysis backend' : 'Building the workspace structure index', cancellable: true }, async (progress, token) => {
      const controller = new AbortController();
      const listener = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      try {
        const index = await service.index.build(service.database, { ...selected, signal: controller.signal,
          progress: (done, total, entry) => progress.report({ message: `${done}/${total} · ${entry.file}` }) });
        const layoutVerification = validation && !controller.signal.aborted ? await service.index.verifyLayouts() : undefined;
        return { ...index, layoutVerification };
      } finally { listener.dispose(); }
    });
    const reportPath = join(dirname(this.indexPath), validation ? 'validation-report.json' : 'index-report.json');
    await writeFile(reportPath, JSON.stringify(report, null, 2));
    if (options) this.output.appendLine(`Workspace index report saved to ${reportPath}`);
    else await this.show(validation ? 'Kernel Backend Validation Report' : 'Kernel Incremental Index Report', report);
    return report;
  }

  async query(kind: 'types' | 'reverse' | 'relations' | 'flows'): Promise<void> {
    try {
      const service = await this.service(); if (!service) return;
      const name = await vscode.window.showInputBox({ prompt: 'Enter a struct or typedef name', placeHolder: 'task_struct / pci_driver / sk_buff' });
      if (name === undefined) return;
      const found = await service.index.query('types', { name });
      if (!found.results.length) { await this.show('Index Query', { ...found, message: 'No valid index results were found. Build the index first, then run an incremental build after source changes.' }); return; }
      const items: (vscode.QuickPickItem & { record: any })[] = found.results.map((record: any) => ({
        label: `${record.recordKind} ${record.name}`, description: `${record.source?.file ?? ''}:${record.source?.line ?? ''}`,
        detail: `${record.contexts[0]?.architecture ?? ''} · ${record.contextCount ?? record.contexts.length} contexts`, record,
      }));
      const selected = await vscode.window.showQuickPick(items, { placeHolder: 'Select a type and build configuration', matchOnDescription: true, matchOnDetail: true });
      if (!selected) return;
      if (kind === 'types') { await this.show('Struct Index Results', selected.record); return; }
      const member = ['relations', 'flows'].includes(kind) ? await vscode.window.showInputBox({ prompt: 'Member name (leave empty to query the whole structure)', placeHolder: 'probe / count / node' }) : '';
      if (member === undefined) return;
      await this.show(kind === 'reverse' ? 'Struct Reverse References' : kind === 'flows' ? 'Cross-function Member Flow' : 'Kernel Relationship Evidence', await service.index.query(kind, { usr: selected.record.id, variantId: selected.record.variantId, member: member || undefined }));
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }

  async analyzeRelations(): Promise<void> {
    const service = await this.service();
    if (!service) return;
    const dataset = await this.analyzer.analyze(undefined, { reuseContext: true, relationships: true, selectRoot: false });
    if (dataset) {
      const indexed = this.analyzer.lastRequest ? await service.index.indexDataset(this.analyzer.lastRequest) : undefined;
      await this.show('Kernel Relationships in the Current Translation Unit', { sourceFile: dataset.sourceFile, architecture: dataset.architecture, compilation: dataset.compilation,
        analysis: dataset.analysis, functions: dataset.functions, diagnostics: dataset.diagnostics, indexed });
    }
  }

  async verifyBinary(): Promise<void> {
    try {
      const dataset = this.currentDataset();
      const record = dataset?.structs.find((item) => item.id === dataset.rootId);
      if (!record || record.layoutSource !== 'clang') throw new Error('Use View Struct Map to open the real structure to verify and select it as the root type.');
      const service = await this.service(); if (!service) return;
      const files = await vscode.window.showOpenDialog({ title: 'Select vmlinux, a module, or a DWARF/BTF object from the same kernel configuration', canSelectMany: false });
      if (!files?.length) return;
      await this.show('DWARF/BTF Layout Verification', { architecture: dataset!.architecture, compilation: dataset!.compilation,
        result: await service.index.verifyBinary(files[0]!.fsPath, record) });
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }
}
