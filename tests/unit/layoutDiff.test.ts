import { describe, expect, it } from 'vitest';
import { computeFieldDiff, formatHexOffset } from '../../shared/layoutDiff';
import { ReadingHistory } from '../../shared/ReadingHistory';
import { mockDataset } from '../../shared/mockData';
import type { StructField } from '../../shared/types';

const field = (name: string, offsetBits?: number, sizeBits = 32, type = 'int'): StructField =>
  ({ id: name, name, offsetBits, sizeBits, type, kind: 'scalar' });

describe('layout comparison', () => {
  it('formats byte and sub-byte offsets', () => {
    expect(formatHexOffset(0)).toBe('0x0');
    expect(formatHexOffset(128)).toBe('0x10');
    expect(formatHexOffset(35)).toBe('0x4+3b');
    expect(formatHexOffset()).toBe('Unknown');
  });

  it('identifies added, removed, shifted, resized, retyped, and unchanged fields', () => {
    const base = [field('same', 0), field('shifted', 32), field('changed', 64), field('removed', 96)];
    const compare = [{ ...field('same', 0, 32, 'my_int'), canonicalType: 'int' },
      field('shifted', 40), field('changed', 64, 16, 'short'), field('added', 96)];
    const { entries, counts } = computeFieldDiff(base, compare);
    expect(counts).toEqual({ added: 1, removed: 1, changed: 2, unchanged: 1 });
    expect(entries.map(({ kind, base, compare, changes }) => [kind, base?.name, compare?.name, changes])).toEqual([
      ['unchanged', 'same', 'same', []], ['changed', 'shifted', 'shifted', ['offset']],
      ['changed', 'changed', 'changed', ['size', 'type']], ['removed', 'removed', undefined, []],
      ['added', undefined, 'added', []],
    ]);
  });

  it('matches repeated field names by occurrence without collapsing union members', () => {
    const base = [field('duplicate', 0), field('duplicate', 0)];
    const compare = [field('duplicate', 0), field('duplicate', 8)];
    expect(computeFieldDiff(base, compare).counts).toEqual({ added: 0, removed: 0, changed: 1, unchanged: 1 });
  });

  it('ignores Clang source coordinates in unnamed type spellings', () => {
    const base = [field('data', 0, 32, 'struct record::(unnamed struct at /first/header.h:3:5)')];
    const compare = [field('data', 0, 32, 'struct record::(unnamed struct at /second/header.h:30:2)')];
    expect(computeFieldDiff(base, compare).counts).toEqual({ added: 0, removed: 0, changed: 0, unchanged: 1 });
    const renamed = [field('data', 0, 32, 'struct named')];
    expect(computeFieldDiff(base, renamed).entries[0]?.changes).toEqual(['type']);
  });
});

it('patches the current history dataset in place without replacing the visit or neighboring datasets', () => {
  let serial = 0;
  const history = new ReadingHistory('session', () => `visit-${serial++}`);
  expect(history.patchCurrentDataset(() => mockDataset)).toBeUndefined();
  const first = history.open(mockDataset);
  const next = history.openRoot('demo:device_driver')!;
  const patched = history.patchCurrentDataset((dataset) => ({ ...dataset, indexAvailable: true }))!;
  expect(patched.history.currentId).toBe(next.history.currentId);
  expect(patched.history.entries).toEqual(next.history.entries);
  expect(patched.history.revision).toBe(next.history.revision + 1);
  expect(history.patchCurrentDataset((dataset) => dataset)?.history.revision).toBe(patched.history.revision);
  expect(patched.dataset).toEqual({ ...next.dataset, indexAvailable: true });
  expect(history.navigate('back')?.dataset).toBe(first.dataset);
  expect(history.navigate('forward')?.dataset).toBe(patched.dataset);
});
