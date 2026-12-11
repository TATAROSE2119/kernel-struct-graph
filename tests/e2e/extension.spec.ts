import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deviceModelHeader } from '../fixtures/compileDatabaseExample';

// Only the desktop VS Code API is replaced; the parser and renderer are real.
async function createHost(page: Page | undefined, sourceFile?: string, trusted = true, options: {
  selectedName?: string; output?: string; translationUnit?: string; workspace?: string; pythonPath?: string;
  cursorOffset?: number; selection?: { start: number; end: number }; content?: string;
  exportFormat?: 'png' | 'svg'; cancelSave?: boolean;
  queryName?: string; member?: string;
  indexAll?: boolean;
  clangArgs?: string[]; filterChoices?: (string | undefined)[]; failSettingsWrite?: boolean;
} = {}) {
  const require = createRequire(path.resolve('package.json'));
  const Module = require('node:module');
  const originalLoad = Module._load;
  const commands = new Map<string, (...args: unknown[]) => unknown>();
  let receive: (message: unknown) => Promise<void>;
  let response: any;
  let dataset: any;
  let panels = 0;
  let views = 0;
  let provider: any;
  let reveals = 0;
  let disposed: (() => void) | undefined;
  const errors: string[] = [];
  const errorActions: string[][] = [];
  const settings: Record<string, unknown> = { clangArgs: options.clangArgs ?? [] };
  const settingsWrites: { key: string; value: unknown; target: number }[] = [];
  const navigation: any[] = [];
  const pickers: any[][] = [];
  const writes: { uri: any; bytes: Buffer }[] = [];
  const uri = (value: string) => ({ fsPath: value, scheme: 'file', toString: () => `file://${value}` });
  const disposable = () => ({ dispose() {} });
  const source = options.content ?? (sourceFile ? await readFile(sourceFile, 'utf8') : '');
  const positionAt = (offset: number) => {
    const lines = source.slice(0, offset).split('\n');
    return { line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const offsetAt = (position: { line: number; character: number }) => {
    const lines = source.split('\n');
    return lines.slice(0, position.line).reduce((offset, line) => offset + line.length + 1, 0) + position.character;
  };
  const editorSelection = () => {
    const offset = options.cursorOffset ?? Math.max(0, source.indexOf(options.selectedName ?? 'pci_driver'));
    const start = options.selection?.start ?? offset;
    const end = options.selection?.end ?? offset;
    return { active: positionAt(end), start: positionAt(start), end: positionAt(end), isEmpty: start === end };
  };
  const document = sourceFile ? {
    uri: uri(sourceFile), isDirty: false, languageId: 'c',
    getText: (range?: { start: { line: number; character: number }; end: { line: number; character: number } }) => range ? source.slice(offsetAt(range.start), offsetAt(range.end)) : source,
    offsetAt,
    getWordRangeAtPosition: (position: { line: number; character: number }) => {
      let start = offsetAt(position), end = start;
      while (start > 0 && /[\w$]/.test(source[start - 1]!)) start--;
      while (end < source.length && /[\w$]/.test(source[end]!)) end++;
      return start === end ? undefined : { start: positionAt(start), end: positionAt(end) };
    },
  } : undefined;
  const view = {
    webview: {
      html: '', cspSource: 'http://127.0.0.1:4173',
      asWebviewUri: (resource: { fsPath: string }) => `http://127.0.0.1:4173/assets/${path.basename(resource.fsPath)}`,
      onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return disposable(); },
      postMessage: async (message: unknown) => {
        response = message;
        if ((message as any).dataset) dataset = (message as any).dataset;
        if (page && page.url().endsWith('/host-webview') && !page.isClosed()) {
          await page.evaluate((payload) => window.postMessage(payload, '*'), message);
        }
        return true;
      },
    },
    onDidDispose: (listener: () => void) => { disposed = listener; return disposable(); },
    show: () => { reveals++; },
    dispose: () => { disposed?.(); },
  };
  const vscode = {
    Uri: { file: uri, joinPath: (base: { fsPath: string }, ...parts: string[]) => uri(path.join(base.fsPath, ...parts)) },
    ViewColumn: { Beside: 2, One: 1 }, ProgressLocation: { Notification: 15 },
    ConfigurationTarget: { WorkspaceFolder: 3 },
    Position: class { constructor(public line: number, public character: number) {} },
    Range: class { constructor(public start: unknown, public end: unknown) {} },
    workspace: {
      isTrusted: trusted, textDocuments: document ? [document] : [],
      workspaceFolders: [{ uri: uri(options.workspace ?? process.cwd()) }],
      fs: { writeFile: async (target: any, bytes: Uint8Array) => { writes.push({ uri: target, bytes: Buffer.from(bytes) }); } },
      getWorkspaceFolder: () => ({ uri: uri(options.workspace ?? process.cwd()) }),
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => key === 'pythonPath' && options.pythonPath ? options.pythonPath : key === 'clangPath' && process.env.KSG_CLANG ? process.env.KSG_CLANG : settings[key] ?? fallback,
        update: async (key: string, value: unknown, target: number) => {
          if (options.failSettingsWrite) throw new Error('Settings are read-only');
          settings[key] = value; settingsWrites.push({ key, value, target });
        } }),
      openTextDocument: async (file: any) => {
        if (typeof file.content === 'string') return { uri: { scheme: 'untitled' }, getText: () => file.content, languageId: file.language };
        const content = await readFile(file.fsPath, 'utf8');
        return { uri: file, isDirty: false, languageId: 'c', getText: () => content };
      },
    },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: () => disposable(),
      activeTextEditor: document ? { document, get selection() { return editorSelection(); } } : undefined,
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
      createWebviewPanel: () => { panels++; throw new Error('Struct Map must use the sidebar view'); },
      registerWebviewViewProvider: (id: string, value: unknown) => {
        expect(id).toBe('kernelStructGraph.map'); provider = value; return disposable();
      },
      showErrorMessage: async (message: string, ...actions: string[]) => { errors.push(message); errorActions.push(actions); return options.filterChoices?.shift(); },
      showInformationMessage: async () => {},
      showInputBox: async (params: any) => params.prompt.includes('Member name') ? options.member ?? '' : options.queryName ?? options.selectedName ?? 'pci_driver',
      showSaveDialog: async (params: any) => options.cancelSave ? undefined : params.defaultUri,
      showQuickPick: async (items: any[]) => { pickers.push(items); return items.find((item) => item.value === options.exportFormat && options.exportFormat)
        ?? items.find((item) => options.indexAll && item.all === true)
        ?? items.find((item) => options.translationUnit && item.entry?.file === options.translationUnit)
        ?? items.find((item) => item.entry?.output === options.output && options.output)
        ?? items.find((item) => item.struct?.name === (options.selectedName ?? 'pci_driver')) ?? items[0]; },
      withProgress: async (_: unknown, run: any) => run({ report() {} }, { isCancellationRequested: false, onCancellationRequested: disposable }),
      showTextDocument: async (doc: any, options: any) => { navigation.push({ document: doc, ...options }); },
    },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => { commands.set(id, handler); return disposable(); },
      executeCommand: async (id: string) => {
        expect(id).toBe('kernelStructGraph.map.focus');
        if (!views) { views++; provider.resolveWebviewView(view); }
      },
    },
  };
  Module._load = function (id: string, ...args: unknown[]) {
    if (id === 'vscode') return vscode;
    return originalLoad.call(this, id, ...args);
  };
  let extension: { activate: (context: unknown) => void; deactivate: () => void };
  try {
    const entry = path.resolve('dist/extension.cjs');
    delete require.cache[entry];
    extension = require(entry);
  } finally { Module._load = originalLoad; }
  const subscriptions: { dispose(): void }[] = [];
  const storagePath = path.resolve(`artifacts/e2e-cache/${Date.now()}-${Math.random().toString(16).slice(2)}`);
  extension.activate({ extensionUri: uri(process.cwd()), subscriptions, storageUri: uri(storagePath) });
  const deactivate = extension.deactivate;
  extension = { activate: extension.activate, deactivate: () => { deactivate(); view.dispose(); subscriptions.forEach((item) => item.dispose()); } };
  await page?.exposeFunction('structGraphHostMessage', async (message: unknown) => {
    response = undefined;
    await receive!(message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return response;
  });
  await page?.addInitScript(() => {
    (window as any).acquireVsCodeApi = () => ({
      getState: () => JSON.parse(sessionStorage.getItem('host-state') ?? 'null'),
      setState: (state: unknown) => sessionStorage.setItem('host-state', JSON.stringify(state)),
      postMessage: async (message: unknown) => {
        await (window as any).structGraphHostMessage(message);
      },
    });
  });
  const browserErrors: string[] = [];
  page?.on('pageerror', (error) => browserErrors.push(error.message));
  page?.on('console', (message) => {
    if (message.type() === 'error' || (message.type() === 'warning' && /couldn't create edge|source handle id/i.test(message.text()))) browserErrors.push(message.text());
  });
  await page?.route('**/assets/index.*', async (route) => {
    const file = path.basename(new URL(route.request().url()).pathname);
    await route.fulfill({ body: await readFile(`dist/webview/assets/${file}`), contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript' });
  });
  await page?.route('**/host-webview', (route) => route.fulfill({ body: view.webview.html, contentType: 'text/html' }));
  return { commands, view, navigation, errors, errorActions, settingsWrites, browserErrors, extension, pickers, writes, storagePath,
    loadDataset: () => receive!({ type: 'loadDataset', requestId: 'host-test' }),
    sendMessage: async (message: { type: string; requestId?: string; [key: string]: unknown }) => {
      response = undefined;
      await receive!(message);
      if (message.requestId) await expect.poll(() => response?.requestId).toBe(message.requestId);
      return response;
    },
    get views() { return views; },
    get panels() { return panels; }, get reveals() { return reveals; },
    get dataset() { return dataset; },
  };
}

test('unknown argument action saves exact filters and retries the original selection', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ksg-filter-ui-'));
  const file = path.join(directory, 'source.c');
  await writeFile(file, 'struct filter_probe { char tag; int n; };');
  await writeFile(path.join(directory, 'compile_commands.json'), JSON.stringify([{ directory, file,
    arguments: ['gcc', '-fksg-unknown-one', '-fksg-unknown-two', '-c', file] }]));
  const host = await createHost(undefined, file, true, { workspace: directory, selectedName: 'filter_probe',
    filterChoices: ['Filter and Retry', 'Filter and Retry'] });
  try {
    await host.commands.get('kernelStructGraph.viewStructMap')!();
    expect(host.settingsWrites).toEqual([
      { key: 'removeArgs', value: ['-fksg-unknown-one'], target: 3 },
      { key: 'removeArgs', value: ['-fksg-unknown-one', '-fksg-unknown-two'], target: 3 },
    ]);
    await host.loadDataset();
    expect(host.dataset.structs.find((record: any) => record.id === host.dataset.rootId).name).toBe('filter_probe');
    expect(host.dataset.compilation.userRemovedArguments).toEqual(['-fksg-unknown-one', '-fksg-unknown-two']);
    expect(host.dataset.diagnostics.some((item: any) => item.severity === 'warning' && item.message.includes('user configuration'))).toBe(true);
    const count = host.errors.length;
    await host.commands.get('kernelStructGraph.viewStructMap')!();
    expect(host.errors).toHaveLength(count);
    expect(host.settingsWrites).toHaveLength(2);
    await host.commands.get('kernelStructGraph.buildIndex')!();
    const report = JSON.parse(host.navigation.at(-1)!.document.getText());
    expect(report.failed).toBe(0);
    expect(report.results[0].compilation.userRemovedArguments).toEqual(['-fksg-unknown-one', '-fksg-unknown-two']);
  } finally { host.extension.deactivate(); await rm(directory, { recursive: true, force: true }); }
});

test('resolves indexed variants through the sidebar and patches the active reading entry', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ksg-resolve-host-'));
  const current = path.join(directory, 'current.c');
  const near = path.join(directory, 'near.c');
  const far = path.join(directory, 'far.c');
  await writeFile(current, 'struct item; struct root { struct item *next; };');
  await writeFile(near, 'struct child { int value; }; struct item { struct child member; };');
  await writeFile(far, 'struct item { long value[8]; };');
  await writeFile(path.join(directory, 'compile_commands.json'), JSON.stringify([current, near, far].map((file) => ({
    directory, file, arguments: ['clang', ...(file === far ? ['-DFAR=1'] : []), '-c', file],
  }))));
  const host = await createHost(undefined, current, true, { workspace: directory, selectedName: 'root', indexAll: true });
  try {
    await host.commands.get('kernelStructGraph.viewStructMap')!();
    const first = await host.sendMessage({ type: 'loadDataset', requestId: 'first' });
    const forward = first.dataset.structs.find((record: any) => record.name === 'item');
    expect(forward.incomplete).toBe(true);
    expect(first.dataset.indexAvailable).toBeUndefined();
    await host.commands.get('kernelStructGraph.buildIndex')!();
    const indexed = await host.sendMessage({ type: 'loadDataset', requestId: 'indexed' });
    expect(indexed.history.currentId).toBe(first.history.currentId);
    expect(indexed.dataset.indexAvailable).toBe(true);
    expect(indexed.dataset.structs.find((record: any) => record.id === forward.id).indexCandidateCount).toBe(2);
    const resolve = (requestId: string, layoutDigest?: string) => host.sendMessage({
      type: 'resolveIncomplete', requestId, structId: forward.id, structName: forward.name, layoutDigest,
    });
    const result = await resolve('resolve');
    const definition = await realpath(near);
    expect(result).toMatchObject({ type: 'incompleteResolved', struct: { id: forward.id, hasConflict: true,
      resolvedOrigin: { sourceTu: near, headerFile: definition }, source: { file: definition } } });
    expect(result.struct.fields[0].targetStructId).toBe(result.extraStructs[0].id);
    await host.sendMessage({ type: 'openSourceLocation', file: result.struct.resolvedOrigin.headerFile,
      line: result.struct.source.line, column: result.struct.source.column });
    await expect.poll(() => host.navigation.at(-1)?.document.uri.fsPath).toBe(definition);
    const alternate = result.struct.layoutVariants.find((variant: any) => variant.layoutDigest !== result.struct.layoutDigest);
    const switched = await resolve('switch', alternate.layoutDigest);
    expect(switched.struct).toMatchObject({ id: forward.id, layoutDigest: alternate.layoutDigest, resolvedOrigin: { sourceTu: far } });
    const last = await host.sendMessage({ type: 'loadDataset', requestId: 'after-switch' });
    expect(last.history.currentId).toBe(first.history.currentId);
    expect(last.dataset.structs.find((record: any) => record.id === forward.id).layoutDigest).toBe(alternate.layoutDigest);
    await host.commands.get('kernelStructGraph.listConflicts')!();
    expect(JSON.parse(host.navigation.at(-1)!.document.getText())).toMatchObject({ name: 'item', hasConflict: true });
    expect(host.errors).toEqual([]);
  } finally { host.extension.deactivate(); await rm(directory, { recursive: true, force: true }); }
});

test('builds the workspace index from an incomplete field and browses conflicts from the graph', async ({ page }) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ksg-index-webview-'));
  const current = path.join(directory, 'current.c');
  const first = path.join(directory, 'first.c');
  const second = path.join(directory, 'second.c');
  await writeFile(current, 'struct item; struct root { struct item *next; };');
  await writeFile(first, 'struct item { int value; };');
  await writeFile(second, 'struct item { long value[4]; };');
  await writeFile(path.join(directory, 'compile_commands.json'), JSON.stringify([current, first, second].map((file) => ({
    directory, file, arguments: ['clang', ...(file === second ? ['-DWIDE=1'] : []), '-c', file],
  }))));
  const host = await createHost(page, current, true, { workspace: directory, selectedName: 'root' });
  try {
    await host.commands.get('kernelStructGraph.viewStructMap')!();
    await page.goto('/host-webview');
    const root = page.getByRole('article', { name: 'struct root', exact: true });
    const history = page.getByLabel('Reading history');
    const entryId = await history.inputValue();
    await root.getByRole('button', { name: 'Incomplete (Build Index to resolve)', exact: true }).click();
    const index = page.getByRole('region', { name: 'Workspace Index', exact: true });
    await expect(index.getByLabel('Index scope')).toHaveValue('representative');
    await expect(index.getByLabel('Analysis depth')).toHaveValue('types');
    await index.getByLabel('Index scope').selectOption('all');
    await index.getByLabel('Analysis depth').selectOption('relationships');
    const initialPickerCount = host.pickers.length;
    await index.getByRole('button', { name: 'Build Workspace Struct Index' }).click();
    await expect(index.getByRole('status')).toHaveText('Index build complete. 3 indexed · 0 cached · 0 failed.');
    expect(host.pickers).toHaveLength(initialPickerCount);
    expect(JSON.parse(await readFile(path.join(host.storagePath, 'index-report.json'), 'utf8'))).toMatchObject({
      mode: 'all', relationships: true, passed: 3,
    });
    await expect(history).toHaveValue(entryId);
    await expect(history.locator('option')).toHaveCount(1);
    await index.getByRole('button', { name: 'List Conflicting Struct Definitions' }).click();
    await expect.poll(() => {
      const document = host.navigation.at(-1)?.document;
      return document && JSON.parse(document.getText()).name;
    }).toBe('item');
    await page.getByRole('button', { name: 'Workspace Index', exact: true }).click();
    await root.getByRole('button', { name: 'Expand pointer target for next' }).click();
    const target = page.getByRole('article', { name: 'struct item', exact: true });
    await expect(target.getByRole('button', { name: 'Resolved from first.c' })).toBeVisible();
    expect(host.errors).toEqual([]);
    expect(host.browserErrors).toEqual([]);
  } finally { host.extension.deactivate(); await rm(directory, { recursive: true, force: true }); }
});

for (const failSettingsWrite of [false, true]) {
  test(`unknown argument ${failSettingsWrite ? 'failed settings write' : 'dismissal'} does not enable filtering`, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ksg-filter-ui-'));
    const file = path.join(directory, 'source.c');
    await writeFile(file, 'struct filter_probe { int n; };');
    const host = await createHost(undefined, file, true, { workspace: directory, selectedName: 'filter_probe',
      clangArgs: ['-fksg-unknown'], failSettingsWrite, filterChoices: failSettingsWrite ? ['Filter and Retry'] : [] });
    try {
      await host.commands.get('kernelStructGraph.viewStructMap')!();
      expect(host.errorActions[0]).toContain('Filter and Retry');
      expect(host.settingsWrites).toEqual([]);
      expect(host.dataset).toBeUndefined();
      if (failSettingsWrite) expect(host.errors.at(-1)).toContain('Settings are read-only');
    } finally { host.extension.deactivate(); await rm(directory, { recursive: true, force: true }); }
  });
}

