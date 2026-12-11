import type { StructField } from './types';

export type FieldChange = 'offset' | 'size' | 'type';
export interface FieldDiffEntry {
  kind: 'added' | 'removed' | 'changed' | 'unchanged';
  base?: StructField;
  compare?: StructField;
  changes: FieldChange[];
}

export function formatHexOffset(bits?: number): string {
  if (bits === undefined) return 'Unknown';
  const byteOffset = Math.floor(bits / 8);
  return `0x${byteOffset.toString(16)}${bits % 8 ? `+${bits % 8}b` : ''}`;
}

function canonicalFieldType(field: StructField): string {
  // Clang includes declaration coordinates in unnamed type spellings.
  return (field.canonicalType || field.type).replace(/(\((?:anonymous|unnamed)[^()]*?) at [^\n]*?:\d+:\d+\)/g, '$1)');
}

export function computeFieldDiff(baseFields: readonly StructField[], compareFields: readonly StructField[]) {
  const entries: FieldDiffEntry[] = [];
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  const compareByName = new Map<string, number[]>();
  compareFields.forEach((field, index) => {
    const matches = compareByName.get(field.name) ?? [];
    matches.push(index);
    compareByName.set(field.name, matches);
  });
  const matched = new Set<number>();
  for (const base of baseFields) {
    const index = compareByName.get(base.name)?.shift();
    if (index === undefined) {
      entries.push({ kind: 'removed', base, changes: [] });
      counts.removed++;
      continue;
    }
    matched.add(index);
    const compare = compareFields[index]!;
    const changes: FieldChange[] = [];
    if (base.offsetBits !== compare.offsetBits) changes.push('offset');
    if (base.sizeBits !== compare.sizeBits) changes.push('size');
    if (canonicalFieldType(base) !== canonicalFieldType(compare)) changes.push('type');
    const kind = changes.length ? 'changed' : 'unchanged';
    entries.push({ kind, base, compare, changes });
    counts[kind]++;
  }
  compareFields.forEach((compare, index) => {
    if (matched.has(index)) return;
    entries.push({ kind: 'added', compare, changes: [] });
    counts.added++;
  });
  return { entries, counts };
}
