import { Handle, Position } from '@xyflow/react';
import type { StructField } from '../../../shared/types';
import { fieldKindLabels } from '../graph/fieldKinds';

interface Props {
  field: StructField;
  expanded: boolean;
  onToggle: () => void;
  onSource: () => void;
}

export function FieldRow({ field, expanded, onToggle, onSource }: Props) {
  return (
    <div className={`field-row kind-${field.kind}`}>
      <span className="field-symbol" aria-hidden="true">{field.kind === 'function-pointer' ? 'ƒ' : field.kind === 'pointer' ? '*' : field.kind === 'embedded' ? '◇' : '·'}</span>
      <div className="field-content">
        <div className="field-heading">
          {field.source ? <button className="field-source-name nodrag nopan" onClick={onSource} aria-label={`Go to definition of field ${field.name}`} title={`${field.source.file}:${field.source.line}`}><code>{field.name}</code></button> : <code>{field.name}</code>}
          <span className="kind-label">{fieldKindLabels[field.kind]}{field.pointerDepth && field.pointerDepth > 1 ? ` ×${field.pointerDepth}` : field.arrayLength !== undefined ? `[${field.arrayLength}]` : field.flexibleArray ? ' (flexible)' : ''}</span>
        </div>
        <code className="field-type" title={field.canonicalType ? `${field.type}\n${field.canonicalType}` : field.type}>{field.type}</code>
      </div>
      {field.targetStructId && <>
        <button className={`field-expand nodrag nopan ${expanded ? 'is-expanded' : ''}`} onClick={onToggle}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} related type for ${field.name}`} aria-pressed={expanded}
          title={expanded ? 'Collapse this relation' : 'Expand related type (reuse existing nodes)'}>{expanded ? '−' : '+'}</button>
        <Handle type="source" position={Position.Right} id={field.id} isConnectable={false} />
      </>}
    </div>
  );
}
