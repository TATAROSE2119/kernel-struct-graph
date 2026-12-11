import { mockDataset } from '../../shared/mockData';
import type { ExtensionMessage, ReadingDocument, ThemeKind, WebviewMessage, WorkspaceIndexBuildOptions, WorkspaceIndexBuildState } from '../../shared/types';
import { ReadingHistory } from '../../shared/ReadingHistory';

interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window { acquireVsCodeApi?: () => VsCodeApi }
}

// Acquire the VS Code API exactly once; never expose it on window.
const api = typeof window !== 'undefined' ? window.acquireVsCodeApi?.() : undefined;
export const hasWorkspaceIndexActions = !!api;
let previewId = 0;
const preview = api ? undefined : new ReadingHistory('browser-preview', () => `preview:${previewId++}`);
preview?.open(mockDataset);
const documentListeners = new Set<(document: ReadingDocument) => void>();
const indexBuildListeners = new Set<(state: WorkspaceIndexBuildState) => void>();
const themeListeners = new Set<(theme: ThemeKind) => void>();
let lastHostTheme: ThemeKind | undefined;
type ExportRequest = Extract<ExtensionMessage, { type: 'exportRequested' }>;
const exportListeners = new Set<(request: ExportRequest) => void>();
type LoadResponse = Extract<ExtensionMessage, { type: 'dataset' | 'empty' }>;
export type ResolutionResponse = Extract<ExtensionMessage, { type: 'incompleteResolved' }>;
const pending = new Map<string, {
  resolve: (message: LoadResponse) => void;
  reject: (error: Error) => void;
}>();
const pendingResolutions = new Map<string, (message: ResolutionResponse) => void>();

if (typeof window !== 'undefined') window.addEventListener('message', (event: MessageEvent<ExtensionMessage>) => {
  const message = event.data;
  if (!message) return;
  if (message.type === 'exportRequested') {
    for (const listener of exportListeners) listener(message);
    return;
  }
  if (message.type === 'historyChanged') {
    for (const listener of documentListeners) listener(message);
    return;
  }
  if (message.type === 'workspaceIndexBuildState') {
    for (const listener of indexBuildListeners) listener(message);
    return;
  }
  if (message.type === 'themeChanged') {
    lastHostTheme = message.theme;
    for (const listener of themeListeners) listener(message.theme);
    return;
  }
  if (message.type === 'incompleteResolved') {
    pendingResolutions.get(message.requestId)?.(message);
    return;
  }
  if (message.type !== 'dataset' && message.type !== 'empty' && message.type !== 'error') return;
  const request = pending.get(message.requestId);
  if (!request) return;
  pending.delete(message.requestId);
  if (message.type === 'error') request.reject(new Error(message.message));
  else request.resolve(message);
});

export async function loadDocument(): Promise<ReadingDocument | undefined> {
  if (!api) return preview!.current();
  const requestId = crypto.randomUUID();
  const result = await new Promise<LoadResponse>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new Error('Loading timed out. Try again.'));
    }, 10_000);
    pending.set(requestId, {
      resolve: (message) => { window.clearTimeout(timer); resolve(message); },
      reject: (error) => { window.clearTimeout(timer); reject(error); },
    });
    api.postMessage({ type: 'loadDataset', requestId });
  });
  if (result.theme) {
    lastHostTheme = result.theme;
    for (const listener of themeListeners) listener(result.theme);
  }
  if (result.type !== 'dataset') return;
  if (result.indexBuildState) for (const listener of indexBuildListeners) listener(result.indexBuildState);
  return { dataset: result.dataset, history: result.history };
}

export function onDocumentChanged(listener: (document: ReadingDocument) => void): () => void {
  documentListeners.add(listener);
  return () => { documentListeners.delete(listener); };
}

export function navigateHistory(direction: 'back' | 'forward'): void {
  if (api) { api.postMessage({ type: 'navigateHistory', direction }); return; }
  const document = preview!.navigate(direction);
  if (document) for (const listener of documentListeners) listener(document);
}

export function goToHistory(entryId: string): void {
  if (api) { api.postMessage({ type: 'goToHistory', entryId }); return; }
  const document = preview!.goTo(entryId);
  if (document) for (const listener of documentListeners) listener(document);
}

export function openRoot(structId: string): void {
  if (api) { api.postMessage({ type: 'openRoot', structId }); return; }
  const document = preview!.openRoot(structId);
  if (document) for (const listener of documentListeners) listener(document);
}

export function openSource(structId: string, fieldId?: string): void {
  api?.postMessage({ type: 'openSource', structId, fieldId });
}

export function openSourceLocation(file: string, line: number, column?: number): void {
  api?.postMessage({ type: 'openSourceLocation', file, line, column });
}

export function buildWorkspaceIndex(entryId: string, options: WorkspaceIndexBuildOptions): void {
  api?.postMessage({ type: 'buildWorkspaceIndex', entryId, ...options });
}

export function listWorkspaceConflicts(entryId: string): void {
  api?.postMessage({ type: 'listWorkspaceConflicts', entryId });
}

export function onWorkspaceIndexBuild(listener: (state: WorkspaceIndexBuildState) => void): () => void {
  indexBuildListeners.add(listener);
  return () => { indexBuildListeners.delete(listener); };
}

export function onThemeChanged(listener: (theme: ThemeKind) => void): () => void {
  themeListeners.add(listener);
  if (lastHostTheme) listener(lastHostTheme);
  return () => { themeListeners.delete(listener); };
}

export function resolveIncompleteType(structId: string, structName: string, layoutDigest?: string): Promise<ResolutionResponse> {
  const requestId = crypto.randomUUID();
  const request = { type: 'resolveIncomplete' as const, requestId, structId, structName, layoutDigest };
  const failure = (message: string): ResolutionResponse => ({ type: 'incompleteResolved', requestId, structId, message });
  if (!api) return Promise.resolve(failure('The Workspace Struct Index is unavailable in this preview.'));
  return new Promise((resolve) => {
    const finish = (message: ResolutionResponse) => {
      if (message.structId !== structId) return;
      window.clearTimeout(timer);
      pendingResolutions.delete(requestId);
      resolve(message);
    };
    const timer = window.setTimeout(() => finish(failure('Workspace index resolution timed out. Try again.')), 35_000);
    pendingResolutions.set(requestId, finish);
    try { api.postMessage(request); }
    catch { finish(failure('Cannot contact the Workspace Struct Index. Try again.')); }
  });
}

export function requestExport(entryId: string): void { api?.postMessage({ type: 'requestExport', entryId }); }
export function graphReady(entryId: string): void { api?.postMessage({ type: 'ready', entryId }); }
export function onExport(listener: (request: ExportRequest) => void): () => void {
  exportListeners.add(listener); return () => { exportListeners.delete(listener); };
}
export function sendExport(exportId: string, data: string): void { api?.postMessage({ type: 'saveExport', exportId, data }); }
export function failExport(exportId: string, message: string): void { api?.postMessage({ type: 'exportFailed', exportId, message }); }

const storageKey = 'kernel-struct-graph-state-v1';

export function readState(): unknown {
  if (api) return api.getState();
  try { return JSON.parse(localStorage.getItem(storageKey) ?? 'null') as unknown; }
  catch { return undefined; }
}

export function saveState(state: unknown): void {
  if (api) { api.setState(state); return; }
  try { localStorage.setItem(storageKey, JSON.stringify(state)); }
  catch { /* Browser preview can run with storage disabled. */ }
}
