import { memo, useLayoutEffect } from 'react';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import type { FieldKind, StructInfo } from '../../../shared/types';
import { computeMemoryLayout, formatBits } from '../../../shared/layout';
import type { NodeView } from '../graph/model';
import { FieldRow } from '../components/FieldRow';
import { MemoryLayout } from '../components/MemoryLayout';
import { nodeContent, PAGE_SIZE } from '../graph/nodeContent';
import { fieldKindLabels, fieldKinds } from '../graph/fieldKinds';

export type StructFlowNode = Node<{
  struct: StructInfo;
  view: NodeView;
  expanded: string[];
  root: boolean;
  page: number;
  filter: string;
  kindFilters: FieldKind[];
  onView: (view: NodeView) => void;
  onToggle: (fieldId: string) => void;
  onExpandAll: () => void;
  onCollapseRelations: () => void;
  onSource: (fieldId?: string) => void;
  onPage: (page: number) => void;
  onFilter: (filter: string) => void;
  onKindFilters: (kinds: FieldKind[]) => void;
}, 'struct'>;

export const StructNode = memo(function StructNode({ id, data, selected }: NodeProps<StructFlowNode>) {
  const updateInternals = useUpdateNodeInternals();
  const { struct, view, expanded } = data;
  const layout = computeMemoryLayout(struct);
  const collapsed = view === 'collapsed';
  const hasLayout = view === 'layout' && layout.complete;
  const content = nodeContent(struct, view, data.page, data.filter, data.kindFilters);
  const relatedFields = content.matchingFields.filter((field) => field.targetStructId);
  const kindFilterKey = data.kindFilters.join(',');
  const filtering = data.kindFilters.length > 0 || (view === 'fields' && !!data.filter.trim());
  const hiddenRelations = expanded.filter((fieldId) => !content.visibleFieldIds.has(fieldId)).length;

  useLayoutEffect(() => {
    updateInternals(id);
  }, [id, view, struct, data.page, data.filter, kindFilterKey, updateInternals]);

  return (
    <article className={`struct-node ${selected ? 'selected' : ''} ${data.root ? 'is-root' : ''}`} aria-label={`${struct.recordKind ?? 'struct'} ${struct.name}`}>
      <Handle type="target" position={Position.Left} id="in" className="node-target" isConnectable={false} />
      {/* Keep all relationship IDs registered while React Flow refreshes bounds
          on the next animation frame after restoring filtered field rows. */}
      {struct.fields.filter((field) => field.targetStructId && !content.visibleFieldIds.has(field.id)).map((field) =>
        <Handle key={field.id} type="source" position={Position.Right} id={field.id} className="hidden-field-handle" isConnectable={false} />)}
      {!collapsed && <Handle type="source" position={Position.Right} id="summary" className={`node-summary ${hiddenRelations ? 'has-relations' : ''}`} isConnectable={false} />}
      <header className="node-header">
        <div className="node-heading"><span className="struct-icon" aria-hidden="true">{'{ }'}</span><div>
          <span className="node-eyebrow">{data.root ? 'ROOT TYPE' : 'RELATED TYPE'}</span>
          <h2><span>{struct.recordKind ?? 'struct'} </span>{struct.name}</h2>
        </div></div>
        <div className="node-header-actions">
        {struct.source && <button className="source-button nodrag nopan" aria-label={`Go to definition of ${struct.name}`} title={`${struct.source.file}:${struct.source.line}`} onClick={() => data.onSource()}>↗</button>}
        <button className="collapse-button nodrag nopan" onClick={() => data.onView(collapsed ? 'fields' : 'collapsed')}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} fields in ${struct.name}`} title="Collapse or expand fields">{collapsed ? '⌄' : '⌃'}</button>
        </div>
      </header>
      <div className="node-meta"><span>{formatBits(struct.sizeBits)}</span><span>align {formatBits(struct.alignBits)}</span><span className="source-badge">{struct.layoutSource === 'mock' ? 'Demo' : struct.layoutSource === 'clang' ? 'Clang' : struct.layoutSource}</span></div>
      {collapsed ? <div className="collapsed-summary">Fields: {struct.fields.length} · Expanded: {expanded.length}<Handle type="source" position={Position.Right} id="summary" isConnectable={false} /></div> : <>
        <div className="node-tabs nodrag nopan" role="tablist" aria-label={`${struct.name} views`}>
          <button role="tab" aria-selected={view === 'fields'} onClick={() => data.onView('fields')}>Fields <span>{struct.fields.length}</span></button>
          <button role="tab" aria-selected={view === 'layout'} onClick={() => data.onView('layout')}>Memory Layout</button>
        </div>
        <div className="node-kind-filter nodrag nopan" role="group" aria-label={`${struct.name} field type filters`}>
          <div className="kind-filter-heading"><span>Show only</span><span>Select multiple</span></div>
          <div className="kind-filter-options">
            <button aria-pressed={!data.kindFilters.length} onClick={() => data.onKindFilters([])}>All</button>
            {fieldKinds.map((kind) => <button key={kind} aria-pressed={data.kindFilters.includes(kind)}
              title={kind === 'embedded' ? 'Structure members embedded by value' : `Show ${fieldKindLabels[kind].toLowerCase()}`}
              onClick={() => data.onKindFilters(data.kindFilters.includes(kind) ? data.kindFilters.filter((value) => value !== kind) : [...data.kindFilters, kind])}>
              {fieldKindLabels[kind]} <span aria-hidden="true">{struct.fields.filter((field) => field.kind === kind).length}</span>
            </button>)}
          </div>
          {filtering && <div className="filter-count">Fields: {content.matchingFields.length} / {struct.fields.length}</div>}
        </div>
        {view === 'fields' && (struct.fields.length > PAGE_SIZE || data.filter) && <div className="node-search nodrag nopan">
          <input aria-label={`Filter fields in ${struct.name}`} placeholder="Filter by field name or type…" value={data.filter} maxLength={200} onChange={(event) => data.onFilter(event.target.value)} />
          {data.filter && <button aria-label={`Clear field filter for ${struct.name}`} onClick={() => data.onFilter('')}>×</button>}
        </div>}
        {hasLayout ? <MemoryLayout struct={struct} expanded={expanded} onToggle={data.onToggle} segments={content.segments} /> : <>
          {view === 'layout' && <div className="layout-unknown">Layout unknown. Field relationships remain available for exploration.</div>}
          {struct.incomplete && <div className="layout-unknown">Only a forward declaration is available. Size and layout are unknown without a complete definition.</div>}
          <div className="field-list">{content.fields.map((field) => <FieldRow key={field.id} field={field} expanded={expanded.includes(field.id)} onToggle={() => data.onToggle(field.id)} onSource={() => data.onSource(field.id)} />)}</div>
        </>}
        {!content.totalRows && filtering && <div className="layout-unknown">No matching fields. Select another kind or click "All".</div>}
        {hasLayout && !!data.kindFilters.length && <p className="layout-note">The table is filtered by field kind. The memory strip and total padding show the complete layout.</p>}
        {content.totalPages > 1 && <nav className="node-pager nodrag nopan" aria-label={`${struct.name} field pages`}>
          <button aria-label={`${struct.name} previous page`} disabled={content.page === 0} onClick={() => data.onPage(content.page - 1)}>‹</button>
          <span>{content.page + 1} / {content.totalPages} · {content.totalRows} items</span>
          <button aria-label={`${struct.name} next page`} disabled={content.page === content.totalPages - 1} onClick={() => data.onPage(content.page + 1)}>›</button>
        </nav>}
        {!!hiddenRelations && <div className="hidden-relations">{hiddenRelations} {hiddenRelations === 1 ? 'relation' : 'relations'} from other pages or filtered fields connect to the header.</div>}
        <footer className="node-footer nodrag nopan">
          <button onClick={data.onExpandAll} disabled={!relatedFields.length || relatedFields.every((field) => expanded.includes(field.id))}>Expand one level <span>↗</span></button>
          <button onClick={data.onCollapseRelations} disabled={!expanded.length}>Collapse relations</button>
        </footer>
        {view === 'layout' && <div className="padding-total">Padding <code>{formatBits(layout.paddingBits)}</code><span>Offsets: B / bit</span></div>}
      </>}
    </article>
  );
});
