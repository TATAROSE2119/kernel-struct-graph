import { graphlib, layout } from '@dagrejs/dagre';
import type { Point } from './model';

export const CARD_WIDTH = 340;
export const RANK_SEP = 200;
export const NODE_SEP = 68;
export const NEW_NODE_STEP_X = CARD_WIDTH + RANK_SEP;
export const MIN_EDGE_LABEL_GAP = 26;

export interface LayoutNode { id: string; width: number; height: number }
export interface LayoutEdge { source: string; target: string; sourceYFraction?: number }

export interface RoutedEdgeInput {
  id: string;
  source: string;
  target: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
}

export interface EdgeLanePlacement {
  centerX?: number;
  labelOffsetY: number;
  laneIndex: number;
  laneCount: number;
}

/**
 * Compute left-to-right layout with generous horizontal label spacing and
 * handle-order-aware vertical sorting within each rank to eliminate avoidable edge crossings.
 */
export function autoLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Record<string, Point> {
  if (!nodes.length) return {};
  const graph = new graphlib.Graph();
  graph.setGraph({ rankdir: 'LR', nodesep: NODE_SEP, ranksep: RANK_SEP, marginx: 50, marginy: 50 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  for (const edge of edges) if (edge.source !== edge.target) graph.setEdge(edge.source, edge.target);
  layout(graph);

  const positions: Record<string, Point> = Object.fromEntries(nodes.map((node) => {
    const point = graph.node(node.id);
    return [node.id, { x: point.x - node.width / 2, y: point.y - node.height / 2 }];
  }));
  const sizeById = new Map(nodes.map((node) => [node.id, node]));
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));

  // Assign each outgoing edge a normalized top-to-bottom source handle fraction based on edge order.
  const outgoingBySource = new Map<string, LayoutEdge[]>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    const list = outgoingBySource.get(edge.source) ?? [];
    list.push(edge);
    outgoingBySource.set(edge.source, list);
  }
  const incomingByTarget = new Map<string, { source: string; fraction: number }[]>();
  for (const [source, list] of outgoingBySource) {
    const count = list.length;
    list.forEach((edge, idx) => {
      const fraction = edge.sourceYFraction ?? (0.18 + ((idx + 0.5) / count) * 0.68);
      const targetList = incomingByTarget.get(edge.target) ?? [];
      targetList.push({ source, fraction });
      incomingByTarget.set(edge.target, targetList);
    });
  }

  // Group nodes into vertical rank columns by x coordinate (sorted left to right).
  const sortedByX = [...nodes].sort((a, b) => positions[a.id]!.x - positions[b.id]!.x);
  const columns: LayoutNode[][] = [];
  for (const node of sortedByX) {
    const x = positions[node.id]!.x;
    const last = columns.at(-1);
    if (last && Math.abs(positions[last[0]!.id]!.x - x) <= 40) last.push(node);
    else columns.push([node]);
  }
  const colIndex = new Map<string, number>();
  columns.forEach((col, c) => { for (const node of col) colIndex.set(node.id, c); });

  // Order each column from top to bottom by the average visual handle y of its incoming edges from earlier columns.
  for (let c = 1; c < columns.length; c += 1) {
    const col = columns[c]!;
    const desired = new Map<string, number>();
    for (const node of col) {
      const incoming = (incomingByTarget.get(node.id) ?? []).filter((item) => (colIndex.get(item.source) ?? c) < c);
      if (incoming.length) {
        const avgY = incoming.reduce((sum, item) => {
          const srcPos = positions[item.source]!;
          const srcSize = sizeById.get(item.source)!;
          return sum + srcPos.y + srcSize.height * item.fraction;
        }, 0) / incoming.length;
        desired.set(node.id, avgY);
      }
    }
    if (!desired.size) continue;

    col.sort((a, b) => {
      const ya = desired.get(a.id) ?? positions[a.id]!.y + a.height / 2;
      const yb = desired.get(b.id) ?? positions[b.id]!.y + b.height / 2;
      return ya - yb || positions[a.id]!.y - positions[b.id]!.y || (indexById.get(a.id)! - indexById.get(b.id)!);
    });

    // Place nodes cleanly without vertical overlap while staying aligned with their incoming handles.
    let cursorY = -Infinity;
    for (const node of col) {
      const targetHandleY = desired.get(node.id);
      const preferredTop = targetHandleY !== undefined ? Math.round(targetHandleY - 40) : Math.round(positions[node.id]!.y);
      const y = Math.max(50, preferredTop, cursorY);
      positions[node.id] = { x: positions[node.id]!.x, y };
      cursorY = y + node.height + NODE_SEP;
    }
  }

  return positions;
}

export function placeNewNodes(
  ids: string[],
  positions: Record<string, Point>,
  relations: LayoutEdge[],
  sizes: Record<string, { width: number; height: number }> = {},
): Record<string, Point> {
  const next = { ...positions };
  for (const id of ids) {
    if (next[id]) continue;
    const parent = relations.find((edge) => edge.target === id && next[edge.source]);
    const origin = parent ? next[parent.source]! : { x: 0, y: 0 };
    const parentSize = parent ? (sizes[parent.source] ?? { width: CARD_WIDTH, height: 560 }) : undefined;
    const preferredY = parent?.sourceYFraction !== undefined && parentSize
      ? Math.max(50, Math.round(origin.y + parentSize.height * parent.sourceYFraction - 40))
      : origin.y;
    const point = { x: parent ? origin.x + NEW_NODE_STEP_X : 50, y: preferredY };
    const size = sizes[id] ?? { width: CARD_WIDTH, height: 560 };
    const findCollision = (candidateY: number): [string, Point] | undefined => Object.entries(next).find(([otherId, other]) => {
      if (!ids.includes(otherId)) return false;
      const otherSize = sizes[otherId] ?? { width: CARD_WIDTH, height: 560 };
      return point.x < other.x + otherSize.width + 60 && point.x + size.width + 60 > other.x
        && candidateY < other.y + otherSize.height + 60 && candidateY + size.height + 60 > other.y;
    });
    // Only position new nodes: keep existing dragged nodes exactly where they are.
    let collision = findCollision(point.y);
    if (collision && preferredY < collision[1].y) {
      const aboveY = collision[1].y - size.height - 60;
      if (aboveY >= 50 && !findCollision(aboveY)) {
        point.y = aboveY;
        collision = undefined;
      }
    }
    while (collision) {
      point.y = collision[1].y + (sizes[collision[0]]?.height ?? 560) + 60;
      collision = findCollision(point.y);
    }
    next[id] = point;
  }
  return next;
}

