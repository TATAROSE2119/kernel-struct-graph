import { Fragment, type ReactNode } from 'react';
import { Handle, Position } from '@xyflow/react';
import { computeMemoryLayout, formatBits } from '../../../shared/layout';
import type { StructField } from '../../../shared/types';
import { embeddedOccurrenceId, fieldHandleId, fieldRelationKind, occurrenceDomId, type RecordProjection } from '../graph/model';
import { pointerStatusLabels, type PointerStatus } from '../graph/fieldKinds';
import { PointerStatusText } from './FieldRow';

interface Props {
  record: RecordProjection;
  canExpand: (fieldId: string) => boolean;
  pointerStatus: (field: StructField) => PointerStatus | undefined;
  onOpenIndex?: () => void;
  onToggle: (fieldId: string) => void;
  onSource: (fieldId: string) => void;
  renderEmbedded: (record: RecordProjection) => ReactNode;
}

export function MemoryLayout({ record, canExpand, pointerStatus, onOpenIndex, onToggle, onSource, renderEmbedded }: Props) {
  const { struct, expanded } = record;
  const layout = computeMemoryLayout(struct);
  if (!layout.complete) return <div className="layout-unknown">Layout unknown: complete size or offset information is missing.</div>;
  const nested = record.fieldPath.length > 0;
  return <div className={`memory-layout${nested ? ' has-root-offsets' : ''}`}>
    {struct.recordKind !== 'union' && struct.sizeBits! > 0 && <figure className="memory-strip-figure">
      <figcaption><span>Storage range</span><code>0 → {formatBits(struct.sizeBits)}</code></figcaption>
      <div className="memory-strip" aria-label="Memory layout scaled by field size">
        {layout.segments.map((segment) => <span key={segment.id} className={segment.kind === 'padding' ? 'strip-padding' : `strip-${segment.field!.kind}`}
          title={`${segment.field?.name ?? 'Padding'} · local offset ${formatBits(segment.offsetBits)} · size ${formatBits(segment.sizeBits)}`}
          style={{ left: `${100 * segment.offsetBits / struct.sizeBits!}%`, width: `${100 * segment.sizeBits / struct.sizeBits!}%` }} />)}
      </div>
    </figure>}
    <div className="layout-columns"><span>{nested ? 'LOCAL' : 'OFFSET'}</span>{nested && <span>ROOT</span>}<span>MEMBER</span><span>SIZE</span></div>
    {record.rows.map((row) => {
      const segment = row.segment!;
      const field = row.field;
      const status = field && pointerStatus(field);
      const embedded = field && fieldRelationKind(field) === 'embedded';
      const opened = !!field && expanded.includes(field.id);
      const rootOffset = record.baseOffsetBits === undefined ? undefined : record.baseOffsetBits + segment.offsetBits;
      return <Fragment key={row.id}>
        <div className={`layout-row ${field ? `kind-${field.kind}` : 'is-padding'}`}>
          <code className="offset">{formatBits(segment.offsetBits)}</code>
          {nested && <code className="root-offset" title="Offset within the outer type; array details are element-type templates">{formatBits(rootOffset)}</code>}
          <span className="layout-member" title={field?.type}>{field?.source
            ? <button className="field-source-name nodrag nopan" onClick={() => onSource(field.id)} aria-label={`Go to definition of field ${field.name}`}>{field.name}</button>
            : field?.name ?? 'Padding'}
            <PointerStatusText status={status} onOpenIndex={onOpenIndex} />
          </span>
          <code className="layout-size">{formatBits(segment.sizeBits)}</code>
          {field && canExpand(field.id) && <>
            <button className={`layout-expand nodrag nopan${embedded ? ' is-embedded' : ''}`} onClick={() => onToggle(field.id)}
              disabled={status === 'resolving'} title={status ? pointerStatusLabels[status] : undefined}
              aria-label={`${opened ? 'Collapse' : 'Expand'} ${embedded ? 'embedded member' : 'pointer target for'} ${field.name}`}
              aria-expanded={embedded ? opened : undefined} aria-pressed={embedded ? undefined : opened}
              aria-controls={embedded ? occurrenceDomId(embeddedOccurrenceId(record.id, field.id)) : undefined}>
              {embedded ? opened ? '▾' : '▸' : status === 'resolving' ? '…' : opened ? '−' : '→'}
            </button>
            {!embedded && <Handle type="source" position={Position.Right} id={fieldHandleId(record.id, field.id)} isConnectable={false} />}
          </>}
        </div>
        {row.child && renderEmbedded(row.child)}
      </Fragment>;
    })}
    <div className="layout-end"><span>End of record</span><code>{formatBits(struct.sizeBits)}</code></div>
    {struct.recordKind === 'union' && <p className="layout-note">Union members share storage and may have overlapping offsets.</p>}
  </div>;
}
