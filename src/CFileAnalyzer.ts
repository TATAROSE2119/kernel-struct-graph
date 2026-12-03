import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import type { StructDataset } from '../shared/types';
import { ClangParseError, ClangParser, ClangParserPool, type ClangRequest, type ClangResult } from './ClangParser';
import { filterUserArguments, unknownArgument } from './UserArgumentFilters';
import { CompilationDatabaseReader, findCompilationDatabase, normalizeCompileEntry } from './CompilationDatabase';
import type { CompileEntry } from './CompilationDatabase';
import { contextLabel, HeaderContextIndex } from './HeaderContexts';
import { resolveRuntime } from './RuntimeResolver';

export class CFileAnalyzer {
  lastRequest?: ClangRequest;
  private parser?: { key: string; value: ClangParser };
  private busy = false;
  private readonly databases = new CompilationDatabaseReader();
  private readonly headers = new HeaderContextIndex();
  private recentTranslationUnit?: string;
  private recentContext?: { database: string; fingerprint: string; index: number };

  constructor(private readonly extensionUri: vscode.Uri, private readonly output: vscode.OutputChannel, private readonly pool?: ClangParserPool) {}

  async analyze(resource?: vscode.Uri, options: { reuseContext?: boolean; relationships?: boolean; selectRoot?: boolean } = {}): Promise<StructDataset | undefined> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage('Trust the workspace before running the local Clang parser.');
      return;
    }
    if (this.busy) { void vscode.window.showInformationMessage('Clang is parsing. Wait for the current task to finish.'); return; }
    const editor = vscode.window.activeTextEditor;
    // Capture the target before opening documents, pickers or progress UI.
    const sameEditor = editor && (!resource || resource.toString() === editor.document.uri.toString());
    const range = sameEditor ? editor.document.getWordRangeAtPosition(editor.selection.active) : undefined;
    const selectedText = sameEditor ? editor.document.getText(editor.selection).trim() || (range ? editor.document.getText(range) : '') : '';
    const name = selectedText.replace(/^(struct|union)\s+/, '');
    const selectedName = /^[A-Za-z_]\w*$/.test(name) ? name : '';
    const selectedLine = sameEditor ? editor.selection.active.line + 1 : undefined;
    const contentSnapshot = sameEditor ? editor.document.getText() : undefined;
    let target: ClangRequest['target'];
    if (sameEditor && contentSnapshot !== undefined && (selectedText || range)) {
      // VS Code positions count UTF-16 code units; libclang offsets count UTF-8
      // bytes. Use the final selected character for a whole member expression.
      const selection = editor.selection;
      const rawSelected = editor.document.getText(selection);
      const offset = selection.isEmpty === false && rawSelected.trimEnd()
        ? editor.document.offsetAt(selection.start) + rawSelected.trimEnd().length - 1
        : editor.document.offsetAt(range?.start ?? selection.active);
      target = { offsetBytes: Buffer.byteLength(contentSnapshot.slice(0, offset), 'utf8') };
    }
    let document: vscode.TextDocument | undefined;
    try { document = sameEditor ? editor.document : resource ? await vscode.workspace.openTextDocument(resource) : editor?.document; }
    catch (error) { void vscode.window.showErrorMessage(`Cannot open source file: ${String(error)}`); return; }
    if (!document || document.uri.scheme !== 'file' || !/\.(c|h)$/i.test(document.uri.fsPath)) {
      void vscode.window.showErrorMessage('Open a local .c or .h file first.');
      return;
    }

    this.busy = true;
    try {
      const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? dirname(document.uri.fsPath);
      const canonicalPath = (file: string) => realpath(file).catch(() => resolve(file));
      const filePath = await canonicalPath(document.uri.fsPath);
      const config = vscode.workspace.getConfiguration('kernelStructGraph', document.uri);
      const executable = (value: string) => {
        const expanded = value.replaceAll('${workspaceFolder}', root).replace(/^~(?=[/\\])/, homedir());
        return !isAbsolute(expanded) && /[/\\]/.test(expanded) ? resolve(root, expanded) : expanded;
      };
      const runtime = await resolveRuntime({ root, extensionPath: this.extensionUri.fsPath,
        pythonPath: config.get<string>('pythonPath'), clangPath: config.get<string>('clangPath'), libclangPath: config.get<string>('libclangPath') });
      const { python, script } = runtime;
      const key = JSON.stringify([python, script]);
      if (this.parser?.key !== key) {
        if (!this.pool) this.parser?.value.dispose();
        this.parser = { key, value: this.pool?.get(python, script) ?? new ClangParser(python, script) };
      }
      const extra = config.get<string[]>('clangArgs', []);
      const removeArgs = config.get<string[]>('removeArgs', []);
      const configuredDatabase = config.get<string>('compilationDatabasePath', '').trim();
      const databasePath = await findCompilationDatabase(document.uri.fsPath, root, configuredDatabase ? executable(configuredDatabase) : '');
      let args = ['-x', 'c', '-std=gnu11', ...extra];
      let cwd = root;
      let translationUnit = filePath;
      let compilation: ClangRequest['compilation'] = { mode: 'manual', directory: root, translationUnit: filePath, removedArguments: [] };
      let chosenContext: typeof this.recentContext;
      if (databasePath) {
        const database = await this.databases.read(databasePath);
        let choices = await this.databases.matching(database, document.uri.fsPath);
        const header = /\.h$/i.test(filePath);
        if (!choices.length && !header) throw new Error(`The compilation database has no entry for ${filePath}. Regenerate the database or configure the correct compilationDatabasePath.`);
        let headerEvidence = false;
        if (!choices.length) {
          const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Finding Kbuild compilation contexts for this header' },
            () => this.headers.find(database, filePath));
          choices = found.entries;
          headerEvidence = found.evidence === 'kbuild';
        }
        if (!choices.length) throw new Error('The compilation database has no C translation unit suitable for this header.');
        choices.sort((a, b) => Number(b.file === this.recentTranslationUnit) - Number(a.file === this.recentTranslationUnit));
        let selected: CompileEntry | undefined;
        const recent = this.recentContext;
        if (options.reuseContext && recent?.database === database.path && recent.fingerprint === database.fingerprint) {
          selected = choices.find((entry) => entry.index === recent.index);
        }
        if (!selected && choices.length === 1) selected = choices[0];
        if (!selected) {
          const items: { label: string; description: string; detail: string; entry?: CompileEntry; all?: boolean }[] = choices.map((entry) => ({
            label: contextLabel(entry, database), description: `${entry.file === this.recentTranslationUnit ? 'Recent · ' : ''}${entry.output ?? 'Entry'} · #${entry.index + 1}`,
            detail: `${headerEvidence ? 'Kbuild include record · ' : ''}${entry.directory}`, entry,
          }));
          if (headerEvidence) items.push({ label: 'Show all C compile commands', description: 'Use when dependency records have not been regenerated', detail: '', all: true });
          const choice = await vscode.window.showQuickPick(items, { placeHolder: header ? (headerEvidence ? `Kbuild found ${choices.length} include records. Select the C file you are reading.` : 'Select a C translation unit that includes this header (use its full compilation context)') : 'This file has multiple build configurations. Select a compile command.', matchOnDescription: true, matchOnDetail: true });
          selected = choice?.entry;
          if (choice?.all) selected = (await vscode.window.showQuickPick(database.entries.filter((entry) => /\.c$/i.test(entry.file)).map((entry) => ({
            label: contextLabel(entry, database), description: `${entry.output ?? 'Entry'} · #${entry.index + 1}`, detail: entry.directory, entry,
          })), { placeHolder: 'Select the C file you are reading; parsing will verify that it includes the target header', matchOnDescription: true, matchOnDetail: true }))?.entry;
        }
        if (!selected) return;
        const normalized = await normalizeCompileEntry(database, selected, extra, config.get<string[]>('queryDrivers', []).map(executable), removeArgs);
        args = normalized.arguments;
        cwd = selected.directory;
        translationUnit = selected.file;
        compilation = normalized.context;
        chosenContext = { database: database.path, fingerprint: database.fingerprint, index: selected.index };
      }
      if (!databasePath) {
        const filtered = filterUserArguments(args, removeArgs);
        args = filtered.arguments;
        compilation.removedArguments.push(...filtered.removed);
        compilation.userRemovedArguments = filtered.removed;
      }
      const request: ClangRequest = {
        filePath, content: contentSnapshot ?? document.getText(), cwd, translationUnit, compilation,
        target: options.selectRoot === false ? undefined : target, analysis: options.relationships ? { relationships: true } : undefined,
        arguments: args,
        clangPath: runtime.clang, libclangPath: runtime.library,
        unsavedFiles: await Promise.all(vscode.workspace.textDocuments.filter((doc) => doc.isDirty && doc.uri.scheme === 'file' && /\.(c|h)$/i.test(doc.uri.fsPath))
          .map(async (doc) => ({ filePath: await canonicalPath(doc.uri.fsPath), content: doc.getText() }))),
      };
      if (await canonicalPath(translationUnit) !== filePath) {
        const source = await vscode.workspace.openTextDocument(vscode.Uri.file(translationUnit));
        request.unsavedFiles.push({ filePath: translationUnit, content: source.getText() });
      }
      this.output.appendLine(`Parsing context: ${JSON.stringify(compilation)}\nRequested arguments: ${JSON.stringify(args)}`);
      let parsed: ClangResult;
      while (true) {
        try {
          parsed = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification, title: 'Analyzing C structures with Clang', cancellable: true,
          }, async (_, cancellation) => {
            const controller = new AbortController();
            const listener = cancellation.onCancellationRequested(() => controller.abort());
            if (cancellation.isCancellationRequested) controller.abort();
            try { return await this.parser!.value.parse(request, controller.signal); }
            finally { listener.dispose(); }
          });
          break;
        } catch (error) {
          const arg = unknownArgument(error, request.arguments);
          if (!arg || !vscode.workspace.getWorkspaceFolder(document.uri)) throw error;
          this.output.appendLine(error instanceof Error ? error.message : String(error));
          const action = await vscode.window.showErrorMessage(
            `Clang does not recognize ${arg}. Filtering it may change parsing or structure layouts. Save an exact filter for this workspace folder and retry?`,
            'Filter and Retry', 'Show Output');
          if (action === 'Show Output') { this.output.show(true); return; }
          if (action !== 'Filter and Retry') return;
          // Read again so concurrent edits to settings are preserved. Persist
          // before retrying: a failed write must not silently enable a filter.
          const current = vscode.workspace.getConfiguration('kernelStructGraph', document.uri);
          const updated = [...new Set([...current.get<string[]>('removeArgs', []), arg])];
          await current.update('removeArgs', updated, vscode.ConfigurationTarget.WorkspaceFolder);
          const filtered = filterUserArguments(request.arguments, [arg]);
          request.arguments = filtered.arguments;
          request.compilation!.removedArguments.push(...filtered.removed);
          request.compilation!.userRemovedArguments = [...(request.compilation!.userRemovedArguments ?? []), ...filtered.removed];
          this.output.appendLine(`User enabled removeArgs: ${arg}\nParsing context: ${JSON.stringify(request.compilation)}\nRequested arguments: ${JSON.stringify(request.arguments)}`);
        }
      }
      this.recentTranslationUnit = translationUnit;
      if (chosenContext) this.recentContext = chosenContext;
      this.lastRequest = request;
      if (options.selectRoot === false) return parsed.dataset;

      let candidates = parsed.dataset.structs.filter((struct) => !struct.incomplete && struct.source?.file === filePath);
      if (!candidates.length && /\.c$/i.test(filePath)) candidates = parsed.dataset.structs.filter((struct) => !struct.incomplete);
      const complete = parsed.dataset.structs.filter((struct) => !struct.incomplete);
      // A name under the cursor may come from another included header, even if
      // this C file also defines its own private structures.
      if (parsed.selection && parsed.selection.status !== 'resolved' && options.reuseContext) throw new Error(parsed.selection.message);
      const resolvedId = parsed.selection?.status === 'resolved' ? parsed.selection.structId : undefined;
      let selected = complete.find((struct) => struct.id === resolvedId);
      if (!parsed.selection) selected ??= complete.find((struct) => struct.name === selectedName || struct.aliases?.includes(selectedName));
      if (!selected && selectedLine !== undefined) {
        const line = selectedLine;
        selected = candidates.filter((struct) => struct.source && struct.source.line <= line && (struct.source.endLine ?? struct.source.line) >= line)
          .sort((a, b) => ((a.source!.endLine ?? a.source!.line) - a.source!.line) - ((b.source!.endLine ?? b.source!.line) - b.source!.line))[0];
      }
      if (!selected && options.reuseContext && selectedName) throw new Error(`No complete definition of ${selectedName} exists in the current compilation context. Place the cursor on the struct type name, or use Analyze Current C File to select another context.`);
      selected ??= candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(candidates.map((struct) => ({
        label: `${struct.recordKind ?? 'struct'} ${struct.name}`, description: `${struct.source?.file ?? ''}:${struct.source?.line ?? ''}`, struct,
      })), { placeHolder: 'Select the root structure for the graph', matchOnDescription: true }))?.struct;
      if (!selected) return;
      this.output.appendLine(`${parsed.dataset.parserVersion}: ${document.uri.fsPath}\nTarget: ${parsed.dataset.architecture}\nArguments: ${JSON.stringify(parsed.dataset.compileArgs)}`);
      this.output.appendLine(`Compilation context: ${JSON.stringify(parsed.dataset.compilation)}`);
      if (parsed.selection) this.output.appendLine(`Selected source type: ${JSON.stringify(parsed.selection)}`);
      for (const diagnostic of parsed.dataset.diagnostics ?? []) this.output.appendLine(`${diagnostic.severity}: ${diagnostic.message}`);
      return { ...parsed.dataset, rootId: selected.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.output.appendLine(message);
      if (error instanceof ClangParseError) for (const diagnostic of error.diagnostics) {
        this.output.appendLine(`${diagnostic.source?.file ?? ''}:${diagnostic.source?.line ?? ''}: ${diagnostic.severity}: ${diagnostic.message}`);
      }
      if (message !== 'Parsing cancelled.') {
        const action = await vscode.window.showErrorMessage(message, 'Show Output');
        if (action) this.output.show(true);
      }
      return;
    } finally { this.busy = false; }
  }

  dispose(): void { if (!this.pool) this.parser?.value.dispose(); }
}