/** Keep the resized card in place and move only cards that it now overlaps. */
export function reflowResizedNodes(ids: string[], positions: Record<string, Point>, sizes: Record<string, { width: number; height: number }>, resized: string[]): Record<string, Point> {
  const next = { ...positions };
  const order = [...new Set([...resized.filter((id) => ids.includes(id)), ...ids.filter((id) => !resized.includes(id))
    .sort((a, b) => (positions[a]?.y ?? 0) - (positions[b]?.y ?? 0) || (positions[a]?.x ?? 0) - (positions[b]?.x ?? 0))])];
  const placed: string[] = [];
  let changed = false;
  for (const id of order) {
    const original = next[id];
    if (!original) continue;
    const point = { ...original }, size = sizes[id] ?? { width: CARD_WIDTH, height: 560 };
    let collision: string | undefined;
    do {
      collision = placed.find((otherId) => {
        const other = next[otherId]!, bounds = sizes[otherId] ?? { width: CARD_WIDTH, height: 560 };
        return point.x < other.x + bounds.width + 30 && point.x + size.width + 30 > other.x
          && point.y < other.y + bounds.height + 40 && point.y + size.height + 40 > other.y;
      });
      if (collision) point.y = next[collision]!.y + (sizes[collision]?.height ?? 560) + 60;
    } while (collision);
    if (point.y !== original.y) { next[id] = point; changed = true; }
    placed.push(id);
  }
  return changed ? next : positions;
}

/**
 * Stagger parallel vertical routing lanes and vertically separate edge labels
 * that share the same horizontal corridor between columns.
 */
export function computeEdgeLanes(edges: RoutedEdgeInput[]): Map<string, EdgeLanePlacement> {
  const result = new Map<string, EdgeLanePlacement>();
  const corridors = new Map<string, RoutedEdgeInput[]>();

  for (const edge of edges) {
    if (edge.targetX < edge.sourceX + 28) {
      result.set(edge.id, { centerX: undefined, labelOffsetY: 0, laneIndex: 0, laneCount: 1 });
      continue;
    }
    const key = `${Math.round(edge.sourceX / 90)}:${Math.round(edge.targetX / 90)}`;
    const group = corridors.get(key) ?? [];
    group.push(edge);
    corridors.set(key, group);
  }

  for (const group of corridors.values()) {
    const count = group.length;
    if (count === 1) {
      const only = group[0]!;
      result.set(only.id, { centerX: (only.sourceX + only.targetX) / 2, labelOffsetY: 0, laneIndex: 0, laneCount: 1 });
      continue;
    }

    // Order lanes to avoid parallel-segment crossings:
    // upward bundles bend top-first (left-to-right), downward bundles bend bottom-first (right-to-left).
    const avgSlope = group.reduce((sum, edge) => sum + (edge.targetY - edge.sourceY), 0) / count;
    const laneSorted = [...group].sort((a, b) => (
      avgSlope > 0
        ? (b.sourceY - a.sourceY) || (b.targetY - a.targetY)
        : (a.sourceY - b.sourceY) || (a.targetY - b.targetY)
    ));

    const centerById = new Map<string, { centerX: number; laneIndex: number }>();
    laneSorted.forEach((edge, index) => {
      const gap = edge.targetX - edge.sourceX;
      const midX = (edge.sourceX + edge.targetX) / 2;
      const usableHalf = Math.max(0, gap / 2 - 42);
      const step = Math.min(22, count > 1 ? (usableHalf * 2) / (count - 1) : 0);
      const offset = (index - (count - 1) / 2) * step;
      centerById.set(edge.id, { centerX: Math.round((midX + offset) * 10) / 10, laneIndex: index });
    });

    // Separate labels vertically within the corridor so no two pills ever overlap.
    const labelItems = group.map((edge) => ({
      edge,
      baseY: (edge.sourceY + edge.targetY) / 2,
      y: (edge.sourceY + edge.targetY) / 2,
    })).sort((a, b) => a.baseY - b.baseY || a.edge.sourceY - b.edge.sourceY);

    // Push overlapping neighbors apart iteratively, then recenter each shifted cluster around its natural centroid.
    for (let pass = 0; pass < 4; pass += 1) {
      for (let i = 1; i < labelItems.length; i += 1) {
        const prev = labelItems[i - 1]!;
        const curr = labelItems[i]!;
        const overlap = MIN_EDGE_LABEL_GAP - (curr.y - prev.y);
        if (overlap > 0) {
          prev.y -= overlap / 2;
          curr.y += overlap / 2;
        }
      }
    }

    for (const item of labelItems) {
      const lane = centerById.get(item.edge.id)!;
      result.set(item.edge.id, {
        centerX: lane.centerX,
        labelOffsetY: Math.round((item.y - item.baseY) * 10) / 10,
        laneIndex: lane.laneIndex,
        laneCount: count,
      });
    }
  }

  return result;
}
