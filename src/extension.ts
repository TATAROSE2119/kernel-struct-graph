import * as vscode from 'vscode';
import { GraphSidebar } from './GraphSidebar';
import { CFileAnalyzer } from './CFileAnalyzer';
import { mockDataset } from '../shared/mockData';
import { ClangParserPool } from './ClangParser';
import { BackendCommands } from './BackendCommands';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Kernel Struct Graph');
  const pool = new ClangParserPool();
  const analyzer = new CFileAnalyzer(context.extensionUri, output, pool);
  const backend: BackendCommands = new BackendCommands(context, pool, analyzer, output, () => sidebar.currentDataset());
  const sidebar = new GraphSidebar(context.extensionUri, output, backend);
  context.subscriptions.push(
    output,
    pool,
    analyzer,
    sidebar,
    vscode.window.registerWebviewViewProvider(GraphSidebar.viewId, sidebar),
    vscode.commands.registerCommand('kernelStructGraph.open', () => sidebar.show()),
    vscode.commands.registerCommand('kernelStructGraph.viewStructMap', async (resource?: vscode.Uri) => {
      const dataset = await analyzer.analyze(resource, { reuseContext: true });
      if (dataset) await sidebar.show(await backend.enrichDataset(dataset));
    }),
    vscode.commands.registerCommand('kernelStructGraph.openDemo', () => sidebar.show(mockDataset)),
    vscode.commands.registerCommand('kernelStructGraph.back', () => sidebar.navigate('back')),
    vscode.commands.registerCommand('kernelStructGraph.forward', () => sidebar.navigate('forward')),
    vscode.commands.registerCommand('kernelStructGraph.exportImage', () => sidebar.requestExport()),
    vscode.commands.registerCommand('kernelStructGraph.buildIndex', () => sidebar.buildWorkspaceIndex()),
    vscode.commands.registerCommand('kernelStructGraph.checkEnvironment', () => backend.checkEnvironment()),
    vscode.commands.registerCommand('kernelStructGraph.validateBackend', () => sidebar.buildWorkspaceIndex(true)),
    vscode.commands.registerCommand('kernelStructGraph.verifyBinary', () => backend.verifyBinary()),
    vscode.commands.registerCommand('kernelStructGraph.findType', () => backend.query('types')),
    vscode.commands.registerCommand('kernelStructGraph.listConflicts', () => backend.listConflicts()),
    vscode.commands.registerCommand('kernelStructGraph.findOwners', () => backend.query('reverse')),
    vscode.commands.registerCommand('kernelStructGraph.queryRelations', () => backend.query('relations')),
    vscode.commands.registerCommand('kernelStructGraph.traceMember', () => backend.query('flows')),
    vscode.commands.registerCommand('kernelStructGraph.analyzeRelations', () => backend.analyzeRelations().catch((error) => { void vscode.window.showErrorMessage(String(error)); })),
    vscode.commands.registerCommand('kernelStructGraph.analyzeFile', async (resource?: vscode.Uri) => {
      const dataset = await analyzer.analyze(resource);
      if (dataset) await sidebar.show(await backend.enrichDataset(dataset));
    }),
  );
  if (vscode.workspace.createFileSystemWatcher) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{c,h,cmd}');
    context.subscriptions.push(watcher, watcher.onDidChange(() => pool.invalidate()), watcher.onDidCreate(() => { pool.invalidate(); backend.invalidateCreated(); }), watcher.onDidDelete(() => pool.invalidate()));
  }
}

export function deactivate(): void {}
