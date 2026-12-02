import { mockDataset } from '../../shared/mockData';
import type { ExtensionMessage, ReadingDocument, WebviewMessage } from '../../shared/types';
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
const api = window.acquireVsCodeApi?.();
let previewId = 0;
const preview = api ? undefined : new ReadingHistory('browser-preview', () => `preview:${previewId++}`);
preview?.open(mockDataset);
const documentListeners = new Set<(document: ReadingDocument) => void>();
type ExportRequest = Extract<ExtensionMessage, { type: 'exportRequested' }>;
const exportListeners = new Set<(request: ExportRequest) => void>();
type LoadResponse = Extract<ExtensionMessage, { type: 'dataset' | 'empty' }>;
const pending = new Map<string, {
  resolve: (message: LoadResponse) => void;
  reject: (error: Error) => void;
}>();

window.addEventListener('message', (event: MessageEvent<ExtensionMessage>) => {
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
  return result.type === 'dataset' ? { dataset: result.dataset, history: result.history } : undefined;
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
