import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from '@xyflow/react';

export type PointerFlowEdge = Edge<{
  label: string;
  color: string;
  highlighted: boolean;
  dimmed: boolean;
  centerX?: number;
  labelOffsetY?: number;
  onSelect: (edgeId: string) => void;
}, 'pointer'>;

export const PointerEdge = memo(function PointerEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  markerEnd,
  interactionWidth,
  style,
  data,
}: EdgeProps<PointerFlowEdge>) {
  const forward = targetX >= sourceX + 28;
  const centerX = forward ? data?.centerX : undefined;
  const [edgePath, rawLabelX, rawLabelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 10,
    centerX,
  });

  const labelX = forward && centerX !== undefined ? centerX : rawLabelX;
  const labelY = rawLabelY + (data?.labelOffsetY ?? 0);

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} interactionWidth={interactionWidth ?? 20} style={style} />
      {data?.label && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={`pointer-edge-label nodrag nopan${data.highlighted ? ' is-highlighted' : ''}${data.dimmed ? ' is-dimmed' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              color: data.color,
            }}
            onClick={(event) => {
              event.stopPropagation();
              data.onSelect(id);
            }}
          >
            {data.label}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