test('exports a complete graph as PNG and SVG through the native save dialog under CSP', async ({ page }) => {
  const options: { exportFormat: 'png' | 'svg'; cancelSave?: boolean } = { exportFormat: 'svg' };
  const host = await createHost(page, undefined, true, options);
  await host.commands.get('kernelStructGraph.openDemo')!();
  await page.goto('/host-webview');
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await page.getByRole('button', { name: 'Export Image', exact: true }).click();
  await expect.poll(() => host.writes.length).toBe(1);
  const svg = host.writes[0]!.bytes.toString('utf8');
  expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(svg).toContain('pci_driver'); expect(svg).toContain('device_driver'); expect(svg).toContain('bus_type');
  expect(svg).toContain('Padding'); expect(svg).not.toContain('foreignObject');
  await writeFile('artifacts/export-struct-map.svg', svg);
  options.exportFormat = 'png';
  await host.commands.get('kernelStructGraph.exportImage')!();
  await expect.poll(() => host.writes.length).toBe(2);
  const png = host.writes[1]!.bytes;
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(png.readUInt32BE(16)).toBeGreaterThan(1000); expect(png.readUInt32BE(20)).toBeGreaterThan(400);
  await writeFile('artifacts/export-struct-map.png', png);
  options.cancelSave = true;
  await page.getByRole('button', { name: 'Export Image', exact: true }).click();
  await page.waitForTimeout(100);
  expect(host.writes).toHaveLength(2);
  expect(host.errors).toEqual([]); expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('copies the complete graph as a real PNG clipboard item and pastes it without a save dialog', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 420, height: 1000 });
  const host = await createHost(page);
  await host.commands.get('kernelStructGraph.openDemo')!();
  await page.goto('/host-webview');
  await page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true }).getByRole('tab', { name: 'Memory Layout' }).click();
  await page.evaluate(() => {
    const write = navigator.clipboard.write.bind(navigator.clipboard);
    navigator.clipboard.write = (items) => {
      document.body.dataset.copyActivation = String(navigator.userActivation.isActive);
      return write(items);
    };
  });
  await page.getByRole('button', { name: 'Copy Image', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Image copied' })).toBeVisible();
  expect(await page.locator('body').getAttribute('data-copy-activation')).toBe('true');
  const image = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const png = await items.find((item) => item.types.includes('image/png'))!.getType('image/png');
    const bytes = new Uint8Array(await png.arrayBuffer());
    const bitmap = await createImageBitmap(png);
    const result = { type: png.type, signature: Array.from(bytes.slice(0, 8)), width: bitmap.width, height: bitmap.height };
    bitmap.close(); return result;
  });
  expect(image.type).toBe('image/png');
  expect(image.signature).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(image.width).toBeGreaterThan(1000); expect(image.height).toBeGreaterThan(400);
  // Exercise a real paste event using the image MIME type, rather than text.
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.contentEditable = 'true'; target.id = 'clipboard-paste-target';
    target.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#12171e';
    target.addEventListener('paste', (event) => {
      event.preventDefault(); target.dataset.pastedType = event.clipboardData?.files[0]?.type ?? '';
    });
    document.body.append(target); target.focus();
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
  await expect(page.locator('#clipboard-paste-target')).toHaveAttribute('data-pasted-type', 'image/png');
  expect(host.writes).toHaveLength(0); expect(host.pickers).toHaveLength(0);
  expect(host.errors).toEqual([]); expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('explains when the image clipboard is unavailable or access is denied without claiming success', async ({ page }) => {
  const host = await createHost(page);
  await host.commands.get('kernelStructGraph.openDemo')!();
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); });
  await page.goto('/host-webview');
  const copy = page.getByRole('button', { name: 'Copy Image', exact: true });
  await copy.click();
  await expect(page.getByRole('alert')).toContainText('Image clipboard is not supported');
  await expect(copy).toBeEnabled();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      write: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
    } });
  });
  await copy.click();
  await expect(page.getByRole('alert')).toContainText('Cannot access the image clipboard');
  await expect(copy).toBeEnabled();
  // Let PNG generation settle even when the browser rejected the write first.
  await page.waitForTimeout(300);
  await expect(page.getByText('Image copied. Paste it into a conversation or document.')).toHaveCount(0);
  expect(host.writes).toHaveLength(0); expect(host.pickers).toHaveLength(0);
  expect(host.errors).toEqual([]); expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('backend commands produce relation evidence, persistent queries and a batch validation report', async ({ page }) => {
  const host = await createHost(page, path.resolve('examples/kernel_patterns.c'), true, { selectedName: 'driver', member: 'count' });
  await host.commands.get('kernelStructGraph.analyzeRelations')!();
  expect(host.errors).toEqual([]);
  const report = JSON.parse(host.navigation.at(-1)!.document.getText());
  expect(report.analysis.ownership).toHaveLength(2);
  expect(report.indexed.status).toBe('passed');
  await host.commands.get('kernelStructGraph.traceMember')!();
  const flows = JSON.parse(host.navigation.at(-1)!.document.getText());
  expect(flows.results[0].path.map((step: any) => step.callee.name)).toEqual(['forward_value', 'set_value']);
  expect(host.errors).toEqual([]);
  host.extension.deactivate();

  const otherPage = await page.context().newPage();
  const databaseHost = await createHost(otherPage, path.resolve('examples/compile_database/driver.c'), true, { selectedName: 'model_driver', output: 'driver64.o' });
  await databaseHost.commands.get('kernelStructGraph.validateBackend')!();
  expect(databaseHost.errors).toEqual([]);
  const validation = JSON.parse(databaseHost.navigation.at(-1)!.document.getText());
  expect(validation.completed).toBeGreaterThan(0);
  expect(validation.failed).toBe(0);
  expect(validation.layoutVerification.status === 'unavailable' || validation.layoutVerification.checks.every((item: any) => ['passed', 'unavailable'].includes(item.status))).toBe(true);
  await databaseHost.commands.get('kernelStructGraph.findOwners')!();
  const owners = JSON.parse(databaseHost.navigation.at(-1)!.document.getText());
  expect(owners.results.some((item: any) => item.member === 'driver')).toBe(true);
  expect(databaseHost.errors).toEqual([]);
  databaseHost.extension.deactivate();
  await otherPage.close();
});

