import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { ClangParserPool } from './ClangParser';
import { CFileAnalyzer } from './CFileAnalyzer';
import { findCompilationDatabase } from './CompilationDatabase';
import { WorkspaceIndex } from './WorkspaceIndex';
import type { StructDataset } from '../shared/types';
import { resolveRuntime } from './RuntimeResolver';

export class BackendCommands {
  private lastService?: { index: WorkspaceIndex; database: string; root: string };
  constructor(private readonly context: vscode.ExtensionContext, private readonly pool: ClangParserPool,
    private readonly analyzer: CFileAnalyzer, private readonly output: vscode.OutputChannel,
    private readonly currentDataset: () => StructDataset | undefined) {}

  invalidateCreated(): void {
    void this.lastService?.index.invalidate().catch((error) => this.output.appendLine(`索引失效处理：${String(error)}`));
  }

  private async service(): Promise<{ index: WorkspaceIndex; database: string; root: string } | undefined> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showErrorMessage('请先信任工作区，再运行本地分析。'); return; }
    const editor = vscode.window.activeTextEditor?.document;
    const active = editor?.uri.scheme === 'file' && /\.(c|h)$/i.test(editor.uri.fsPath) ? editor.uri : undefined;
    const resource = active ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!resource || resource.scheme !== 'file') throw new Error('请先打开一个本地或远程工作区中的 C 文件。');
    const root = vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath ?? dirname(resource.fsPath);
    const config = vscode.workspace.getConfiguration('kernelStructGraph', resource);
    const path = (value: string) => {
      const expanded = value.replaceAll('${workspaceFolder}', root).replace(/^~(?=[/\\])/, homedir());
      return !isAbsolute(expanded) && /[/\\]/.test(expanded) ? resolve(root, expanded) : expanded;
    };
    const runtime = await resolveRuntime({ root, extensionPath: this.context.extensionUri.fsPath,
      pythonPath: config.get<string>('pythonPath'), clangPath: config.get<string>('clangPath'), libclangPath: config.get<string>('libclangPath') });
    const configured = config.get<string>('compilationDatabasePath', '');
    const database = await findCompilationDatabase(active?.fsPath ?? join(root, '__struct_index__.c'), root, configured ? path(configured) : '');
    const storage = this.context.storageUri ?? this.context.globalStorageUri;
    await mkdir(storage.fsPath, { recursive: true });
    const index = new WorkspaceIndex(this.pool.get(runtime.python, runtime.script), join(storage.fsPath, 'kernel-index.sqlite'), {
      clangPath: runtime.clang, libclangPath: runtime.library,
      extraArguments: config.get<string[]>('clangArgs', []),
    });
    return this.lastService = { index, database: database ?? '', root };
  }

  private async show(title: string, report: unknown): Promise<void> {
    this.output.appendLine(`${title}: ${JSON.stringify(report)}`);
    const document = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify({ title, ...report as object }, null, 2) });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  async checkEnvironment(): Promise<void> {
    try {
      if (!vscode.workspace.isTrusted) throw new Error('请先信任工作区，再检查本地解析环境。');
      const resource = vscode.window.activeTextEditor?.document.uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      const root = resource ? vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath ?? dirname(resource.fsPath) : this.context.extensionUri.fsPath;
      const config = vscode.workspace.getConfiguration('kernelStructGraph', resource);
      const runtime = await resolveRuntime({ root, extensionPath: this.context.extensionUri.fsPath,
        pythonPath: config.get<string>('pythonPath'), clangPath: config.get<string>('clangPath'), libclangPath: config.get<string>('libclangPath') });
      const report = await this.pool.get(runtime.python, runtime.script).request('runtimeInfo', {
        cwd: root, clangPath: runtime.clang, libclangPath: runtime.library,
      });
      await this.show('结构体解析环境检查', { extensionHost: { platform: process.platform, architecture: process.arch, remote: vscode.env?.remoteName },
        tools: runtime, ...report });
    } catch (error) { void vscode.window.showErrorMessage(`环境检查失败：${String(error)}`); }
  }

  async build(validation = false): Promise<void> {
    try {
      const service = await this.service(); if (!service) return;
      if (!service.database) throw new Error('未找到 compile_commands.json，请先生成内核编译数据库。');
      const scope = await vscode.window.showQuickPick([
        { label: '代表性编译单元', description: 'PCI、网络、进程、内存、文件系统与工作队列', all: false },
        { label: '全部 C 编译记录', description: '耗时取决于内核配置，可取消并增量继续', all: true },
      ], { placeHolder: validation ? '选择后端回归验证范围' : '选择索引构建范围' });
      if (!scope) return;
      const mode = await vscode.window.showQuickPick([
        { label: '类型与反向引用', relationships: false, description: '快速建立结构体定义、字段引用与函数定义索引' },
        { label: '类型与内核关系', relationships: true, description: '读取函数体，分析宿主、回调、成员访问与参数流转' },
      ], { placeHolder: '选择分析深度' });
      if (!mode) return;
      const report = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: validation ? '验证内核分析后端' : '构建内核结构索引', cancellable: true }, async (progress, token) => {
        const controller = new AbortController();
        const listener = token.onCancellationRequested(() => controller.abort());
        if (token.isCancellationRequested) controller.abort();
        try {
          const index = await service.index.build(service.database, { all: scope.all, relationships: mode.relationships, signal: controller.signal,
            progress: (done, total, entry) => progress.report({ message: `${done}/${total} · ${entry.file}` }) });
          const layoutVerification = validation && !controller.signal.aborted ? await service.index.verifyLayouts() : undefined;
          return { ...index, layoutVerification };
        }
        finally { listener.dispose(); }
      });
      await writeFile(join((this.context.storageUri ?? this.context.globalStorageUri).fsPath, validation ? 'validation-report.json' : 'index-report.json'), JSON.stringify(report, null, 2));
      await this.show(validation ? '内核后端验证报告' : '内核增量索引报告', report);
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }

  async query(kind: 'types' | 'reverse' | 'relations' | 'flows'): Promise<void> {
    try {
      const service = await this.service(); if (!service) return;
      const name = await vscode.window.showInputBox({ prompt: '输入结构体或 typedef 名称', placeHolder: 'task_struct / pci_driver / sk_buff' });
      if (name === undefined) return;
      const found = await service.index.query('types', { name });
      if (!found.results.length) { await this.show('索引查询', { ...found, message: '没有有效索引结果。请先构建索引；修改源码后运行增量构建。' }); return; }
      const items: (vscode.QuickPickItem & { record: any })[] = found.results.map((record: any) => ({
        label: `${record.recordKind} ${record.name}`, description: `${record.source?.file ?? ''}:${record.source?.line ?? ''}`,
        detail: `${record.contexts[0]?.architecture ?? ''} · ${record.contextCount ?? record.contexts.length} 个上下文`, record,
      }));
      const selected = await vscode.window.showQuickPick(items, { placeHolder: '选择类型与编译配置', matchOnDescription: true, matchOnDetail: true });
      if (!selected) return;
      if (kind === 'types') { await this.show('结构体索引结果', selected.record); return; }
      const member = ['relations', 'flows'].includes(kind) ? await vscode.window.showInputBox({ prompt: '成员名（留空查询整个结构体）', placeHolder: 'probe / count / node' }) : '';
      if (member === undefined) return;
      await this.show(kind === 'reverse' ? '结构体反向引用' : kind === 'flows' ? '成员跨函数流转' : '内核关系证据', await service.index.query(kind, { usr: selected.record.id, variantId: selected.record.variantId, member: member || undefined }));
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }

  async analyzeRelations(): Promise<void> {
    const service = await this.service();
    if (!service) return;
    const dataset = await this.analyzer.analyze(undefined, { reuseContext: true, relationships: true, selectRoot: false });
    if (dataset) {
      const indexed = this.analyzer.lastRequest ? await service.index.indexDataset(this.analyzer.lastRequest) : undefined;
      await this.show('当前翻译单元的内核关系', { sourceFile: dataset.sourceFile, architecture: dataset.architecture, compilation: dataset.compilation,
        analysis: dataset.analysis, functions: dataset.functions, diagnostics: dataset.diagnostics, indexed });
    }
  }

  async verifyBinary(): Promise<void> {
    try {
      const dataset = this.currentDataset();
      const record = dataset?.structs.find((item) => item.id === dataset.rootId);
      if (!record || record.layoutSource !== 'clang') throw new Error('请先用 View Struct Map 打开需要校验的真实结构体，并将它设为起始类型。');
      const service = await this.service(); if (!service) return;
      const files = await vscode.window.showOpenDialog({ title: '选择同一内核配置的 vmlinux、模块或含 DWARF/BTF 的对象文件', canSelectMany: false });
      if (!files?.length) return;
      await this.show('DWARF/BTF 布局校验', { architecture: dataset!.architecture, compilation: dataset!.compilation,
        result: await service.index.verifyBinary(files[0]!.fsPath, record) });
    } catch (error) { void vscode.window.showErrorMessage(String(error)); }
  }
}
