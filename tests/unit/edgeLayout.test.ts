import { describe, expect, it } from 'vitest';
import { autoLayout, CARD_WIDTH, computeEdgeLanes, MIN_EDGE_LABEL_GAP, placeNewNodes, RANK_SEP } from '../../webview/src/graph/layout';

describe('pointer edge crossing minimization and label spacing', () => {
  it('orders target cards top-to-bottom by source field order and widens column gap', () => {
    // Even if bus_type is listed before pci_device_id in nodes, id_table (top) precedes driver.bus (bottom).
    const positions = autoLayout(
      [
        { id: 'pci_driver', width: CARD_WIDTH, height: 640 },
        { id: 'bus_type', width: CARD_WIDTH, height: 320 },
        { id: 'pci_device_id', width: CARD_WIDTH, height: 320 },
      ],
      [
        { source: 'pci_driver', target: 'pci_device_id', sourceYFraction: 0.22 },
        { source: 'pci_driver', target: 'bus_type', sourceYFraction: 0.78 },
      ],
    );

    expect(positions.pci_device_id!.y).toBeLessThan(positions.bus_type!.y);
    expect(positions.pci_device_id!.x - (positions.pci_driver!.x + CARD_WIDTH)).toBeGreaterThanOrEqual(RANK_SEP);
    expect(positions.bus_type!.y - (positions.pci_device_id!.y + 320)).toBeGreaterThanOrEqual(60);
  });

  it('staggers vertical lanes and separates colliding labels for crossing or converging edges', () => {
    // Symmetrically crossing edges share the exact same midpoint (y = 300).
    const crossing = computeEdgeLanes([
      { id: 'e1', source: 'a', target: 'b', sourceX: 340, sourceY: 160, targetX: 540, targetY: 440 },
      { id: 'e2', source: 'a', target: 'c', sourceX: 340, sourceY: 440, targetX: 540, targetY: 160 },
    ]);
    const p1 = crossing.get('e1')!;
    const p2 = crossing.get('e2')!;
    expect(p1.centerX).not.toBe(p2.centerX);
    expect(Math.abs(p1.labelOffsetY - p2.labelOffsetY)).toBeGreaterThanOrEqual(MIN_EDGE_LABEL_GAP - 0.5);

    // Two adjacent pointers converging onto the same target handle.
    const converging = computeEdgeLanes([
      { id: 'c1', source: 'parent', target: 'leaf', sourceX: 340, sourceY: 180, targetX: 540, targetY: 40 },
      { id: 'c2', source: 'parent', target: 'leaf', sourceX: 340, sourceY: 200, targetX: 540, targetY: 40 },
    ]);
    const l1 = converging.get('c1')!;
    const l2 = converging.get('c2')!;
    expect(l1.centerX).toBeLessThan(l2.centerX!);
    const y1 = (180 + 40) / 2 + l1.labelOffsetY;
    const y2 = (200 + 40) / 2 + l2.labelOffsetY;
    expect(Math.abs(y2 - y1)).toBeGreaterThanOrEqual(MIN_EDGE_LABEL_GAP - 0.5);
  });

  it('places newly expanded targets near their source handle while keeping existing cards fixed', () => {
    const positions = placeNewNodes(
      ['root', 'bottom_target', 'top_target'],
      { root: { x: 50, y: 50 }, bottom_target: { x: 590, y: 500 } },
      [
        { source: 'root', target: 'top_target', sourceYFraction: 0.2 },
        { source: 'root', target: 'bottom_target', sourceYFraction: 0.8 },
      ],
      {
        root: { width: CARD_WIDTH, height: 600 },
        bottom_target: { width: CARD_WIDTH, height: 320 },
        top_target: { width: CARD_WIDTH, height: 320 },
      },
    );

    expect(positions.bottom_target).toEqual({ x: 590, y: 500 });
    expect(positions.top_target!.x).toBe(50 + CARD_WIDTH + RANK_SEP);
    expect(positions.top_target!.y).toBeLessThan(positions.bottom_target!.y);
  });
});
