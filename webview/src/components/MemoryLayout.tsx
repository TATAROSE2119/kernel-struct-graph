import { Handle, Position } from '@xyflow/react';
import { computeMemoryLayout, formatBits, type LayoutSegment } from '../../../shared/layout';
import type { StructInfo } from '../../../shared/types';

interface Props {
  struct: StructInfo;
  expanded: string[];
  onToggle: (fieldId: string) => void;
  segments?: LayoutSegment[];
}

export function MemoryLayout({ struct, expanded, onToggle, segments }: Props) {
  const layout = computeMemoryLayout(struct);
  if (!layout.complete) return <div className="layout-unknown">Layout unknown: complete size or offset information is missing.<br />Use the Fields view to expand related types.</div>;
  return (
    <div className="memory-layout">
      {struct.recordKind !== 'union' && struct.sizeBits! > 0 && <figure className="memory-strip-figure">
        <figcaption><span>Storage range</span><code>0 → {formatBits(struct.sizeBits)}</code></figcaption>
        <div className="memory-strip" aria-label="Memory layout scaled by field size">
          {layout.segments.map((segment) => <span key={segment.id}
            className={segment.kind === 'padding' ? 'strip-padding' : `strip-${segment.field!.kind}`}
            title={`${segment.field?.name ?? 'Padding'} · offset ${formatBits(segment.offsetBits)} · size ${formatBits(segment.sizeBits)}`}
            style={{ left: `${100 * segment.offsetBits / struct.sizeBits!}%`, width: `${100 * segment.sizeBits / struct.sizeBits!}%` }} />)}
        </div>
      </figure>}
      <div className="layout-columns"><span>OFFSET</span><span>MEMBER</span><span>SIZE</span></div>
      {(segments ?? layout.segments).map((segment) => (
        <div key={segment.id} className={`layout-row ${segment.kind === 'padding' ? 'is-padding' : `kind-${segment.field!.kind}`}`}>
          <code className="offset">{formatBits(segment.offsetBits)}</code>
          <span className="layout-member" title={segment.field?.type}>{segment.field?.name ?? 'Padding'}</span>
          <code className="layout-size">{formatBits(segment.sizeBits)}</code>
          {segment.field?.targetStructId && <>
            <button className="layout-expand nodrag nopan" aria-label={`${expanded.includes(segment.field.id) ? 'Collapse' : 'Expand'} related type for ${segment.field.name}`}
              onClick={() => onToggle(segment.field!.id)}>{expanded.includes(segment.field.id) ? '−' : '+'}</button>
            <Handle type="source" position={Position.Right} id={segment.field.id} isConnectable={false} />
          </>}
        </div>
      ))}
      <div className="layout-end"><span>End of record</span><code>{formatBits(struct.sizeBits)}</code></div>
      {struct.recordKind === 'union' && <p className="layout-note">Union members share storage and may have overlapping offsets.</p>}
    </div>
  );
}
