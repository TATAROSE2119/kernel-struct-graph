import type { FieldKind, StructDataset, StructField, StructInfo } from '../../../shared/types';
import type { LayoutSegment } from '../../../shared/layout';
import { isFieldKind } from './fieldKinds';
import { nodeContent, type NodeContent } from './nodeContent';

export type NodeView = 'fields' | 'layout' | 'collapsed';
export type RelationKind = 'embedded' | 'pointer';
export interface Point { x: number; y: number }
export interface Viewport extends Point { zoom: number }
export interface GraphState {
  schemaVersion: 2;
  datasetId: string; rootId: string; initialRootId: string;
  expanded: Record<string, string[]>;
  views: Record<string, NodeView>;
  positions: Record<string, Point>;
  pages: Record<string, number>;
  filters: Record<string, string>;
  kindFilters: Record<string, FieldKind[]>;
  viewport?: Viewport;
}
export interface Relation {
  id: string; source: string; sourceOccurrence: string; sourceHandle: string;
  target: string; memberPath: string; field: StructField;
}
export interface RecordRow { id: string; field?: StructField; segment?: LayoutSegment; child?: RecordProjection }
/** A display occurrence, not a runtime object. Type definitions remain shared. */
export interface RecordProjection {
  id: string; nodeId: string; struct: StructInfo; memberPath: string; fieldPath: string[];
  baseOffsetBits?: number; template?: StructField;
  view: NodeView; content: NodeContent; rows: RecordRow[];
  expanded: string[]; filter: string; kindFilters: FieldKind[];
}
export interface VisibleGraph {
  structs: StructInfo[]; nodes: RecordProjection[];
  occurrences: Map<string, RecordProjection>; relations: Relation[];
}

const INLINE_PREFIX = 'inline:';
const MAX_INLINE_DEPTH = 32;
export function fieldRelationKind(field: StructField): RelationKind | undefined {
  if (!field.targetStructId) return;
  return field.relationKind ?? (['embedded', 'union', 'array'].includes(field.kind) && !field.pointerDepth ? 'embedded' : 'pointer');
}
function occurrencePath(id: string): string[] {
  if (!id.startsWith(INLINE_PREFIX)) return [id];
  try {
    const path: unknown = JSON.parse(id.slice(INLINE_PREFIX.length));
    if (Array.isArray(path) && path.length > 1 && path.length <= MAX_INLINE_DEPTH + 1 && path.every((part) => typeof part === 'string')) return path;
  } catch { /* Discard invalid saved paths. */ }
  return [];
}
export function embeddedOccurrenceId(parentId: string, fieldId: string): string {
  return INLINE_PREFIX + JSON.stringify([...occurrencePath(parentId), fieldId]);
}
export function relationId(occurrenceId: string, fieldId: string): string { return JSON.stringify([occurrenceId, fieldId]); }
export const fieldHandleId = (id: string, fieldId: string) => `field:${relationId(id, fieldId)}`;
export const summaryHandleId = (id: string) => `summary:${id}`;
export const occurrenceDomId = (id: string) => `record-${encodeURIComponent(id)}`;

