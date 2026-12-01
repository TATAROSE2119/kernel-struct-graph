import type { ReadingDocument } from '../../../shared/types';
import type { GraphState } from './model';

export interface ReadingUiState {
  version: 2;
  sessionId: string;
  entries: Record<string, unknown>;
}

export function restoreReadingState(document: ReadingDocument, value: unknown): ReadingUiState {
  const state: ReadingUiState = { version: 2, sessionId: document.history.sessionId, entries: {} };
  if (!value || typeof value !== 'object') return state;
  const saved = value as Partial<ReadingUiState> & { datasetId?: string };
  if (saved.version === 2 && saved.sessionId === state.sessionId && saved.entries && typeof saved.entries === 'object') {
    for (const entry of document.history.entries) {
      if (Object.hasOwn(saved.entries, entry.id)) state.entries[entry.id] = saved.entries[entry.id];
    }
  } else if (!saved.version && saved.datasetId === document.dataset.id) {
    // Migrate the old single-graph browser/webview state.
    state.entries[document.history.currentId] = saved;
  }
  return state;
}

export function saveReadingEntry(document: ReadingDocument, saved: unknown, entryId: string, graph: GraphState): ReadingUiState {
  const state = restoreReadingState(document, saved);
  if (document.history.entries.some((entry) => entry.id === entryId)) state.entries[entryId] = graph;
  return state;
}