test('checks the parser environment through the packaged native library', async ({ page }) => {
  const host = await createHost(page, undefined, true, { pythonPath: 'python3' });
  await host.commands.get('kernelStructGraph.checkEnvironment')!();
  expect(host.errors).toEqual([]);
  const report = JSON.parse(host.navigation.at(-1)!.document.getText());
  expect(report.python.platform).toBe(process.platform);
  expect(report.bundledRuntime.target).toBe(`${process.platform}-${process.arch}`);
  expect(report.loadedLibrary).toContain(process.platform === 'darwin' ? 'libclang.dylib' : 'libclang.so');
  expect(report.probe.sizeBits).toBeGreaterThan(0);
  host.extension.deactivate();
});

test('built extension reuses one sidebar and serves its production webview under CSP', async ({ page }) => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const menu = manifest.contributes.menus['editor/context'][0];
  expect(manifest.contributes.commands.find((item: any) => item.command === menu.command)?.title).toBe('View Struct Map');
  expect(manifest.contributes.viewsContainers.secondarySidebar[0].id).toBe('kernelStructGraph');
  expect(manifest.contributes.views.kernelStructGraph[0]).toMatchObject({ type: 'webview', id: 'kernelStructGraph.map' });
  const host = await createHost(page);
  const open = host.commands.get('kernelStructGraph.open');
  expect(open).toBeDefined();
  await open!(); await open!();
  expect(host.views).toBe(1);
  expect(host.panels).toBe(0);
  expect(host.reveals).toBe(2);
  expect(host.view.webview.html).toContain("default-src 'none'");
  expect(host.view.webview.html).not.toContain('localhost');
  await page.goto('/host-webview');
  await expect(page.getByText('View Struct Map', { exact: true })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await host.commands.get('kernelStructGraph.openDemo')!();
  await page.goto('/host-webview');
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  await root.getByRole('button', { name: 'Expand pointer target for id_table', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 3 · Embedded: 1 · Pointer links: 2');
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('restores graph filters, layout, dragged positions and camera through root history', async ({ page }) => {
  const host = await createHost(page, path.resolve('examples/driver_model.c'));
  await host.commands.get('kernelStructGraph.viewStructMap')!();
  await page.goto('/host-webview');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  await driver.getByRole('button', { name: 'Expand pointer target for bus', exact: true }).click();
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await driver.getByText('Filter members', { exact: true }).click();
  await driver.getByRole('group', { name: 'driver field type filters', exact: true }).getByRole('button', { name: 'Pointers', exact: true }).click();
  await root.getByRole('group', { name: 'pci_driver field type filters', exact: true }).getByRole('button', { name: 'Structs', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await page.waitForTimeout(400);
  const node = page.locator('.react-flow__node').filter({ has: root });
  const originalPosition = await node.getAttribute('style');
  const header = (await root.locator('.node-header').boundingBox())!;
  await page.mouse.move(header.x + header.width / 2, header.y + 12);
  await page.mouse.down();
  await page.mouse.move(header.x + header.width / 2 + 60, header.y + 55, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => node.getAttribute('style')).not.toBe(originalPosition);
  await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
  await page.waitForTimeout(400);
  const canvas = (await page.getByLabel('Structure relationship canvas', { exact: true }).boundingBox())!;
  const beforePan = await page.locator('.react-flow__viewport').getAttribute('style');
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + 15);
  await page.mouse.wheel(80, 45);
  await expect.poll(() => page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(beforePan);
  await page.waitForTimeout(400);
  const entryId = await page.getByLabel('Reading history', { exact: true }).inputValue();
  const snapshot = await page.evaluate((id) => JSON.parse(sessionStorage.getItem('host-state')!).entries[id], entryId);
  const camera = await page.locator('.react-flow__viewport').evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  await page.getByLabel('Root structure', { exact: true }).selectOption({ label: 'struct bus_type' });
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await expect(page.getByLabel('Reading history').locator('option')).toHaveCount(2);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await expect(root.locator('.field-row')).toHaveCount(1);
  await expect(driver.getByRole('tab', { name: 'Memory Layout' })).toHaveAttribute('aria-selected', 'true');
  await expect(driver.locator('.layout-row')).toHaveCount(2);
  await expect(driver.getByRole('group', { name: 'driver field type filters' }).getByRole('button', { name: 'Pointers', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const restored = await page.evaluate((id) => JSON.parse(sessionStorage.getItem('host-state')!).entries[id], entryId);
  expect(restored.positions).toEqual(snapshot.positions);
  await page.waitForTimeout(400);
  const restoredCamera = await page.locator('.react-flow__viewport').evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  expect(restoredCamera.x).toBeCloseTo(camera.x, 3);
  expect(restoredCamera.y).toBeCloseTo(camera.y, 3);
  expect(restoredCamera.zoom).toBeCloseTo(camera.zoom, 4);
  await page.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await expect(page.getByRole('article', { name: 'struct bus_type', exact: true })).toBeVisible();
  await page.getByLabel('Reading history').selectOption(entryId);
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await page.getByLabel('Root structure', { exact: true }).selectOption({ label: 'struct device' });
  await expect(page.getByRole('article', { name: 'struct device', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Forward', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Reading history').locator('option')).toHaveCount(2);
  await expect(page.getByLabel('Reading history').locator('option').filter({ hasText: 'struct bus_type' })).toHaveCount(0);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('keeps source-command history live without reloading the webview and uses the restored dataset for source jumps', async ({ page }) => {
  const file = path.resolve('examples/driver_model.c');
  const host = await createHost(page, file);
  await host.commands.get('kernelStructGraph.viewStructMap')!();
  await page.goto('/host-webview');
  const html = host.view.webview.html;
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  await root.getByRole('group', { name: 'pci_driver field type filters' }).getByRole('button', { name: 'Callbacks', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
  await page.waitForTimeout(400);
  const readCamera = () => page.locator('.react-flow__viewport').evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  const camera = await readCamera();
  await host.commands.get('kernelStructGraph.openDemo')!();
  await expect(page.getByText('Demo data', { exact: true })).toBeVisible();
  expect(host.view.webview.html).toBe(html);
  await host.commands.get('kernelStructGraph.back')!();
  await expect(page.getByText('Parsed with Clang', { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await expect(root.locator('.field-row')).toHaveCount(1);
  await page.waitForTimeout(400);
  const restoredCamera = await readCamera();
  expect(restoredCamera.x).toBeCloseTo(camera.x, 3);
  expect(restoredCamera.y).toBeCloseTo(camera.y, 3);
  expect(restoredCamera.zoom).toBeCloseTo(camera.zoom, 4);
  await root.getByRole('button', { name: 'Go to definition of pci_driver', exact: true }).click();
  await expect.poll(() => host.navigation.length).toBe(1);
  expect(host.navigation[0].document.uri.fsPath).toBe(file);
  await host.commands.get('kernelStructGraph.forward')!();
  await expect(page.getByText('Demo data', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await page.reload();
  await expect(root.locator('.field-row')).toHaveCount(1);
  await expect(page.getByLabel('Reading history').locator('option')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Forward', exact: true })).toBeEnabled();
  await page.screenshot({ path: 'artifacts/reading-history.png' });
  expect(host.errors).toEqual([]);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('labels and restores same-name types from distinct 32-bit and 64-bit contexts', async ({ page }) => {
  const options = { selectedName: 'model_driver', output: 'driver64.o' };
  const host = await createHost(page, deviceModelHeader, true, options);
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  await page.goto('/host-webview');
  const root = page.getByRole('article', { name: 'struct model_driver', exact: true });
  await expect(root.locator('.node-meta > span').first()).toHaveText('40 B');
  options.output = 'driver32.o';
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  await expect(root.locator('.node-meta > span').first()).toHaveText('24 B');
  const entries = page.getByLabel('Reading history').locator('option');
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toContainText('64-bit');
  await expect(entries.nth(0)).toContainText('driver64.o');
  await expect(entries.nth(1)).toContainText('32-bit');
  await expect(entries.nth(1)).toContainText('driver32.o');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(root.locator('.node-meta > span').first()).toHaveText('40 B');
  await page.getByRole('button', { name: 'Forward', exact: true }).click();
  await expect(root.locator('.node-meta > span').first()).toHaveText('24 B');
  expect(host.errors).toEqual([]);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('opens variables, member expressions, typedefs and shadowed locals from the editor cursor', async ({ page }) => {
  const file = path.resolve('examples/variable_lookup.c');
  const source = await readFile(file, 'utf8');
  const options: { cursorOffset: number; selection?: { start: number; end: number } } = { cursorOffset: 0 };
  const host = await createHost(page, file, true, options);
  const view = host.commands.get('kernelStructGraph.viewStructMap')!;
  for (const [snippet, token, expected] of [
    ['(void)pdev;', 'pdev', 'pci_dev'],
    ['(void)pdev->dev;', 'dev;', 'device'],
    ['(void)handle;', 'handle', 'pci_dev'],
    ['(void)entries[0];', 'entries', 'pci_dev'],
    ['(void)scoped;', 'scoped', 'local_record'],
  ]) {
    options.cursorOffset = source.indexOf(snippet) + snippet.indexOf(token);
    await view();
    expect(host.errors).toEqual([]);
    await page.goto('/host-webview');
    await expect(page.getByRole('article', { name: `struct ${expected}`, exact: true })).toBeVisible();
  }
  options.cursorOffset = source.lastIndexOf('(void)pdev;') + '(void)'.length;
  await view();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct device', exact: true })).toBeVisible();
  const start = source.indexOf('pdev->dev;');
  options.selection = { start, end: start + 'pdev->dev'.length };
  await view();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct device', exact: true })).toBeVisible();
  options.selection = undefined;
  options.cursorOffset = source.indexOf('(void)count;') + '(void)'.length;
  await view();
  expect(host.errors).toHaveLength(1);
  expect(host.errors[0]).toContain('does not refer to a struct');
  expect(host.views).toBe(1);
  expect(host.pickers).toHaveLength(0);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('opens pci_dev and its embedded device from a real kernel C function', async ({ page }) => {
  const rootPath = process.env.KSG_KERNEL_SOURCE;
  test.skip(!rootPath, 'Set KSG_KERNEL_SOURCE to validate cursor resolution in a configured kernel source tree.');
  const file = path.join(rootPath!, 'drivers/pci/pci-driver.c');
  const source = await readFile(file, 'utf8');
  const member = /\bpci_dev->dev\b/.exec(source);
  expect(member).not.toBeNull();
  const options = { workspace: rootPath, cursorOffset: member!.index };
  const host = await createHost(page, file, true, options);
  const view = host.commands.get('kernelStructGraph.viewStructMap')!;
  await view();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  await expect(page.getByRole('article', { name: 'struct pci_dev', exact: true })).toBeVisible();
  options.cursorOffset = member!.index + 'pci_dev->'.length;
  await view();
  expect(host.errors).toEqual([]);
  await page.reload();
  const root = page.getByRole('article', { name: 'struct device', exact: true });
  await expect(root).toBeVisible();
  await root.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(root.locator('.layout-row')).toHaveCount(10);
  await page.screenshot({ path: 'artifacts/kernel-member-selection.png' });
  expect(host.pickers).toHaveLength(0);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('View Struct Map captures the clicked type and updates the same narrow sidebar using bundled libclang', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 1000 });
  const options = { selectedName: 'pci_driver', pythonPath: 'python3' };
  const host = await createHost(page, path.resolve('examples/driver_model.c'), true, options);
  const view = host.commands.get('kernelStructGraph.viewStructMap')!;
  const pending = view();
  // Editor focus/selection may change while Clang parses; keep the original root.
  options.selectedName = 'bus_type';
  await pending;
  expect(host.errors).toEqual([]);
  expect(host.pickers).toHaveLength(0);
  await page.goto('/host-webview');
  await expect(page.getByRole('article', { name: 'struct pci_driver', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Auto Layout', exact: true })).toBeInViewport();
  await expect(page.locator('.toolbar-actions').getByRole('button', { name: 'Fit View', exact: true })).toBeInViewport();
  for (const label of ['Root structure', 'Focus an expanded structure']) {
    const picker = page.getByLabel(label, { exact: true });
    await expect(picker).toBeInViewport();
    expect((await picker.boundingBox())!.width).toBeGreaterThanOrEqual(130);
  }
  const filter = page.getByRole('group', { name: 'pci_driver field type filters', exact: true });
  await filter.getByRole('button', { name: 'Pointers', exact: true }).click();
  await expect(page.getByRole('article', { name: 'struct pci_driver', exact: true }).locator('.field-row')).toHaveCount(2);
  await page.screenshot({ path: 'artifacts/struct-map-sidebar.png' });
  await page.getByLabel('Root structure', { exact: true }).selectOption({ label: 'struct bus_type' });
  await expect(page.getByRole('article', { name: 'struct bus_type', exact: true })).toBeVisible();
  options.selectedName = 'pci_driver';
  await view();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct pci_driver', exact: true })).toBeVisible();
  options.selectedName = 'bus_type';
  await view();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct bus_type', exact: true })).toBeVisible();
  expect(host.views).toBe(1);
  expect(host.panels).toBe(0);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('real Clang analysis reaches the graph, preserves bitfields and opens source definitions', async ({ page }) => {
  const file = path.resolve('examples/driver_model.c');
  const host = await createHost(page, file);
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  expect(host.views).toBe(1);
  await page.goto('/host-webview');
  await expect(page.getByText('Parsed with Clang', { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  const memoryTab = driver.getByRole('tab', { name: 'Memory Layout' });
  // Keyboard activation stays on the tab while the expanded canvas fits its viewport.
  await memoryTab.press('Enter');
  await expect(memoryTab).toHaveAttribute('aria-selected', 'true');
  await expect(driver.locator('.layout-row.is-padding')).toHaveText('17 B41 BPadding7 B');
  await driver.getByRole('button', { name: 'Expand pointer target for bus', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await root.getByRole('button', { name: 'Go to definition of field driver', exact: true }).click();
  await expect.poll(() => host.navigation.length).toBe(1);
  expect(host.navigation[0].document.uri.fsPath).toBe(file);
  expect(host.navigation[0].selection.start.line).toBeGreaterThan(0);
  await driver.getByRole('button', { name: 'Go to definition of field bus', exact: true }).click();
  await expect.poll(() => host.navigation.length).toBe(2);
  expect(host.navigation[1].selection.start.line).toBe((await readFile(file, 'utf8')).split('\n').findIndex((line) => line.includes('const struct bus_type *bus;')));
  await page.getByRole('button', { name: 'Auto Layout', exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/clang-struct-graph.png' });

  await page.getByLabel('Root structure', { exact: true }).selectOption({ label: 'struct layout_example' });
  const layout = page.getByRole('article', { name: 'struct layout_example', exact: true });
  await layout.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(layout.locator('.layout-row').filter({ hasText: 'enabled' })).toContainText('1 bit');
  await layout.getByRole('button', { name: 'Expand pointer target for ports', exact: true }).click();
  await expect(page.getByText('ports · Pointer', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct layout_example', exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 0 · Pointer links: 1');
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('parsing is disabled in an untrusted workspace while demo graphs remain available', async ({ page }) => {
  const host = await createHost(page, path.resolve('examples/driver_model.c'), false);
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.panels).toBe(0);
  expect(host.errors).toEqual(['Trust the workspace before running the local Clang parser.']);
  await host.commands.get('kernelStructGraph.openDemo')!();
  expect(host.views).toBe(1);
  host.extension.deactivate();
});

test('discovers a build database and displays its working directory and CONFIG source', async ({ page }) => {
  const file = path.resolve('examples/compile_database/driver.c');
  const host = await createHost(page, file, true, { selectedName: 'driver_container', output: 'driver64.o' });
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  const root = page.getByRole('article', { name: 'struct driver_container', exact: true });
  await expect(root.locator('.node-meta')).toContainText('40 B');
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Embedded member driver: struct model_driver', exact: true })).toBeVisible();
  await page.getByText('Compilation context · compile_commands.json · CONFIG', { exact: true }).click();
  await expect(page.locator('.compilation-context')).toContainText(path.resolve('examples/compile_database/build'));
  await expect(page.locator('.compilation-context')).toContainText('autoconf.h');
  expect(host.dataset.compilation.output).toBe('driver64.o');
  expect(host.dataset.compileArgs).not.toContain('-c');
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('analyzes a header through the chosen 32-bit translation unit', async ({ page }) => {
  const file = deviceModelHeader;
  const host = await createHost(page, file, true, { selectedName: 'model_driver', output: 'driver32.o' });
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  const node = page.getByRole('article', { name: 'struct model_driver', exact: true });
  await expect(node.locator('.node-meta')).toContainText('24 B');
  await expect(page.getByText('i386-unknown-linux-gnu · 32-bit', { exact: true })).toBeVisible();
  await node.getByRole('button', { name: 'Expand pointer target for bus', exact: true }).click();
  await expect(page.getByRole('article', { name: 'struct model_bus', exact: true })).toBeVisible();
  await node.getByRole('tab', { name: 'Memory Layout' }).click();
  await page.getByRole('button', { name: 'Auto Layout', exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/compilation-database-graph.png' });
  expect(host.dataset.sourceFile).toBe(file);
  expect(host.dataset.compilation.translationUnit).toBe(path.resolve('examples/compile_database/driver.c'));
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('selects an included type at the cursor even when the C file defines private structs', async ({ page }) => {
  const host = await createHost(page, path.resolve('examples/compile_database/driver.c'), true, { selectedName: 'model_driver', output: 'driver64.o' });
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  await expect(page.getByRole('article', { name: 'struct model_driver', exact: true })).toBeVisible();
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('paginates and filters large records while preserving off-page relationships', async ({ page }) => {
  const host = await createHost(page, path.resolve('tests/fixtures/large_struct.c'), true, { selectedName: 'large_type' });
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  const node = page.getByRole('article', { name: 'struct large_type', exact: true });
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(10);
  await node.getByRole('button', { name: 'Expand pointer target for link', exact: true }).click();
  await node.getByRole('button', { name: 'large_type next page', exact: true }).click();
  const filter = node.getByRole('group', { name: 'large_type field type filters', exact: true });
  await filter.getByRole('button', { name: 'Pointers', exact: true }).click();
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(1);
  await filter.getByRole('button', { name: 'Structs', exact: true }).click();
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(2);
  await expect(node.locator('.node-pager')).toHaveCount(0);
  await node.getByLabel('Filter fields in large_type').fill('tail');
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(1);
  await node.getByRole('button', { name: 'Clear field filter for large_type', exact: true }).click();
  await filter.getByRole('button', { name: 'All', exact: true }).click();
  await node.getByRole('button', { name: 'large_type next page', exact: true }).click();
  await expect(node.locator('.hidden-relations')).toContainText('1 hidden field');
  await node.getByRole('button', { name: 'Expand embedded member tail', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await node.getByLabel('Filter fields in large_type').fill('tail');
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(1);
  await node.getByRole('button', { name: 'Clear field filter for large_type', exact: true }).click();
  await expect(node.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(10);
  await node.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(node.locator('.layout-row')).toHaveCount(10);
  await node.getByRole('button', { name: 'large_type next page', exact: true }).click();
  await expect(node.locator('.node-pager')).toContainText('2 /');
  await page.getByLabel('Root structure', { exact: true }).selectOption({ label: 'struct related_type' });
  await expect(page.getByRole('article', { name: 'struct related_type', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(node.locator('.node-pager')).toContainText('2 /');
  await page.reload();
  await expect(node.getByRole('tablist', { name: 'large_type views', exact: true }).getByRole('tab', { name: 'Memory Layout' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('reads PCI driver relationships in the configured real kernel tree', async ({ page }) => {
  const rootPath = process.env.KSG_KERNEL_SOURCE;
  test.skip(!rootPath, 'Set KSG_KERNEL_SOURCE to validate a configured kernel source tree.');
  const options = {
    workspace: rootPath, selectedName: 'pci_driver', translationUnit: path.join(rootPath!, 'drivers/pci/pci-driver.c'),
    exportFormat: 'svg' as 'svg' | 'png',
  };
  const host = await createHost(page, path.join(rootPath!, 'include/linux/pci.h'), true, options);
  await host.commands.get('kernelStructGraph.viewStructMap')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  await root.getByLabel('Filter fields in pci_driver').fill('driver');
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  await driver.getByRole('button', { name: 'Expand pointer target for bus', exact: true }).click();
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(page.getByRole('article', { name: 'struct bus_type', exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await page.getByRole('button', { name: 'Auto Layout', exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/linux-kernel-pci-graph.png' });
  await page.getByRole('button', { name: 'Export Image', exact: true }).click();
  await expect.poll(() => host.writes.length).toBe(1);
  const svg = host.writes[0]!.bytes.toString('utf8');
  expect(svg).toContain('CONFIG'); expect(svg).toContain('bus_type'); expect(svg).toContain('Clang');
  await writeFile('artifacts/linux-kernel-pci-map.svg', svg);
  options.exportFormat = 'png';
  await host.commands.get('kernelStructGraph.exportImage')!();
  await expect.poll(() => host.writes.length).toBe(2);
  await writeFile('artifacts/linux-kernel-pci-map.png', host.writes[1]!.bytes);
  await driver.getByRole('tab', { name: /^Fields/ }).click();
  await driver.getByText('Filter members', { exact: true }).click();
  await driver.getByLabel('Filter fields in driver', { exact: true }).fill('bus');
  const bus = page.getByRole('article', { name: 'struct bus_type', exact: true });
  await bus.getByLabel('Filter fields in bus_type', { exact: true }).fill('name');
  await expect(driver.locator('.field-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Auto Layout', exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/inline-member-preview.png' });
  await root.getByRole('button', { name: 'Clear field filter for pci_driver', exact: true }).click();
  await root.getByRole('group', { name: 'pci_driver field type filters', exact: true }).getByRole('button', { name: 'Callbacks', exact: true }).click();
  await expect(root.locator('.field-row')).not.toHaveCount(0);
  expect(await root.locator('.field-row').count()).toBe(await root.locator('.field-row.kind-function-pointer').count());
  expect(host.pickers).toHaveLength(3);
  options.selectedName = 'device_driver';
  await host.commands.get('kernelStructGraph.viewStructMap')!();
  await page.reload();
  await expect(page.getByRole('article', { name: 'struct device_driver', exact: true })).toBeVisible();
  expect(host.pickers).toHaveLength(3);
  expect(host.views).toBe(1);
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});

test('explores a large e1000e adapter in the configured real kernel tree', async ({ page }) => {
  const rootPath = process.env.KSG_KERNEL_SOURCE;
  test.skip(!rootPath, 'Set KSG_KERNEL_SOURCE to validate a configured kernel source tree.');
  const host = await createHost(page, path.join(rootPath!, 'drivers/net/ethernet/intel/e1000e/e1000.h'), true, {
    workspace: rootPath, selectedName: 'e1000_adapter', translationUnit: path.join(rootPath!, 'drivers/net/ethernet/intel/e1000e/netdev.c'),
  });
  await host.commands.get('kernelStructGraph.analyzeFile')!();
  expect(host.errors).toEqual([]);
  await page.goto('/host-webview');
  const root = page.getByRole('article', { name: 'struct e1000_adapter', exact: true });
  await expect(root.locator('.field-row')).toHaveCount(10);
  await root.getByLabel('Filter fields in e1000_adapter').fill('netdev');
  await root.getByRole('button', { name: 'Expand pointer target for netdev', exact: true }).click();
  const device = page.getByRole('article', { name: 'struct net_device', exact: true });
  await expect(device.locator('.field-row')).toHaveCount(10);
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 0 · Pointer links: 1');
  expect(host.browserErrors).toEqual([]);
  host.extension.deactivate();
});
