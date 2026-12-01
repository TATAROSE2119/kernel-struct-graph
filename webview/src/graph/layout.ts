import { graphlib, layout } from '@dagrejs/dagre';
import type { Point } from './model';

export interface LayoutNode { id: string; width: number; height: number }

export function autoLayout(nodes: LayoutNode[], edges: { source: string; target: string }[]): Record<string, Point> {
  const graph = new graphlib.Graph();
  graph.setGraph({ rankdir: 'LR', nodesep: 60, ranksep: 130, marginx: 50, marginy: 50 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  for (const edge of edges) if (edge.source !== edge.target) graph.setEdge(edge.source, edge.target);
  layout(graph);
  return Object.fromEntries(nodes.map((node) => {
    const point = graph.node(node.id);
    return [node.id, { x: point.x - node.width / 2, y: point.y - node.height / 2 }];
  }));
}

export function placeNewNodes(ids: string[], positions: Record<string, Point>, relations: { source: string; target: string }[], sizes: Record<string, { width: number; height: number }> = {}): Record<string, Point> {
  const next = { ...positions };
  for (const id of ids) {
    if (next[id]) continue;
    const parent = relations.find((edge) => edge.target === id && next[edge.source]);
    const origin = parent ? next[parent.source]! : { x: 0, y: 0 };
    const point = { x: parent ? origin.x + 490 : 50, y: origin.y };
    const size = sizes[id] ?? { width: 340, height: 560 };
    // Only position new nodes: keep existing dragged nodes exactly where they are.
    let collision: [string, Point] | undefined;
    do {
      collision = Object.entries(next).find(([otherId, other]) => {
        const otherSize = sizes[otherId] ?? { width: 340, height: 560 };
        return point.x < other.x + otherSize.width + 60 && point.x + size.width + 60 > other.x
          && point.y < other.y + otherSize.height + 60 && point.y + size.height + 60 > other.y;
      });
      if (collision) point.y = collision[1].y + (sizes[collision[0]]?.height ?? 560) + 60;
    } while (collision);
    next[id] = point;
  }
  return next;
}
