import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import { formatBits } from '../../../shared/layout';
import { fieldHandleId, fieldRelationKind, occurrenceDomId, summaryHandleId, type RecordProjection } from '../graph/model';
import { RecordContent, type RecordActions } from '../components/RecordContent';
import { tuBasename, variantLabel, VariantComparePanel } from '../components/VariantComparePanel';

export type StructFlowNode = Node<{
  record: RecordProjection;
  root: boolean;
  availableTypes: Set<string>;
  focusedId?: string;
  actions: RecordActions;
  resolving: boolean;
}, 'struct'>;

export const StructNode = memo(function StructNode({ id, data, selected }: NodeProps<StructFlowNode>) {
  const updateInternals = useUpdateNodeInternals();
  const element = useRef<HTMLElement>(null);
  const knownHandles = useRef(new Set<string>());
  const { record, actions } = data;
  const { struct, view } = record;
  const [compareOpen, setCompareOpen] = useState(false);
  const comparePanelId = useId();
  const variants = struct.layoutVariants ?? [];
  const hasConflict = struct.hasConflict && variants.length > 1;
  const origin = struct.resolvedOrigin;
  const selectVariant = (layoutDigest: string) => actions.selectVariant(struct.id, struct.name, layoutDigest);
  const activeHandles = new Set<string>();
  const signatures: unknown[] = [];
  const collect = (item: RecordProjection) => {
    activeHandles.add(summaryHandleId(item.id));
    for (const field of item.struct.fields) if (fieldRelationKind(field) === 'pointer' && field.targetStructId && data.availableTypes.has(field.targetStructId)) activeHandles.add(fieldHandleId(item.id, field.id));
    signatures.push([item.id, item.view, item.content.page, item.filter, item.kindFilters, item.rows.map((row) => row.id)]);
    for (const row of item.rows) if (row.child) collect(row.child);
  };
  collect(record);
  for (const handle of activeHandles) knownHandles.current.add(handle);
  const signature = JSON.stringify(signatures);
  useLayoutEffect(() => { updateInternals(id); }, [id, signature, updateInternals]);
  useLayoutEffect(() => {
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => updateInternals(id));
    });
    if (element.current) observer.observe(element.current);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [id, updateInternals]);
  return <article ref={element} id={occurrenceDomId(record.id)} className={`struct-node ${selected ? 'selected' : ''} ${data.root ? 'is-root' : ''}`}
    aria-label={`${struct.recordKind ?? 'struct'} ${struct.name}`} data-occurrence-id={record.id}>
    <Handle type="target" position={Position.Left} id="in" className="node-target" isConnectable={false} />
    <Handle type="source" position={Position.Right} id={summaryHandleId(record.id)} className="node-summary" isConnectable={false} />
    {/* Keep former inline handles registered during React Flow's bounds refresh. */}
    {[...knownHandles.current].filter((handle) => !activeHandles.has(handle)).map((handle) =>
      <Handle key={handle} type="source" position={Position.Right} id={handle} className="hidden-field-handle" isConnectable={false} />)}
    <header className="node-header">
      <div className="node-heading"><span className="struct-icon" aria-hidden="true">{'{ }'}</span><div>
        <span className="node-eyebrow">{data.root ? 'ROOT TYPE' : 'POINTER TARGET TYPE'}</span>
        <h2><span>{struct.recordKind ?? 'struct'} </span>{struct.name}</h2>
        {hasConflict && <button className="layout-variant-badge nodrag nopan" aria-expanded={compareOpen}
          aria-controls={compareOpen ? comparePanelId : undefined} onClick={() => setCompareOpen(!compareOpen)}>
          ⚠ {variants.length} Layout Variants
        </button>}
      </div></div>
      <div className="node-header-actions">
        {struct.source && <button className="source-button nodrag nopan" aria-label={`Go to definition of ${struct.name}`} title={`${struct.source.file}:${struct.source.line}`} onClick={() => actions.source(struct.id)}>↗</button>}
        <button className="collapse-button nodrag nopan" aria-label={`${view === 'collapsed' ? 'Expand' : 'Collapse'} fields in ${struct.name}`}
          title="Collapse or expand fields" onClick={() => actions.view(record.id, view === 'collapsed' ? 'fields' : 'collapsed')}>{view === 'collapsed' ? '⌄' : '⌃'}</button>
      </div>
    </header>
    <div className="node-meta"><span>{formatBits(struct.sizeBits)}</span><span>align {formatBits(struct.alignBits)}</span>
      <span className="source-badge">{struct.layoutSource === 'mock' ? 'Demo' : struct.layoutSource}</span></div>
    {origin?.kind === 'workspace-index' && <div className="origin-bar workspace-origin nodrag nopan">
      <button className="resolved-badge" title={`${origin.headerFile}\nTranslation unit: ${origin.sourceTu}`}
        onClick={() => actions.sourceLocation(origin.headerFile, struct.source?.line ?? 1, struct.source?.column)}>
        Resolved from {tuBasename(origin.sourceTu)}
      </button>
      {origin.candidateCount > 1 && <select className="origin-variant-select" aria-label={`Layout variant for ${struct.name}`} value={struct.layoutDigest}
        disabled={data.resolving || variants.length < 2} onChange={(event) => selectVariant(event.target.value)}>
        {variants.map((variant, index) => <option key={variant.layoutDigest} value={variant.layoutDigest}>{variantLabel(variant, index)}</option>)}
      </select>}
    </div>}
    {data.resolving && !struct.incomplete && <div className="variant-progress" role="status">Loading layout variant…</div>}
    {hasConflict && compareOpen && <VariantComparePanel id={comparePanelId} struct={struct} busy={data.resolving} onSelect={selectVariant} />}
    <RecordContent record={record} actions={actions} availableTypes={data.availableTypes} focusedId={data.focusedId} />
  </article>;
});
