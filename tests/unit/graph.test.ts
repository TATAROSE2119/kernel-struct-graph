import { describe, expect, it } from 'vitest';
import { mockDataset } from '../../shared/mockData';
import { collapseRelations, createGraphState, embeddedOccurrenceId, expandOneLevel, fieldRelationKind, getVisibleGraph, restoreGraphState, toggleRelation } from '../../webview/src/graph/model';
import { placeNewNodes, reflowResizedNodes } from '../../webview/src/graph/layout';
import { embeddedDataset } from '../fixtures/embeddedDataset';

describe('relationship graph', () => {
  it('starts with the PCI driver model chain', () => {
    const graph = getVisibleGraph(mockDataset, createGraphState(mockDataset));
    expect(graph.structs.map((struct) => struct.name)).toEqual(['pci_driver', 'bus_type']);
    expect(graph.occurrences.get(embeddedOccurrenceId(mockDataset.rootId, 'driver'))?.struct.name).toBe('device_driver');
    expect(graph.relations.map((edge) => edge.memberPath)).toEqual(['driver.bus']);
    expect(graph.relations.every((edge) => fieldRelationKind(edge.field) === 'pointer')).toBe(true);
  });

  it('reuses types for shared targets, circular references and self pointers', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type', undefined, 'pointer');
    state = expandOneLevel(mockDataset, state, 'demo:device', undefined, 'pointer');
    const graph = getVisibleGraph(mockDataset, state);
    expect(graph.structs).toHaveLength(4);
    expect(graph.relations).toHaveLength(6);
    expect(new Set(graph.structs.map((struct) => struct.id)).size).toBe(4);
    expect(graph.relations.some((edge) => edge.source === edge.target)).toBe(true);
  });

  it('keeps a shared node while another visible member still references it', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type', undefined, 'pointer');
    state = expandOneLevel(mockDataset, state, 'demo:device', undefined, 'pointer');
    state = collapseRelations(mockDataset, state, 'demo:device');
    expect(getVisibleGraph(mockDataset, state).structs.map((struct) => struct.name)).toContain('bus_type');
    expect(getVisibleGraph(mockDataset, state).structs).toHaveLength(3);
  });

  it('removes an unreachable cycle when its incoming relation is collapsed', () => {
    let state = createGraphState(mockDataset);
    state = expandOneLevel(mockDataset, state, 'demo:bus_type', undefined, 'pointer');
    state = expandOneLevel(mockDataset, state, 'demo:device', undefined, 'pointer');
    state = toggleRelation(mockDataset, state, 'demo:pci_driver', 'driver');
    expect(getVisibleGraph(mockDataset, state).structs.map((struct) => struct.name)).toEqual(['pci_driver']);
    expect(state.expanded['demo:device']).toEqual(['parent', 'bus', 'driver']);
    state = toggleRelation(mockDataset, state, 'demo:pci_driver', 'driver');
    expect(getVisibleGraph(mockDataset, state).structs).toHaveLength(4);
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
    expect(getVisibleGraph(mockDataset, restored).relations).toHaveLength(0);
    expect(restoreGraphState(mockDataset, { ...saved, kindFilters: undefined }).kindFilters).toEqual({});
  });

  it('expands only matching members and keeps relationships hidden by a filter', () => {
    const state = expandOneLevel(mockDataset, createGraphState(mockDataset), 'demo:pci_driver', ['id_table'], 'pointer');
    expect(state.expanded['demo:pci_driver']).toEqual(['driver', 'id_table']);
    expect(getVisibleGraph(mockDataset, state).occurrences.get(embeddedOccurrenceId(mockDataset.rootId, 'driver'))?.struct.name).toBe('device_driver');
    const unchanged = expandOneLevel(mockDataset, state, 'demo:pci_driver', []);
    expect(unchanged.expanded['demo:pci_driver']).toEqual(['driver', 'id_table']);
  });
});

