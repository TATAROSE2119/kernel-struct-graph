import { Fragment, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import type { FieldKind } from '../../../shared/types';
import { computeMemoryLayout, formatBits } from '../../../shared/layout';
import { embeddedOccurrenceId, fieldHandleId, fieldRelationKind, occurrenceDomId, summaryHandleId,
  type NodeView, type RecordProjection, type RelationKind } from '../graph/model';
import { fieldKindLabels, fieldKinds, type PointerStatus } from '../graph/fieldKinds';
import { PAGE_SIZE } from '../graph/nodeContent';
import { FieldRow } from './FieldRow';
import { MemoryLayout } from './MemoryLayout';

export interface RecordActions {
  view: (id: string, view: NodeView) => void;
  toggle: (id: string, fieldId: string) => void;
  expand: (id: string, fieldIds: string[], kind: RelationKind) => void;
  collapse: (id: string) => void;
  source: (typeId: string, fieldId?: string) => void;
  sourceLocation: (file: string, line: number, column?: number) => void;
  selectVariant: (structId: string, structName: string, layoutDigest: string) => void;
  pointerStatus: (targetId: string) => PointerStatus | undefined;
  openIndex?: () => void;
  page: (id: string, page: number) => void;
  filter: (id: string, filter: string) => void;
  kinds: (id: string, kinds: FieldKind[]) => void;
}
interface Props { record: RecordProjection; actions: RecordActions; availableTypes: Set<string>; focusedId?: string }

function RecordFilters({ record, actions }: Pick<Props, 'record' | 'actions'>) {
  const { struct, view, filter, kindFilters } = record;
  const scopeName = record.memberPath || struct.name;
  const counts = new Map<FieldKind, number>();
  for (const field of struct.fields) counts.set(field.kind, (counts.get(field.kind) ?? 0) + 1);
  const embedded = record.fieldPath.length > 0;
  const [openOverride, setOpenOverride] = useState<boolean>();
  // Inline filters stay closed until opened or applied, so expanding members has a small footprint.
  const open = openOverride ?? (!!filter || !!kindFilters.length || (!embedded && (struct.fields.length > 6 || counts.size >= 3)));
  const toggleKind = (kind: FieldKind) => actions.kinds(record.id,
    kindFilters.includes(kind) ? kindFilters.filter((value) => value !== kind) : [...kindFilters, kind]);
  const emptyValues = !counts.has('scalar') && struct.fields.length > 0;
  return <details className={`record-filters nodrag nopan${embedded ? ' embedded-filters' : ''}`} open={open}>
    <summary onClick={(event) => { event.preventDefault(); setOpenOverride(!open); }}>Filter members</summary>
    <div className="node-kind-filter nodrag nopan" role="group" aria-label={`${scopeName} field type filters`}>
      <button aria-pressed={!kindFilters.length} onClick={() => actions.kinds(record.id, [])}>All</button>
      {fieldKinds.filter((kind) => (kind !== 'scalar' || !emptyValues) && (counts.has(kind) || kindFilters.includes(kind))).map((kind) =>
        <button key={kind} aria-pressed={kindFilters.includes(kind)} onClick={() => toggleKind(kind)}>
          {fieldKindLabels[kind]} <span aria-hidden="true">{counts.get(kind) ?? 0}</span>
        </button>)}
      {emptyValues && <button className="empty-values-filter" title="Show scalar fields (none in this type)"
        aria-pressed={kindFilters.includes('scalar')} onClick={() => toggleKind('scalar')}>{fieldKindLabels.scalar}</button>}
    </div>
    {view === 'fields' && (struct.fields.length > PAGE_SIZE || filter) && <div className="node-search nodrag nopan">
      <input aria-label={`Filter fields in ${scopeName}`} placeholder="Filter by field name or type…" value={filter} maxLength={200}
        onChange={(event) => actions.filter(record.id, event.target.value)} />
      {filter && <button aria-label={`Clear field filter for ${scopeName}`} onClick={() => actions.filter(record.id, '')}>×</button>}
    </div>}
  </details>;
}

export function EmbeddedRecord(props: Props) {
  const { record, actions, focusedId } = props;
  const { struct } = record;
  return <section id={occurrenceDomId(record.id)} className={`embedded-record${focusedId === record.id ? ' is-focused' : ''}`}
    aria-label={`Embedded member ${record.memberPath}: ${struct.recordKind ?? 'struct'} ${struct.name}`} data-occurrence-id={record.id}>
    <div className="embedded-header">
      <strong><span>{struct.recordKind ?? 'struct'} </span>{struct.name}</strong>
      <div className="node-header-actions">
        {struct.source && <button className="source-button nodrag nopan" aria-label={`Go to definition of ${struct.name}`} onClick={() => actions.source(struct.id)}>↗</button>}
        <button className="collapse-button nodrag nopan" aria-label={`${record.view === 'collapsed' ? 'Expand' : 'Collapse'} fields in ${record.memberPath}`}
          onClick={() => actions.view(record.id, record.view === 'collapsed' ? 'fields' : 'collapsed')}>{record.view === 'collapsed' ? '⌄' : '⌃'}</button>
      </div>
      <Handle type="source" position={Position.Right} id={summaryHandleId(record.id)} className="inline-summary" isConnectable={false} />
    </div>
    <div className="embedded-meta"><code>{record.memberPath}</code><span>{formatBits(struct.sizeBits)} · align {formatBits(struct.alignBits)}</span>
      <span>{record.template ? `Record element template · ${record.template.flexibleArray ? 'flexible count unknown' : record.template.arrayLength !== undefined ? `${record.template.arrayLength} elements` : 'array'}`
        : `Offset in outer type: ${formatBits(record.baseOffsetBits)}`}</span></div>
    <RecordContent {...props} />
  </section>;
}

export function RecordContent({ record, actions, availableTypes, focusedId }: Props) {
  const { struct, view, content, expanded, kindFilters } = record;
  const layout = computeMemoryLayout(struct), hasLayout = view === 'layout' && layout.complete;
  const expandable = new Set(struct.fields.filter((field) => field.targetStructId && availableTypes.has(field.targetStructId)).map((field) => field.id));
  const canExpand = (id: string) => expandable.has(id);
  const related = content.matchingFields.filter((field) => canExpand(field.id));
  const embedded = related.filter((field) => fieldRelationKind(field) === 'embedded');
  const pointers = related.filter((field) => fieldRelationKind(field) === 'pointer');
  const pointerStatus = (field: typeof struct.fields[number]) =>
    fieldRelationKind(field) === 'pointer' && field.targetStructId ? actions.pointerStatus(field.targetStructId) : undefined;
  const hiddenPointers = struct.fields.filter((field) => canExpand(field.id) && fieldRelationKind(field) === 'pointer' && !content.visibleFieldIds.has(field.id));
  const hiddenRelations = hiddenPointers.filter((field) => expanded.includes(field.id)).length;
  const renderEmbedded = (child: RecordProjection) => <EmbeddedRecord record={child} actions={actions} availableTypes={availableTypes} focusedId={focusedId} />;
  const scopeName = record.memberPath || struct.name;
  return <div className="record-content">
    {hiddenPointers.map((field) => <Handle key={field.id} type="source" position={Position.Right} id={fieldHandleId(record.id, field.id)} className="hidden-field-handle" isConnectable={false} />)}
    {view === 'collapsed' ? <div className="collapsed-summary">Fields: {struct.fields.length} · Expanded: {expanded.length}</div> : <>
      <div className="node-tabs nodrag nopan" role="tablist" aria-label={`${scopeName} views`}>
        <button role="tab" aria-selected={view === 'fields'} onClick={() => actions.view(record.id, 'fields')}>Fields <span>{struct.fields.length}</span></button>
        <button role="tab" aria-selected={view === 'layout'} onClick={() => actions.view(record.id, 'layout')}>Memory Layout</button>
      </div>
      <RecordFilters record={record} actions={actions} />
      {hasLayout ? <MemoryLayout record={record} canExpand={canExpand} pointerStatus={pointerStatus} onOpenIndex={actions.openIndex}
        onToggle={(fieldId) => actions.toggle(record.id, fieldId)}
        onSource={(fieldId) => actions.source(struct.id, fieldId)} renderEmbedded={renderEmbedded} /> : <>
        {view === 'layout' && <div className="layout-unknown">Layout unknown. Field relationships remain available.</div>}
        {struct.incomplete && <div className="layout-unknown">Only a forward declaration is available. Size and layout are unknown.</div>}
        <div className="field-list">{record.rows.map((row) => row.field && <Fragment key={row.id}>
          <FieldRow field={row.field} expanded={expanded.includes(row.field.id)} expandable={canExpand(row.field.id)}
            embedded={fieldRelationKind(row.field) === 'embedded'} handleId={fieldHandleId(record.id, row.field.id)}
            pointerStatus={pointerStatus(row.field)} onOpenIndex={actions.openIndex}
            controlsId={occurrenceDomId(embeddedOccurrenceId(record.id, row.field.id))}
            onToggle={() => actions.toggle(record.id, row.field!.id)} onSource={() => actions.source(struct.id, row.field!.id)} />
          {row.child && renderEmbedded(row.child)}
        </Fragment>)}</div>
      </>}
      {!content.totalRows && <div className="layout-unknown">No matching fields.</div>}
      {hasLayout && !!kindFilters.length && <p className="layout-note">Rows are filtered. Storage range and padding describe the complete type.</p>}
      {content.totalPages > 1 && <nav className="node-pager nodrag nopan" aria-label={`${scopeName} field pages`}>
        <button aria-label={`${scopeName} previous page`} disabled={content.page === 0} onClick={() => actions.page(record.id, content.page - 1)}>‹</button>
        <span>{content.page + 1} / {content.totalPages} · {content.totalRows} items</span>
        <button aria-label={`${scopeName} next page`} disabled={content.page === content.totalPages - 1} onClick={() => actions.page(record.id, content.page + 1)}>›</button>
      </nav>}
      {!!hiddenRelations && <div className="hidden-relations">Pointer links from {hiddenRelations} hidden {hiddenRelations === 1 ? 'field' : 'fields'} connect to this type's summary.</div>}
      <footer className="node-footer nodrag nopan">
        <button onClick={() => actions.expand(record.id, embedded.map((field) => field.id), 'embedded')}
          disabled={!embedded.length || embedded.every((field) => expanded.includes(field.id))}>Expand embedded</button>
        <button onClick={() => actions.expand(record.id, pointers.map((field) => field.id), 'pointer')}
          disabled={!pointers.length || pointers.every((field) => expanded.includes(field.id))}>Expand pointers</button>
        <button onClick={() => actions.collapse(record.id)} disabled={!expanded.length}>Collapse branches</button>
      </footer>
      {view === 'layout' && <div className="padding-total">Padding within this type <code>{formatBits(layout.paddingBits)}</code></div>}
    </>}
  </div>;
}
