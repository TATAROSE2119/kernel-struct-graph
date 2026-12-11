import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionMessage, ReadingDocument, SourceLocation, StructDataset, ThemeKind, WebviewMessage,
  WorkspaceIndexBuildOptions, WorkspaceIndexBuildState } from '../shared/types';
import type { BackendCommands } from './BackendCommands';
import { ReadingHistory } from '../shared/ReadingHistory';
import { mergeResolvedStructs } from '../shared/mergeResolvedStructs';

export class GraphSidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'kernelStructGraph.map';
  private readonly disposables: vscode.Disposable[] = [];
  private viewDisposables: vscode.Disposable[] = [];
  private disposed = false;
  private view?: vscode.WebviewView;
  private readyEntry?: string;
  private waitingExport = false;
  private pendingExport?: { id: string; entryId: string; format: 'png' | 'svg'; uri: vscode.Uri };
  private indexBuild: WorkspaceIndexBuildState = { running: false };
  private readonly history = new ReadingHistory(randomBytes(12).toString('hex'), () => randomBytes(12).toString('hex'));

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly output: vscode.OutputChannel,
    private readonly backend: Pick<BackendCommands, 'resolveIncompleteType' | 'build' | 'enrichDataset' | 'listConflicts'>,
  ) {}

  currentDataset(): StructDataset | undefined { return this.history.current()?.dataset; }

  async requestExport(): Promise<void> {
    const document = this.history.current();
    if (!document) { void vscode.window.showInformationMessage('Open a structure graph with View Struct Map first.'); return; }
    await this.show();
    if (this.readyEntry !== document.history.currentId) { this.waitingExport = true; return; }
    const format = await vscode.window.showQuickPick([
      { label: 'PNG', description: 'For documents, conversations, and screenshots', value: 'png' as const },
      { label: 'SVG', description: 'Scalable vector image for larger graphs', value: 'svg' as const },
    ], { placeHolder: 'Select an image format (preserve filters, pages, and collapsed nodes)' });
    if (!format) return;
    const root = document.dataset.structs.find((item) => item.id === document.dataset.rootId);
    const filename = (root?.name ?? 'struct-map').replace(/[^\w.-]+/g, '_');
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir();
    const uri = await vscode.window.showSaveDialog({ title: 'Export Struct Map', defaultUri: vscode.Uri.file(join(folder, `${filename}.${format.value}`)), filters: { [format.label]: [format.value] } });
    if (!uri) return;
    if (this.history.current()?.history.currentId !== document.history.currentId) { void vscode.window.showErrorMessage('The current graph has changed. Export it again.'); return; }
    const id = randomBytes(16).toString('hex');
    this.pendingExport = { id, entryId: document.history.currentId, format: format.value, uri };
    await this.post({ type: 'exportRequested', entryId: document.history.currentId, exportId: id, format: format.value });
  }

  async show(dataset?: StructDataset): Promise<void> {
    if (dataset) {
      await this.publish(this.history.open(dataset));
    }
    await vscode.commands.executeCommand(`${GraphSidebar.viewId}.focus`);
    this.view?.show(true);
  }

  async buildWorkspaceIndex(validation = false, options?: WorkspaceIndexBuildOptions): Promise<void> {
    if (this.indexBuild.running) return;
    const active = options && this.currentDataset();
    const dataset = active?.dataSource === 'clang' ? active : undefined;
    this.indexBuild = { running: true, message: validation ? 'Validating the kernel backend…' : 'Building the workspace index…' };
    let result: WorkspaceIndexBuildState = { running: false };
    try {
      await this.post({ type: 'workspaceIndexBuildState', ...this.indexBuild });
      if (options && !vscode.workspace.isTrusted) throw new Error('Trust the workspace before running local analysis.');
      const report = await this.backend.build(validation, options, dataset);
      if (report && !validation) {
        if (report.passed + report.cached > 0) await this.refreshDataset();
        result = { running: false, error: !report.cancelled && report.passed + report.cached === 0,
          message: report.total === 0 ? 'No C translation units were found in compile_commands.json.'
            : `${report.cancelled ? 'Index build cancelled.' : 'Index build complete.'} ${report.passed} indexed · ${report.cached} cached · ${report.failed} failed.` };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { running: false, error: true, message };
      if (!options) void vscode.window.showErrorMessage(message);
    } finally {
      this.indexBuild = result;
      await this.post({ type: 'workspaceIndexBuildState', ...this.indexBuild });
    }
  }

  private async refreshDataset(): Promise<void> {
    const entry = this.history.current();
    if (entry?.dataset.dataSource !== 'clang') return;
    const dataset = await this.backend.enrichDataset(entry.dataset);
    const current = this.history.current();
    if (dataset !== entry.dataset && current?.history.currentId === entry.history.currentId && current.dataset === entry.dataset) {
      await this.publish(this.history.patchCurrentDataset(() => dataset));
    }
  }

  async navigate(direction: 'back' | 'forward'): Promise<void> {
    const document = this.history.navigate(direction);
    if (!document) return;
    await this.publish(document);
    await this.show();
  }

  private async publish(document?: ReadingDocument): Promise<void> {
    if (document) await this.post({ type: 'historyChanged', ...document });
  }

  private activeTheme(): ThemeKind {
    const kind = vscode.window.activeColorTheme?.kind;
    if (kind === vscode.ColorThemeKind?.Light) return 'light';
    if (kind === vscode.ColorThemeKind?.HighContrast) return 'hc-dark';
    if (kind === vscode.ColorThemeKind?.HighContrastLight) return 'hc-light';
    return 'dark';
  }

  private disposeViewListeners(): void {
    for (const disposable of this.viewDisposables) disposable.dispose();
    this.viewDisposables = [];
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.disposeViewListeners();
    this.view = view;
    this.readyEntry = undefined;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview')],
    };
    this.viewDisposables.push(
      view.onDidDispose(() => {
        if (this.view === view) {
          this.view = undefined;
          this.disposeViewListeners();
        }
      }),
      view.webview.onDidReceiveMessage((message: unknown) => void this.receive(message)),
    );
    if (typeof vscode.window.onDidChangeActiveColorTheme === 'function') {
      this.viewDisposables.push(vscode.window.onDidChangeActiveColorTheme(() => {
        void this.post({ type: 'themeChanged', theme: this.activeTheme() });
      }));
    }
    view.webview.html = this.html();
  }

  private async receive(message: unknown): Promise<void> {
    if (typeof message !== 'object' || message === null) return;
    const request = message as Partial<WebviewMessage>;
    if (request.type === 'ready' && typeof request.entryId === 'string' && request.entryId === this.history.current()?.history.currentId) {
      this.readyEntry = request.entryId;
      if (this.waitingExport) { this.waitingExport = false; await this.requestExport(); }
      return;
    }
    if (request.type === 'requestExport' && request.entryId === this.history.current()?.history.currentId) {
      await this.requestExport(); return;
    }
    if (request.type === 'buildWorkspaceIndex' && typeof request.entryId === 'string'
        && request.entryId === this.history.current()?.history.currentId
        && typeof request.all === 'boolean' && typeof request.relationships === 'boolean') {
      await this.buildWorkspaceIndex(false, { all: request.all, relationships: request.relationships });
      return;
    }
    if (request.type === 'listWorkspaceConflicts' && typeof request.entryId === 'string'
        && request.entryId === this.history.current()?.history.currentId && !this.indexBuild.running) {
      await this.backend.listConflicts();
      return;
    }
    if (request.type === 'saveExport' || request.type === 'exportFailed') {
      const pending = this.pendingExport;
      if (!pending || pending.id !== request.exportId) return;
      this.pendingExport = undefined;
      try {
        if (request.type === 'exportFailed') throw new Error(String(request.message).slice(0, 1000));
        if (request.type !== 'saveExport') throw new Error('Invalid export message.');
        if (pending.entryId !== this.history.current()?.history.currentId) throw new Error('The current graph has changed. Export it again.');
        if (typeof request.data !== 'string' || request.data.length > 48 * 1024 * 1024) throw new Error('Image data is invalid or too large. Use SVG instead.');
        let bytes: Buffer;
        if (pending.format === 'png') {
          if (!request.data.startsWith('data:image/png;base64,')) throw new Error('Invalid PNG data.');
          bytes = Buffer.from(request.data.slice('data:image/png;base64,'.length), 'base64');
          if (bytes.length < 24 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(16) > 8192 || bytes.readUInt32BE(20) > 8192) throw new Error('Invalid PNG dimensions or format.');
        } else {
          if (!request.data.startsWith('<?xml') || !request.data.includes('<svg xmlns="http://www.w3.org/2000/svg"')) throw new Error('Invalid SVG data.');
          bytes = Buffer.from(request.data, 'utf8');
        }
        await vscode.workspace.fs.writeFile(pending.uri, bytes);
        void vscode.window.showInformationMessage(`Image exported: ${pending.uri.fsPath}`);
      } catch (error) { void vscode.window.showErrorMessage(`Export failed: ${String(error)}`); }
      return;
    }
    if (request.type === 'navigateHistory' && (request.direction === 'back' || request.direction === 'forward')) {
      await this.publish(this.history.navigate(request.direction));
      return;
    }
    if (request.type === 'goToHistory' && typeof request.entryId === 'string') {
      await this.publish(this.history.goTo(request.entryId));
      return;
    }
    if (request.type === 'openRoot' && typeof request.structId === 'string') {
      await this.publish(this.history.openRoot(request.structId));
      return;
    }
    if (request.type === 'resolveIncomplete' && typeof request.requestId === 'string' && request.requestId.length <= 128
        && typeof request.structId === 'string' && typeof request.structName === 'string'
        && (request.layoutDigest === undefined || (typeof request.layoutDigest === 'string' && /^[a-f0-9]{16}$/.test(request.layoutDigest)))) {
      const response = { type: 'incompleteResolved' as const, requestId: request.requestId, structId: request.structId };
      const entry = this.history.current();
      const record = entry?.dataset.structs.find((item) => item.id === request.structId && item.name === request.structName);
      if (!entry || !record || (!record.incomplete && !request.layoutDigest)) {
        await this.post({ ...response, message: 'This type is no longer available for resolution.' });
        return;
      }
      try {
        const result = await this.backend.resolveIncompleteType(entry.dataset, record, request.layoutDigest);
        const current = this.history.current();
        if (current?.history.currentId !== entry.history.currentId || !current.dataset.structs.includes(record)) {
          await this.post({ ...response, message: 'The current graph has changed. Try resolving the type again.' });
          return;
        }
        const { struct } = result;
        const revision = struct && this.history.patchCurrentDataset((dataset) =>
          mergeResolvedStructs(dataset, struct, result.extraStructs))?.history.revision;
        await this.post({ ...response, ...result, revision });
      } catch (error) {
        this.output.appendLine(`Workspace index resolution: ${String(error)}`);
        await this.post({ ...response, message: 'Cannot resolve this type from the Workspace Struct Index. Try again.' });
      }
      return;
    }
    if (request.type === 'openSourceLocation' && typeof request.file === 'string' && typeof request.line === 'number') {
      const { file, line, column } = request;
      const matches = (source?: SourceLocation) =>
        source?.file === file && source.line === line && (column === undefined || source.column === column);
      const knownSource = this.history.current()?.dataset.structs.some((record) =>
        matches(record.source) || record.fields.some((field) => matches(field.source))
        || record.layoutVariants?.some((variant) => matches(variant.source)
          || variant.occurrences.some((occurrence) => matches(occurrence.definedAt)))
        || (!record.source && record.resolvedOrigin?.headerFile === file && line === 1 && (column === undefined || column === 1)));
      if (knownSource) await this.openSourceLocation(file, line, column ?? 1);
      return;
    }
    if (request.type === 'openSource' && typeof request.structId === 'string') {
      const record = this.history.current()?.dataset.structs.find((struct) => struct.id === request.structId);
      const source = request.fieldId ? record?.fields.find((field) => field.id === request.fieldId)?.source : record?.source;
      if (source) await this.openSourceLocation(source.file, source.line, source.column);
      return;
    }
    if (request.type !== 'loadDataset' || typeof request.requestId !== 'string' || request.requestId.length > 128) return;

    try {
      const document = this.history.current();
      const theme = this.activeTheme();
      await this.post(document
        ? { type: 'dataset', requestId: request.requestId, ...document, indexBuildState: this.indexBuild, theme }
        : { type: 'empty', requestId: request.requestId, theme });
    } catch (error) {
      this.output.appendLine(`Failed to load dataset: ${String(error)}`);
      await this.post({ type: 'error', requestId: request.requestId, message: 'Cannot load structure data. Try again.' });
    }
  }

  private async openSourceLocation(file: string, line: number, column: number): Promise<void> {
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const position = new vscode.Position(Math.max(0, line - 1), Math.max(0, column - 1));
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(position, position) });
    } catch (error) { void vscode.window.showErrorMessage(`Cannot navigate to source: ${String(error)}`); }
  }

  private async post(message: ExtensionMessage): Promise<void> {
    if (!this.disposed) await this.view?.webview.postMessage(message);
  }

  private html(): string {
    const { webview } = this.view!;
    const assetUri = (...parts: string[]) => webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview', 'assets', ...parts),
    );
    const nonce = randomBytes(24).toString('base64');

    // React Flow positions nodes with inline styles. Scripts remain nonce-only.
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <link rel="stylesheet" href="${assetUri('index.css')}" />
  <title>Kernel Struct Graph</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" type="module" src="${assetUri('index.js')}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeViewListeners();
    for (const disposable of this.disposables) disposable.dispose();
    this.view = undefined;
  }
}
