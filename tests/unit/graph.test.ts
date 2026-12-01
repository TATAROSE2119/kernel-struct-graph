import { describe, expect, it } from 'vitest';
import { mockDataset } from '../../shared/mockData';
import { collapseRelations, createGraphState, expandOneLevel, getVisibleGraph, restoreGraphState, toggleRelation } from '../../webview/src/graph/model';
import { placeNewNodes } from '../../webview/src/graph/layout';

describe('relationship graph', () => {
  it('starts with the PCI driver model chain', () => {
    const graph = getVisibleGraph(mockDataset, createGraphState(mockDataset));
    expect(graph.structs.map((struct) => struct.name)).toEqual(['pci_driver', 'device_driver', 'bus_type']);
    expect(graph.relations.map((edge) => edge.field.kind)).toEqual(['embedded', 'pointer']);
  });

  it('reuses types for shared targets, circular references and self pointers', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type');
    state = expandOneLevel(mockDataset, state, 'demo:device');
    const graph = getVisibleGraph(mockDataset, state);
    expect(graph.structs).toHaveLength(4);
    expect(graph.relations).toHaveLength(6);
    expect(new Set(graph.structs.map((struct) => struct.id)).size).toBe(4);
    expect(graph.relations.some((edge) => edge.source === edge.target)).toBe(true);
  });

  it('keeps a shared node while another visible member still references it', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type');
    state = expandOneLevel(mockDataset, state, 'demo:device');
    state = collapseRelations(mockDataset, state, 'demo:device');
    expect(getVisibleGraph(mockDataset, state).structs.map((struct) => struct.name)).toContain('bus_type');
    expect(getVisibleGraph(mockDataset, state).structs).toHaveLength(4);
  });

  it('removes an unreachable cycle when its incoming relation is collapsed', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type');
    state = expandOneLevel(mockDataset, state, 'demo:device');
    state = toggleRelation(mockDataset, state, 'demo:pci_driver', 'driver');
    expect(getVisibleGraph(mockDataset, state).structs.map((struct) => struct.name)).toEqual(['pci_driver']);
    expect(state.expanded['demo:device']).toBeUndefined();
    state = toggleRelation(mockDataset, state, 'demo:pci_driver', 'driver');
    expect(getVisibleGraph(mockDataset, state).structs).toHaveLength(2);
  });

  it('ignores fields without a related record type', () => {
    const state = createGraphState(mockDataset);
    expect(toggleRelation(mockDataset, state, 'demo:pci_driver', 'probe')).toBe(state);
  });

  it('restores known data only and rejects invalid saved positions', () => {
    const state = restoreGraphState(mockDataset, {
      datasetId: mockDataset.id, rootId: mockDataset.rootId,
      expanded: { 'demo:pci_driver': ['driver', 'driver', 'bad'], 'demo:device_driver': ['bus'] },
      views: { 'demo:pci_driver': 'layout', 'demo:device_driver': 'invalid' },
      positions: { 'demo:pci_driver': { x: NaN, y: 10 }, 'demo:device_driver': { x: 200, y: 30 } },
    });
    expect(state.expanded['demo:pci_driver']).toEqual(['driver']);
    expect(state.views).toEqual({ 'demo:pci_driver': 'layout' });
    expect(state.positions).toEqual({ 'demo:device_driver': { x: 200, y: 30 } });
  });

  it('does not move existing nodes during incremental expansion', () => {
    const positions = { a: { x: 130, y: 90 }, b: { x: 620, y: 90 } };
    const result = placeNewNodes(['a', 'b', 'c'], positions, [{ source: 'a', target: 'c' }]);
    expect(result.a).toEqual(positions.a);
    expect(result.b).toEqual(positions.b);
    expect(result.c).toBeDefined();
    expect(result.c).not.toEqual(positions.b);
  });

  it('keeps a root chosen in the graph, but honors a new root requested by the editor', () => {
    const saved = { ...createGraphState(mockDataset), rootId: 'demo:device_driver' };
    expect(restoreGraphState(mockDataset, saved).rootId).toBe('demo:device_driver');
    const selectedInEditor = { ...mockDataset, rootId: 'demo:bus_type', initialRelations: [] };
    expect(restoreGraphState(selectedInEditor, saved).rootId).toBe('demo:bus_type');
  });

  it('places new siblings below a tall layout node using its measured height', () => {
    const result = placeNewNodes(['a', 'b', 'c'], { a: { x: 0, y: 0 }, b: { x: 490, y: 0 } }, [{ source: 'a', target: 'c' }], {
      b: { width: 340, height: 800 },
    });
    expect(result.c!.y).toBeGreaterThanOrEqual(860);
    expect(result.b).toEqual({ x: 490, y: 0 });
  });

  it('restores per-node kind selections while accepting old state and discarding invalid kinds', () => {
    const saved = { ...createGraphState(mockDataset), kindFilters: {
      'demo:pci_driver': ['pointer', 'pointer', 'function-pointer', 'invalid', '__proto__', null],
      'demo:device_driver': ['scalar'],
    } };
    const restored = restoreGraphState(mockDataset, saved);
    expect(restored.kindFilters['demo:pci_driver']).toEqual(['pointer', 'function-pointer']);
    expect(restored.kindFilters['demo:device_driver']).toEqual(['scalar']);
    expect(getVisibleGraph(mockDataset, restored).relations).toHaveLength(2);
    expect(restoreGraphState(mockDataset, { ...saved, kindFilters: undefined }).kindFilters).toEqual({});
  });

  it('expands only matching members and keeps relationships hidden by a filter', () => {
    const state = expandOneLevel(mockDataset, createGraphState(mockDataset), 'demo:pci_driver', ['id_table']);
    expect(state.expanded['demo:pci_driver']).toEqual(['driver', 'id_table']);
    expect(getVisibleGraph(mockDataset, state).structs.map((struct) => struct.name)).toContain('device_driver');
    const unchanged = expandOneLevel(mockDataset, state, 'demo:pci_driver', []);
    expect(unchanged.expanded['demo:pci_driver']).toEqual(['driver', 'id_table']);
  });
});
