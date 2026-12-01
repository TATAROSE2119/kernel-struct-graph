import { computeMemoryLayout, type LayoutSegment } from '../../../shared/layout';
import type { FieldKind, StructField, StructInfo } from '../../../shared/types';
import type { NodeView } from './model';

export const PAGE_SIZE = 10;

export interface NodeContent {
  fields: StructField[];
  matchingFields: StructField[];
  segments: LayoutSegment[];
  page: number;
  totalPages: number;
  totalRows: number;
  visibleFieldIds: Set<string>;
}

export function nodeContent(struct: StructInfo, view: NodeView, requestedPage = 0, filter = '', kinds: readonly FieldKind[] = []): NodeContent {
  const layout = view === 'layout' ? computeMemoryLayout(struct) : undefined;
  const term = view === 'fields' ? filter.trim().toLowerCase() : '';
  const fields = struct.fields.filter((field) => (!kinds.length || kinds.includes(field.kind))
    && (!term || `${field.name} ${field.type} ${field.canonicalType ?? ''}`.toLowerCase().includes(term)));
  const layoutRows = layout?.complete ? layout.segments.filter((segment) => !kinds.length || (segment.field && kinds.includes(segment.field.kind))) : [];
  const rows = layout?.complete ? layoutRows : fields;
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.max(0, Math.min(totalPages - 1, Number.isSafeInteger(requestedPage) ? requestedPage : 0));
  const segments = layoutRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const visible = layout?.complete ? segments.flatMap((segment) => segment.field ? [segment.field] : []) : fields.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  return { fields: visible, matchingFields: fields, segments, page, totalPages, totalRows: rows.length,
    visibleFieldIds: new Set(view === 'collapsed' ? [] : visible.map((field) => field.id)) };
}
