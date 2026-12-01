import { describe, expect, it } from 'vitest';
import { ReadingHistory } from '../../shared/ReadingHistory';
import { mockDataset } from '../../shared/mockData';
import { createGraphState, restoreGraphState } from '../../webview/src/graph/model';
import { restoreReadingState, saveReadingEntry } from '../../webview/src/graph/readingState';

function history(limit = 20) {
  let serial = 0;
  return new ReadingHistory('session', () => `entry-${serial++}`, limit);
}

describe('reading history', () => {
  it('navigates immutable datasets and root choices without parsing or mutating old visits', () => {
    const model = history();
    expect(model.current()).toBeUndefined();
    expect(model.navigate('back')).toBeUndefined();
    const first = model.open(mockDataset);
    expect(model.navigate('back')).toBeUndefined();
    const second = model.openRoot('demo:device_driver')!;
    expect(second.dataset.structs).toBe(first.dataset.structs);
    expect(first.dataset.rootId).toBe('demo:pci_driver');
    expect(model.navigate('back')!.dataset).toBe(first.dataset);
    expect(model.navigate('forward')!.history.currentId).toBe(second.history.currentId);
    expect(model.navigate('forward')).toBeUndefined();
    expect(model.goTo('untrusted-id')).toBeUndefined();
    expect(model.openRoot('invalid-root')).toBeUndefined();
    expect(model.openRoot('demo:device_driver')).toBeUndefined();
  });

  it('drops the forward branch when a new type is opened after going back', () => {
    const model = history();
    const first = model.open(mockDataset);
    const removed = model.openRoot('demo:device_driver')!;
    model.navigate('back');
    const next = model.openRoot('demo:bus_type')!;
    expect(next.history.entries.map((entry) => entry.name)).toEqual(['pci_driver', 'bus_type']);
    expect(model.goTo(removed.history.currentId)).toBeUndefined();
    expect(model.navigate('forward')).toBeUndefined();
    expect(model.goTo(first.history.currentId)!.dataset.rootId).toBe('demo:pci_driver');
    expect(model.current()!.history.revision).toBeGreaterThan(next.history.revision);
  });

  it('bounds retained entries and gives repeated source visits separate state', () => {
    const model = history(2);
    const evicted = model.open(mockDataset);
    const first = model.open(mockDataset);
    const second = model.open(mockDataset);
    expect(first.history.currentId).not.toBe(second.history.currentId);
    expect(second.history.entries).toHaveLength(2);
    expect(model.goTo(evicted.history.currentId)).toBeUndefined();
    expect(model.navigate('back')!.history.currentId).toBe(first.history.currentId);
    expect(model.navigate('back')).toBeUndefined();
  });

  it('keeps same-name types in different compilation contexts distinguishable', () => {
    const model = history();
    const configuration = { mode: 'database' as const, directory: '/kernel', translationUnit: '/kernel/driver.c', database: '/kernel/compile_commands.json', removedArguments: [] };
    model.open({ ...mockDataset, id: 'wide', dataSource: 'clang', architecture: 'x86_64 · 64-bit', sourceFile: '/kernel/types.h', compilation: {
      ...configuration, output: 'wide.o', configHeaders: [{ file: '/kernel/include/generated/autoconf.h', sha256: 'abc123' }],
    } });
    const document = model.open({ ...mockDataset, id: 'narrow', dataSource: 'clang', architecture: 'i386 · 32-bit', sourceFile: '/kernel/types.h', compilation: { ...configuration, output: 'narrow.o' } });
    expect(document.history.entries.map((entry) => [entry.name, entry.sourceFile, entry.architecture, entry.output, entry.configFingerprint])).toEqual([
      ['pci_driver', '/kernel/types.h', 'x86_64 · 64-bit', 'wide.o', 'abc123'],
      ['pci_driver', '/kernel/types.h', 'i386 · 32-bit', 'narrow.o', undefined],
    ]);
    expect(model.navigate('back')!.dataset.id).toBe('wide');
  });
});

describe('per-entry reading state', () => {
  it('stores expansion, filters, layout, positions and viewport independently', () => {
    const model = history();
    const first = model.open(mockDataset);
    const graph = { ...createGraphState(first.dataset), views: { 'demo:pci_driver': 'layout' as const },
      filters: { 'demo:pci_driver': 'driver' }, kindFilters: { 'demo:pci_driver': ['embedded' as const] },
      positions: { 'demo:pci_driver': { x: 42, y: 95 } }, viewport: { x: -12, y: 30, zoom: 0.6 } };
    const saved = saveReadingEntry(first, undefined, first.history.currentId, graph);
    const second = model.openRoot('demo:device_driver')!;
    const next = saveReadingEntry(second, saved, second.history.currentId, createGraphState(second.dataset));
    expect(next.entries[first.history.currentId]).toEqual(graph);
    const back = model.navigate('back')!;
    expect(restoreGraphState(back.dataset, restoreReadingState(back, next).entries[back.history.currentId])).toEqual(graph);
  });

  it('prunes discarded and old-session snapshots and accepts legacy state', () => {
    const model = history(1);
    const first = model.open(mockDataset);
    const graph = createGraphState(mockDataset);
    const saved = saveReadingEntry(first, undefined, first.history.currentId, graph);
    const second = model.openRoot('demo:device_driver')!;
    expect(restoreReadingState(second, saved).entries).toEqual({});
    expect(saveReadingEntry(second, saved, first.history.currentId, graph).entries).toEqual({});
    expect(restoreReadingState(first, { ...saved, sessionId: 'older-session' }).entries).toEqual({});
    expect(restoreReadingState(first, graph).entries[first.history.currentId]).toEqual(graph);
  });

  it('validates camera coordinates and zoom when restoring state', () => {
    const graph = createGraphState(mockDataset);
    for (const viewport of [{ x: NaN, y: 0, zoom: 1 }, { x: 0, y: 0, zoom: 0 }, { x: 0, y: 0, zoom: 99 }]) {
      expect(restoreGraphState(mockDataset, { ...graph, viewport }).viewport).toBeUndefined();
    }
    const viewport = { x: -123, y: 45, zoom: 0.8 };
    expect(restoreGraphState(mockDataset, { ...graph, viewport }).viewport).toEqual(viewport);
  });
});