function resolveOccurrence(catalog: Map<string, StructInfo>, id: string): { struct: StructInfo; nodeId: string; fieldPath: string[] } | undefined {
  const path = occurrencePath(id);
  let struct = catalog.get(path[0] ?? '');
  if (!struct) return;
  const ancestors = new Set([struct.id]);
  for (const fieldId of path.slice(1)) {
    const field = struct.fields.find((item) => item.id === fieldId);
    if (!field || fieldRelationKind(field) !== 'embedded') return;
    const target = catalog.get(field.targetStructId!);
    if (!target || ancestors.has(target.id)) return;
    ancestors.add(target.id); struct = target;
  }
  return { struct, nodeId: path[0]!, fieldPath: path.slice(1) };
}
function emptyState(dataset: StructDataset): GraphState {
  return { schemaVersion: 2, datasetId: dataset.id, rootId: dataset.rootId, initialRootId: dataset.rootId,
    expanded: {}, views: {}, positions: {}, pages: {}, filters: {}, kindFilters: {} };
}
// Copy legacy shared-type settings into independent member occurrences.
function migrateTypeState(dataset: StructDataset, state: GraphState): GraphState {
  const catalog = new Map(dataset.structs.map((struct) => [struct.id, struct]));
  const original = { expanded: { ...state.expanded }, views: { ...state.views }, pages: { ...state.pages }, filters: { ...state.filters }, kindFilters: { ...state.kindFilters } };
  const visited = new Set<string>();
  const visit = (typeId: string, id: string, ancestors: Set<string>) => {
    const struct = catalog.get(typeId);
    if (!struct || ancestors.has(typeId) || !occurrencePath(id).length) return;
    for (const key of ['expanded', 'views', 'pages', 'filters', 'kindFilters'] as const) {
      const value = original[key][typeId];
      if (value !== undefined) (state[key] as Record<string, unknown>)[id] = Array.isArray(value) ? [...value] : value;
    }
    const next = new Set(ancestors).add(typeId);
    for (const field of struct.fields) {
      if (!original.expanded[typeId]?.includes(field.id) || !field.targetStructId) continue;
      if (fieldRelationKind(field) === 'embedded') visit(field.targetStructId, embeddedOccurrenceId(id, field.id), next);
      else if (!visited.has(field.targetStructId)) { visited.add(field.targetStructId); visit(field.targetStructId, field.targetStructId, new Set()); }
    }
  };
  visited.add(state.rootId); visit(state.rootId, state.rootId, new Set());
  return state;
}
export function createGraphState(dataset: StructDataset): GraphState {
  const state = emptyState(dataset);
  for (const relation of dataset.initialRelations) { state.expanded[relation.structId] ??= []; state.expanded[relation.structId]!.push(relation.fieldId); }
  return migrateTypeState(dataset, state);
}

