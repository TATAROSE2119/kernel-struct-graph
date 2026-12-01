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
  if (!layout.complete) return <div className="layout-unknown">布局未知：缺少完整的大小或偏移信息。<br />字段视图仍可用于展开关联类型。</div>;
  return (
    <div className="memory-layout">
      {struct.recordKind !== 'union' && struct.sizeBits! > 0 && <figure className="memory-strip-figure">
        <figcaption><span>存储区间</span><code>0 → {formatBits(struct.sizeBits)}</code></figcaption>
        <div className="memory-strip" aria-label="按字段大小比例绘制的内存布局">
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
            <button className="layout-expand nodrag nopan" aria-label={`${expanded.includes(segment.field.id) ? '收起' : '展开'} ${segment.field.name} 的关联类型`}
              onClick={() => onToggle(segment.field!.id)}>{expanded.includes(segment.field.id) ? '−' : '+'}</button>
            <Handle type="source" position={Position.Right} id={segment.field.id} isConnectable={false} />
          </>}
        </div>
      ))}
      <div className="layout-end"><span>结构体结束</span><code>{formatBits(struct.sizeBits)}</code></div>
      {struct.recordKind === 'union' && <p className="layout-note">联合体成员共享存储区域，偏移可能重叠。</p>}
    </div>
  );
}
