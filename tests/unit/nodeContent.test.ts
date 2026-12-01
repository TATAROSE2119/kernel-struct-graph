import { describe, expect, it } from 'vitest';
import { nodeContent, PAGE_SIZE } from '../../webview/src/graph/nodeContent';
import type { StructInfo } from '../../shared/types';
import { computeMemoryLayout } from '../../shared/layout';
import { mockDataset } from '../../shared/mockData';

const large: StructInfo = { id: 'large', name: 'large', layoutSource: 'clang', sizeBits: 25 * 32, fields: Array.from({ length: 25 }, (_, index) => ({
  id: `field-${index}`, name: `member_${index}`, type: 'int', kind: 'scalar', offsetBits: index * 32, sizeBits: 32,
})) };

describe('large kernel record content', () => {
  it('bounds the displayed rows while preserving the original record', () => {
    const first = nodeContent(large, 'fields');
    const last = nodeContent(large, 'fields', 100);
    expect(first.fields).toHaveLength(PAGE_SIZE);
    expect(first.totalPages).toBe(3);
    expect(last.fields).toHaveLength(5);
    expect(large.fields).toHaveLength(25);
  });

  it('filters by member and canonical type while clamping saved page state', () => {
    const result = nodeContent(large, 'fields', 2, 'member_24');
    expect(result.page).toBe(0);
    expect(result.visibleFieldIds).toEqual(new Set(['field-24']));
    expect(nodeContent(large, 'fields', 0, 'missing').fields).toEqual([]);
  });

  it('paginates the full layout, including padding, without applying a fields filter', () => {
    const record: StructInfo = { ...large, sizeBits: 26 * 32 };
    const result = nodeContent(record, 'layout', 2, 'member_1');
    expect(result.totalRows).toBe(26);
    expect(result.segments.at(-1)?.kind).toBe('padding');
    expect(result.visibleFieldIds.has('field-0')).toBe(false);
  });

  it('has no field handles in collapsed mode', () => {
    expect(nodeContent(large, 'collapsed').visibleFieldIds.size).toBe(0);
  });

  it('combines multiple kinds with text search before pagination', () => {
    const record = mockDataset.structs.find((struct) => struct.name === 'pci_driver')!;
    const selected = nodeContent(record, 'fields', 4, '', ['pointer', 'function-pointer']);
    expect(selected.fields.map((field) => field.id)).toEqual(['name', 'id_table', 'probe', 'remove']);
    expect(selected.page).toBe(0);
    expect(selected.matchingFields).toHaveLength(4);
    expect(nodeContent(record, 'fields', 0, 'probe', ['function-pointer']).visibleFieldIds).toEqual(new Set(['probe']));
    expect(nodeContent(record, 'fields', 0, 'probe', ['pointer']).totalRows).toBe(0);
    expect(nodeContent(record, 'fields', 0, '', ['embedded']).fields.map((field) => field.id)).toEqual(['driver']);
  });

  it('matches all field kinds, including arrays of pointers classified as arrays', () => {
    const kinds = ['embedded', 'pointer', 'function-pointer', 'scalar', 'array', 'bitfield', 'union'] as const;
    const record: StructInfo = { ...large, fields: kinds.map((kind) => ({
      id: kind, name: kind, type: kind, kind,
      ...(kind === 'array' ? { relationKind: 'pointer', targetStructId: 'related' } : {}),
    })) };
    for (const kind of kinds) expect(nodeContent(record, 'fields', 0, '', [kind]).visibleFieldIds).toEqual(new Set([kind]));
    expect(nodeContent(large, 'fields', 2, '', ['pointer']).fields).toEqual([]);
  });

  it('filters layout rows without changing their offsets or the complete memory layout', () => {
    const record = mockDataset.structs.find((struct) => struct.name === 'device_driver')!;
    const original = computeMemoryLayout(record);
    const selected = nodeContent(record, 'layout', 10, 'probe', ['pointer']);
    expect(selected.segments.map((segment) => segment.field?.name)).toEqual(['name', 'bus', 'owner', 'of_match_table']);
    expect(selected.segments.map((segment) => segment.offsetBits)).toEqual([0, 64, 128, 192]);
    expect(selected.segments.some((segment) => segment.kind === 'padding')).toBe(false);
    expect(selected.visibleFieldIds).toEqual(new Set(['name', 'bus', 'owner', 'of_match_table']));
    expect(nodeContent(record, 'layout', 0, '', ['embedded']).segments).toEqual([]);
    expect(computeMemoryLayout(record)).toEqual(original);
    expect(nodeContent(record, 'layout').segments.some((segment) => segment.kind === 'padding')).toBe(true);
  });
});
