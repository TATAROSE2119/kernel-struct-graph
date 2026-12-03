import { memo, useLayoutEffect, useRef } from 'react';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import { formatBits } from '../../../shared/layout';
import { fieldHandleId, fieldRelationKind, occurrenceDomId, summaryHandleId, type RecordProjection } from '../graph/model';
import { RecordContent, type RecordActions } from '../components/RecordContent';

export type StructFlowNode = Node<{
  record: RecordProjection;
  root: boolean;
  availableTypes: Set<string>;
  focusedId?: string;
  actions: RecordActions;
}, 'struct'>;

export const StructNode = memo(function StructNode({ id, data, selected }: NodeProps<StructFlowNode>) {
  const updateInternals = useUpdateNodeInternals();
  const element = useRef<HTMLElement>(null);
  const knownHandles = useRef(new Set<string>());
  const { record, actions } = data;
  const { struct, view } = record;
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
      </div></div>
      <div className="node-header-actions">
        {struct.source && <button className="source-button nodrag nopan" aria-label={`Go to definition of ${struct.name}`} title={`${struct.source.file}:${struct.source.line}`} onClick={() => actions.source(struct.id)}>↗</button>}
        <button className="collapse-button nodrag nopan" aria-label={`${view === 'collapsed' ? 'Expand' : 'Collapse'} fields in ${struct.name}`}
          title="Collapse or expand fields" onClick={() => actions.view(record.id, view === 'collapsed' ? 'fields' : 'collapsed')}>{view === 'collapsed' ? '⌄' : '⌃'}</button>
      </div>
    </header>
    <div className="node-meta"><span>{formatBits(struct.sizeBits)}</span><span>align {formatBits(struct.alignBits)}</span>
      <span className="source-badge">{struct.layoutSource === 'mock' ? 'Demo' : struct.layoutSource}</span></div>
    <RecordContent record={record} actions={actions} availableTypes={data.availableTypes} focusedId={data.focusedId} />
  </article>;
});
