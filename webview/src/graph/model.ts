import type { FieldKind, StructDataset, StructField, StructInfo } from '../../../shared/types';
import { isFieldKind } from './fieldKinds';

export type NodeView = 'fields' | 'layout' | 'collapsed';
export interface Point { x: number; y: number }
export interface Viewport extends Point { zoom: number }

export interface GraphState {
  datasetId: string;
  rootId: string;
  initialRootId: string;
  expanded: Record<string, string[]>;
  views: Record<string, NodeView>;
  positions: Record<string, Point>;
  pages: Record<string, number>;
  filters: Record<string, string>;
  kindFilters: Record<string, FieldKind[]>;
  viewport?: Viewport;
}

export interface Relation {
  id: string;
  source: string;
  target: string;
  field: StructField;
}

export function relationId(structId: string, fieldId: string): string {
  return JSON.stringify([structId, fieldId]);
}

export function createGraphState(dataset: StructDataset): GraphState {
  const state: GraphState = {
    datasetId: dataset.id, rootId: dataset.rootId, initialRootId: dataset.rootId, expanded: {}, views: {}, positions: {}, pages: {}, filters: {}, kindFilters: {},
  };
  for (const relation of dataset.initialRelations) {
    state.expanded[relation.structId] ??= [];
    state.expanded[relation.structId]!.push(relation.fieldId);
  }
  return state;
}

export function getVisibleGraph(dataset: StructDataset, state: GraphState): { structs: StructInfo[]; relations: Relation[] } {
  const catalog = new Map(dataset.structs.map((struct) => [struct.id, struct]));
  const visited = new Set<string>();
  const queue = [state.rootId];
  const structs: StructInfo[] = [];
  const relations: Relation[] = [];

  // Reachability, rather than recursive tree traversal, supports shared types and cycles.
  while (queue.length) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const struct = catalog.get(id);
    if (!struct) continue;
    structs.push(struct);
    const expanded = new Set(state.expanded[id] ?? []);
    for (const field of struct.fields) {
      if (!expanded.has(field.id) || !field.targetStructId || !catalog.has(field.targetStructId)) continue;
      relations.push({ id: relationId(id, field.id), source: id, target: field.targetStructId, field });
      queue.push(field.targetStructId);
    }
  }
  return { structs, relations };
}

export function toggleRelation(dataset: StructDataset, state: GraphState, structId: string, fieldId: string): GraphState {
  const field = dataset.structs.find((struct) => struct.id === structId)?.fields.find((item) => item.id === fieldId);
  if (!field?.targetStructId || !dataset.structs.some((struct) => struct.id === field.targetStructId)) return state;
  const current = state.expanded[structId] ?? [];
  const fields = current.includes(fieldId) ? current.filter((id) => id !== fieldId) : [...current, fieldId];
  return pruneHiddenExpansions(dataset, { ...state, expanded: { ...state.expanded, [structId]: fields } });
}

export function expandOneLevel(dataset: StructDataset, state: GraphState, structId: string, fieldIds?: readonly string[]): GraphState {
  const struct = dataset.structs.find((item) => item.id === structId);
  if (!struct) return state;
  const targets = new Set(dataset.structs.map((item) => item.id));
  const fields = struct.fields.filter((field) => field.targetStructId && targets.has(field.targetStructId) && (!fieldIds || fieldIds.includes(field.id))).map((field) => field.id);
  return { ...state, expanded: { ...state.expanded, [structId]: [...new Set([...(state.expanded[structId] ?? []), ...fields])] } };
}

export function collapseRelations(dataset: StructDataset, state: GraphState, structId: string): GraphState {
  return pruneHiddenExpansions(dataset, { ...state, expanded: { ...state.expanded, [structId]: [] } });
}

function pruneHiddenExpansions(dataset: StructDataset, state: GraphState): GraphState {
  const visible = new Set(getVisibleGraph(dataset, state).structs.map((struct) => struct.id));
  return { ...state, expanded: Object.fromEntries(Object.entries(state.expanded).filter(([id]) => visible.has(id))) };
}

export function restoreGraphState(dataset: StructDataset, value: unknown): GraphState {
  const initial = createGraphState(dataset);
  if (typeof value !== 'object' || value === null) return initial;
  const saved = value as Partial<GraphState>;
  if (saved.datasetId !== dataset.id || (saved.initialRootId ?? dataset.rootId) !== dataset.rootId
    || !dataset.structs.some((struct) => struct.id === saved.rootId)) return initial;
  const state: GraphState = { ...initial, rootId: saved.rootId!, expanded: {}, views: {}, positions: {} };
  const viewport = saved.viewport;
  if (viewport && Number.isFinite(viewport.x) && Number.isFinite(viewport.y)
    && Number.isFinite(viewport.zoom) && viewport.zoom >= 0.15 && viewport.zoom <= 1.8) {
    state.viewport = { x: viewport.x, y: viewport.y, zoom: viewport.zoom };
  }
  for (const struct of dataset.structs) {
    const fields = saved.expanded?.[struct.id];
    if (Array.isArray(fields)) {
      state.expanded[struct.id] = [...new Set(fields.filter((id): id is string => typeof id === 'string' && struct.fields.some((field) => field.id === id && field.targetStructId)))];
    }
    const view = saved.views?.[struct.id];
    if (view === 'fields' || view === 'layout' || view === 'collapsed') state.views[struct.id] = view;
    const page = saved.pages?.[struct.id];
    if (typeof page === 'number' && Number.isSafeInteger(page) && page >= 0) state.pages[struct.id] = page;
    const filter = saved.filters?.[struct.id];
    if (typeof filter === 'string') state.filters[struct.id] = filter.slice(0, 200);
    const kinds = saved.kindFilters?.[struct.id];
    if (Array.isArray(kinds)) state.kindFilters[struct.id] = [...new Set(kinds.filter(isFieldKind))];
    const position = saved.positions?.[struct.id];
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) state.positions[struct.id] = position;
  }
  return pruneHiddenExpansions(dataset, state);
}