describe('independent embedded occurrences', () => {
  const data = embeddedDataset;
  const left = embeddedOccurrenceId('parent', 'left'), right = embeddedOccurrenceId('parent', 'right');

  it('keeps duplicate embedded types independent and separates them from pointer target cards', () => {
    let state = createGraphState(data);
    state = toggleRelation(data, state, 'parent', 'left');
    state = toggleRelation(data, state, 'parent', 'right');
    state = toggleRelation(data, state, left, 'next');
    state.views[right] = 'layout';
    const graph = getVisibleGraph(data, state);
    expect(graph.structs.map((record) => record.id)).toEqual(['parent', 'leaf']);
    expect(graph.occurrences.get(left)?.view).toBe('fields');
    expect(graph.occurrences.get(right)?.view).toBe('layout');
    expect(graph.occurrences.get('leaf')?.expanded).toEqual([]);
    expect(graph.relations[0]).toMatchObject({ source: 'parent', sourceOccurrence: left, target: 'leaf', memberPath: 'left.next' });
    expect(state.expanded[right]).toBeUndefined();
  });

  it('hides folded branches, preserves their state and retains targets reached through another occurrence', () => {
    let state = expandOneLevel(data, createGraphState(data), 'parent', ['left', 'right']);
    state = toggleRelation(data, state, left, 'next');
    state = toggleRelation(data, state, right, 'next');
    state = toggleRelation(data, state, 'leaf', 'next');
    const both = getVisibleGraph(data, state);
    expect(new Set(both.relations.map((edge) => edge.id)).size).toBe(3);
    state = toggleRelation(data, state, 'parent', 'left');
    expect(getVisibleGraph(data, state).relations.map((edge) => edge.memberPath)).toEqual(['right.next', 'next']);
    state = toggleRelation(data, state, 'parent', 'right');
    expect(getVisibleGraph(data, state).structs.map((record) => record.id)).toEqual(['parent']);
    expect(state.expanded[left]).toEqual(['next']);
    state = toggleRelation(data, state, 'parent', 'left');
    expect(getVisibleGraph(data, state).relations).toHaveLength(2);
    expect(getVisibleGraph(data, restoreGraphState(data, JSON.parse(JSON.stringify(state)))).relations).toHaveLength(2);
  });

  it('expands one embedded level without following pointers or expanding every array element', () => {
    const state = expandOneLevel(data, createGraphState(data), 'parent');
    const graph = getVisibleGraph(data, state);
    expect(state.expanded.parent).toEqual(['left', 'right', 'items', 'choice', 'tail']);
    expect(graph.structs).toHaveLength(1);
    expect(graph.occurrences).toHaveProperty('size', 6);
    expect(graph.relations).toEqual([]);
    const pointers = expandOneLevel(data, state, 'parent', undefined, 'pointer');
    expect(getVisibleGraph(data, pointers).relations.map((edge) => edge.memberPath)).toEqual(['ptr', 'pointers']);
    expect(getVisibleGraph(data, pointers).structs).toHaveLength(2);
  });

  it('uses declared relation kinds for pointer arrays and preserves offsets, unions and flexible array templates', () => {
    const state = expandOneLevel(data, createGraphState(data), 'parent');
    state.views.parent = 'layout';
    const graph = getVisibleGraph(data, state);
    expect(graph.occurrences.get(right)?.baseOffsetBits).toBe(128);
    expect(graph.occurrences.get(right)?.rows.find((row) => row.field?.id === 'next')?.segment?.offsetBits).toBe(64);
    const items = graph.occurrences.get(embeddedOccurrenceId('parent', 'items'))!;
    expect(items.template?.arrayLength).toBe(2);
    expect(items.baseOffsetBits).toBe(320);
    const tail = graph.occurrences.get(embeddedOccurrenceId('parent', 'tail'))!;
    expect(tail.template?.flexibleArray).toBe(true);
    expect(tail.baseOffsetBits).toBeUndefined();
    const union = graph.occurrences.get(embeddedOccurrenceId('parent', 'choice'))!;
    expect(union.rows.map((row) => row.segment?.offsetBits)).toEqual([0, 0]);
    expect(graph.nodes[0]!.struct.sizeBits).toBe(768);
    expect(fieldRelationKind(data.structs[0]!.fields.find((field) => field.id === 'pointers')!)).toBe('pointer');
  });

  it('hides inline subtrees on filtering and pagination without forgetting expansion state', () => {
    let state = toggleRelation(data, createGraphState(data), 'parent', 'left');
    state = toggleRelation(data, state, left, 'next');
    state.filters.parent = 'right';
    expect(getVisibleGraph(data, state).occurrences.has(left)).toBe(false);
    expect(getVisibleGraph(data, state).relations).toHaveLength(0);
    state.filters.parent = '';
    expect(getVisibleGraph(data, state).relations).toHaveLength(1);
    const paged = structuredClone(data);
    paged.structs[0]!.fields.push(...Array.from({ length: 12 }, (_, i) => ({ id: `extra${i}`, name: `extra${i}`, type: 'int', kind: 'scalar' as const })));
    state.pages.parent = 1;
    expect(getVisibleGraph(paged, state).occurrences.has(left)).toBe(false);
    expect(state.expanded[left]).toEqual(['next']);
    state.pages.parent = 0;
    expect(getVisibleGraph(paged, state).relations).toHaveLength(1);
  });

  it('migrates old shared-type state to independent paths and discards invalid saved paths', () => {
    const state = restoreGraphState(data, { datasetId: data.id, rootId: data.rootId,
      expanded: { parent: ['left', 'right'], leaf: ['next'], [embeddedOccurrenceId('parent', 'ptr')]: ['next'] },
      views: { leaf: 'layout' }, pages: { leaf: 2 }, filters: { leaf: 'next' } });
    expect(state.expanded[left]).toEqual(['next']);
    expect(state.expanded[right]).toEqual(['next']);
    expect(state.views[left]).toBe('layout');
    expect(state.expanded[embeddedOccurrenceId('parent', 'ptr')]).toBeUndefined();
    const changed = toggleRelation(data, state, left, 'next');
    expect(changed.expanded[left]).toEqual([]);
    expect(changed.expanded[right]).toEqual(['next']);
  });

  it('keeps nested paths unambiguous for unusual field IDs and rejects by-value cycles', () => {
    const unusual = structuredClone(data);
    unusual.structs[0]!.fields[0]!.id = 'left/"[]';
    let state = toggleRelation(unusual, createGraphState(unusual), 'parent', 'left/"[]');
    const id = embeddedOccurrenceId('parent', 'left/"[]');
    state = toggleRelation(unusual, state, id, 'next');
    expect(restoreGraphState(unusual, state).expanded[id]).toEqual(['next']);
    const broken = structuredClone(data);
    broken.structs[1]!.fields.push({ id: 'invalid', name: 'invalid', type: 'struct parent', kind: 'embedded', targetStructId: 'parent' });
    const before = toggleRelation(broken, createGraphState(broken), 'parent', 'left');
    expect(toggleRelation(broken, before, left, 'invalid')).toBe(before);
  });

  it('pushes overlapping neighbors after growth while preserving the resized card and unrelated cards', () => {
    const positions = { a: { x: 0, y: 0 }, b: { x: 0, y: 400 }, c: { x: 500, y: 100 }, hidden: { x: 0, y: 800 } };
    const next = reflowResizedNodes(['a', 'b', 'c'], positions, { a: { width: 340, height: 700 }, b: { width: 340, height: 200 }, c: { width: 340, height: 200 } }, ['a']);
    expect(next.a).toEqual(positions.a);
    expect(next.b!.y).toBe(760);
    expect(next.c).toEqual(positions.c);
    expect(next.hidden).toEqual(positions.hidden);
    expect(reflowResizedNodes(['a', 'b', 'c'], next, { a: { width: 340, height: 700 }, b: { width: 340, height: 200 }, c: { width: 340, height: 200 } }, ['a'])).toBe(next);
  });
});