/** Shared visible member tree for canvas, navigation and portable export. */
export function getVisibleGraph(dataset: StructDataset, state: GraphState): VisibleGraph {
  const catalog = new Map(dataset.structs.map((struct) => [struct.id, struct]));
  const graph: VisibleGraph = { structs: [], nodes: [], occurrences: new Map(), relations: [] };
  const visited = new Set<string>(), queue = [state.rootId];
  const project = (struct: StructInfo, id: string, nodeId: string, fieldPath: string[], names: string[], baseOffsetBits: number | undefined,
    inheritedView: NodeView, ancestors: Set<string>, template?: StructField): RecordProjection => {
    const view = state.views[id] ?? inheritedView, filter = state.filters[id] ?? '', kindFilters = state.kindFilters[id] ?? [];
    const content = nodeContent(struct, view, state.pages[id], filter, kindFilters), expanded = state.expanded[id] ?? [];
    const record: RecordProjection = { id, nodeId, struct, memberPath: names.join('.'), fieldPath, baseOffsetBits, template,
      view, content, expanded, filter, kindFilters, rows: [] };
    graph.occurrences.set(id, record);
    const segments = view === 'layout' && content.segments.length ? content.segments : undefined;
    if (view !== 'collapsed') record.rows = segments ? segments.map((segment) => ({ id: segment.id, field: segment.field, segment }))
      : content.fields.map((field) => ({ id: field.id, field }));
    for (const field of struct.fields) {
      if (!expanded.includes(field.id) || !field.targetStructId) continue;
      const target = catalog.get(field.targetStructId);
      if (!target) continue;
      const path = [...names, field.name];
      if (fieldRelationKind(field) === 'pointer') {
        graph.relations.push({ id: relationId(id, field.id), source: nodeId, sourceOccurrence: id,
          sourceHandle: content.visibleFieldIds.has(field.id) ? fieldHandleId(id, field.id) : summaryHandleId(id),
          target: target.id, memberPath: path.join('.'), field });
        queue.push(target.id);
      } else {
        const row = record.rows.find((item) => item.field?.id === field.id);
        if (!row || ancestors.has(target.id) || fieldPath.length >= MAX_INLINE_DEPTH) continue;
        const offset = baseOffsetBits !== undefined && field.offsetBits !== undefined && !field.flexibleArray && field.arrayLength !== 0 ? baseOffsetBits + field.offsetBits : undefined;
        row.child = project(target, embeddedOccurrenceId(id, field.id), nodeId, [...fieldPath, field.id], path, offset, view,
          new Set(ancestors).add(target.id), field.kind === 'array' ? field : undefined);
      }
    }
    return record;
  };
  while (queue.length) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const struct = catalog.get(id);
    if (!struct) continue;
    graph.structs.push(struct); graph.nodes.push(project(struct, id, id, [], [], 0, 'fields', new Set([id])));
  }
  return graph;
}
export function toggleRelation(dataset: StructDataset, state: GraphState, id: string, fieldId: string): GraphState {
  const catalog = new Map(dataset.structs.map((struct) => [struct.id, struct]));
  const field = resolveOccurrence(catalog, id)?.struct.fields.find((item) => item.id === fieldId);
  if (!field?.targetStructId || !catalog.has(field.targetStructId)) return state;
  if (fieldRelationKind(field) === 'embedded' && !resolveOccurrence(catalog, embeddedOccurrenceId(id, fieldId))) return state;
  const current = state.expanded[id] ?? [];
  return { ...state, expanded: { ...state.expanded, [id]: current.includes(fieldId) ? current.filter((item) => item !== fieldId) : [...current, fieldId] } };
}
export function expandOneLevel(dataset: StructDataset, state: GraphState, id: string, fieldIds?: readonly string[], kind: RelationKind = 'embedded'): GraphState {
  const catalog = new Map(dataset.structs.map((struct) => [struct.id, struct])), owner = resolveOccurrence(catalog, id);
  if (!owner) return state;
  const fields = owner.struct.fields.filter((field) => field.targetStructId && catalog.has(field.targetStructId) && fieldRelationKind(field) === kind
    && (!fieldIds || fieldIds.includes(field.id)) && (kind === 'pointer' || resolveOccurrence(catalog, embeddedOccurrenceId(id, field.id)))).map((field) => field.id);
  return { ...state, expanded: { ...state.expanded, [id]: [...new Set([...(state.expanded[id] ?? []), ...fields])] } };
}
export function collapseRelations(dataset: StructDataset, state: GraphState, id: string): GraphState {
  if (!resolveOccurrence(new Map(dataset.structs.map((struct) => [struct.id, struct])), id)) return state;
  // Preserve descendant state. Reachability is derived, never destructively pruned.
  return { ...state, expanded: { ...state.expanded, [id]: [] } };
}
export function restoreGraphState(dataset: StructDataset, value: unknown): GraphState {
  const initial = createGraphState(dataset);
  if (typeof value !== 'object' || value === null) return initial;
  const saved = value as Partial<GraphState>, catalog = new Map(dataset.structs.map((struct) => [struct.id, struct]));
  if (saved.schemaVersion !== undefined && saved.schemaVersion !== 2) return initial;
  if (saved.datasetId !== dataset.id || (saved.initialRootId ?? dataset.rootId) !== dataset.rootId || !catalog.has(saved.rootId ?? '')) return initial;
  const state = { ...emptyState(dataset), rootId: saved.rootId! }, viewport = saved.viewport;
  if (viewport && Number.isFinite(viewport.x) && Number.isFinite(viewport.y) && Number.isFinite(viewport.zoom) && viewport.zoom >= 0.15 && viewport.zoom <= 1.8) state.viewport = { ...viewport };
  const ids = new Set(dataset.structs.map((struct) => struct.id));
  for (const key of ['expanded', 'views', 'pages', 'filters', 'kindFilters'] as const) for (const id of Object.keys(saved[key] ?? {})) ids.add(id);
  for (const id of ids) {
    const owner = resolveOccurrence(catalog, id);
    if (!owner) continue;
    const fields = saved.expanded?.[id];
    if (Array.isArray(fields)) state.expanded[id] = [...new Set(fields.filter((fieldId): fieldId is string => typeof fieldId === 'string'
      && owner.struct.fields.some((field) => field.id === fieldId && field.targetStructId && catalog.has(field.targetStructId))))];
    const view = saved.views?.[id];
    if (view === 'fields' || view === 'layout' || view === 'collapsed') state.views[id] = view;
    const page = saved.pages?.[id];
    if (typeof page === 'number' && Number.isSafeInteger(page) && page >= 0) state.pages[id] = page;
    const filter = saved.filters?.[id];
    if (typeof filter === 'string') state.filters[id] = filter.slice(0, 200);
    const kinds = saved.kindFilters?.[id];
    if (Array.isArray(kinds)) state.kindFilters[id] = [...new Set(kinds.filter(isFieldKind))];
  }
  for (const struct of dataset.structs) {
    const position = saved.positions?.[struct.id];
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) state.positions[struct.id] = { ...position };
  }
  return saved.schemaVersion === 2 ? state : migrateTypeState(dataset, state);
}
export function estimateRecordHeight(record: RecordProjection): number {
  if (record.view === 'collapsed') return record.fieldPath.length ? 76 : 136;
  return (record.fieldPath.length ? 200 : 260) + record.rows.reduce((height, row) => height + (row.segment ? 42 : 56) + (row.child ? estimateRecordHeight(row.child) : 0), 0);
}
