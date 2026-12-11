import { Handle, Position } from '@xyflow/react';
import type { StructField } from '../../../shared/types';
import { fieldKindLabels, pointerStatusLabels, type PointerStatus } from '../graph/fieldKinds';

interface Props {
  field: StructField;
  expanded: boolean;
  expandable: boolean;
  embedded: boolean;
  handleId: string;
  controlsId?: string;
  pointerStatus?: PointerStatus;
  onOpenIndex?: () => void;
  onToggle: () => void;
  onSource: () => void;
}

export function PointerStatusText({ status, onOpenIndex }: { status?: PointerStatus; onOpenIndex?: () => void }) {
  if (!status) return null;
  if (status === 'index-needed' && onOpenIndex) return <button type="button" className="pointer-status pointer-index-action nodrag nopan"
    title="Open Workspace Index" onClick={onOpenIndex}>{pointerStatusLabels[status]}</button>;
  return <span className="pointer-status" role={status === 'resolving' ? 'status' : undefined}>{pointerStatusLabels[status]}</span>;
}

export function FieldRow({ field, expanded, expandable, embedded, handleId, controlsId, pointerStatus, onOpenIndex, onToggle, onSource }: Props) {
  return (
    <div className={`field-row kind-${field.kind}`}>
      {expandable && embedded ? <button className="embedded-toggle nodrag nopan" onClick={onToggle}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} embedded member ${field.name}`} aria-expanded={expanded} aria-controls={controlsId}
        title={expanded ? 'Collapse embedded members' : 'Expand members inside this structure'}>{expanded ? '▾' : '▸'}</button>
        : <span className="field-symbol" aria-hidden="true">{field.kind === 'function-pointer' ? 'ƒ' : field.kind === 'pointer' ? '*' : '·'}</span>}
      <div className="field-content">
        <div className="field-heading">
          {field.source ? <button className="field-source-name nodrag nopan" onClick={onSource} aria-label={`Go to definition of field ${field.name}`} title={`${field.source.file}:${field.source.line}`}><code>{field.name}</code></button> : <code>{field.name}</code>}
          <span className="kind-label">{fieldKindLabels[field.kind]}{field.pointerDepth && field.pointerDepth > 1 ? ` ×${field.pointerDepth}` : field.arrayLength !== undefined ? `[${field.arrayLength}]` : field.flexibleArray ? ' (flexible)' : ''}</span>
        </div>
        <code className="field-type" title={field.canonicalType ? `${field.type}\n${field.canonicalType}` : field.type}>{field.type}</code>
        <PointerStatusText status={pointerStatus} onOpenIndex={onOpenIndex} />
      </div>
      {expandable && !embedded && <>
        <button className={`field-expand nodrag nopan ${expanded ? 'is-expanded' : ''}`} onClick={onToggle} disabled={pointerStatus === 'resolving'}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} pointer target for ${field.name}`} aria-pressed={expanded}
          title={expanded ? 'Hide this pointer relation' : pointerStatus ? pointerStatusLabels[pointerStatus] : 'Show the referenced type (reuse existing type nodes)'}>
          {pointerStatus === 'resolving' ? '…' : expanded ? '−' : '→'}
        </button>
        <Handle type="source" position={Position.Right} id={handleId} isConnectable={false} />
      </>}
    </div>
  );
}
