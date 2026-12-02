import { describe, expect, it } from 'vitest';
import { computeMemoryLayout, formatBits } from '../../shared/layout';
import { mockDataset } from '../../shared/mockData';
import type { StructInfo } from '../../shared/types';

const base: StructInfo = { id: 'test', name: 'test', layoutSource: 'mock', fields: [] };

describe('memory layout', () => {
  it('shows the seven-byte internal padding in the device_driver fixture', () => {
    const struct = mockDataset.structs.find((item) => item.name === 'device_driver')!;
    const layout = computeMemoryLayout(struct);
    expect(layout.paddingBits).toBe(56);
    expect(layout.segments.find((item) => item.kind === 'padding')).toMatchObject({ offsetBits: 264, sizeBits: 56 });
  });

  it('does not infer padding if a field offset is unknown', () => {
    const layout = computeMemoryLayout({ ...base, sizeBits: 64, fields: [{ id: 'x', name: 'x', type: 'int', kind: 'scalar', sizeBits: 32 }] });
    expect(layout).toEqual({ segments: [], complete: false });
  });

  it('keeps bitfield precision and accounts for trailing padding', () => {
    const layout = computeMemoryLayout({ ...base, sizeBits: 32, fields: [
      { id: 'x', name: 'x', type: 'unsigned : 3', kind: 'bitfield', offsetBits: 0, sizeBits: 3 },
      { id: 'y', name: 'y', type: 'unsigned : 5', kind: 'bitfield', offsetBits: 3, sizeBits: 5 },
    ] });
    expect(layout.paddingBits).toBe(24);
    expect(layout.segments[1]?.offsetBits).toBe(3);
    expect(formatBits(3)).toBe('3 bit');
    expect(formatBits(undefined)).toBe('unknown');
  });

  it('does not double-count overlapping union members', () => {
    const layout = computeMemoryLayout({ ...base, recordKind: 'union', sizeBits: 64, fields: [
      { id: 'x', name: 'x', type: 'long', kind: 'scalar', offsetBits: 0, sizeBits: 64 },
      { id: 'y', name: 'y', type: 'int', kind: 'scalar', offsetBits: 0, sizeBits: 32 },
    ] });
    expect(layout.paddingBits).toBe(0);
    expect(layout.segments).toHaveLength(2);
  });

  it('rejects layouts where fields extend past the record size', () => {
    expect(computeMemoryLayout({ ...base, sizeBits: 8, fields: [
      { id: 'x', name: 'x', type: 'long', kind: 'scalar', offsetBits: 0, sizeBits: 64 },
    ] }).complete).toBe(false);
  });

  it('has internally consistent mock records, pointers and embedded sizes', () => {
    for (const struct of mockDataset.structs) {
      expect(computeMemoryLayout(struct).complete).toBe(true);
      for (const field of struct.fields) {
        if (field.kind === 'pointer' || field.kind === 'function-pointer') expect(field.sizeBits).toBe(64);
        if (field.kind === 'embedded') expect(field.sizeBits).toBe(mockDataset.structs.find((item) => item.id === field.targetStructId)?.sizeBits);
      }
    }
  });
});
