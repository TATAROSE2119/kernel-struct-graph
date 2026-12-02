import type { StructField, StructInfo } from './types';

export interface LayoutSegment {
  id: string;
  kind: 'field' | 'padding';
  offsetBits: number;
  sizeBits: number;
  field?: StructField;
}

export interface MemoryLayout {
  segments: LayoutSegment[];
  paddingBits?: number;
  complete: boolean;
}

export function formatBits(bits: number | undefined): string {
  if (bits === undefined || !Number.isSafeInteger(bits) || bits < 0) return 'unknown';
  return bits % 8 === 0 ? `${bits / 8} B` : `${bits} bit`;
}

export function computeMemoryLayout(struct: StructInfo): MemoryLayout {
  // Never infer padding from declarations or a partially known layout.
  const complete = struct.sizeBits !== undefined && Number.isSafeInteger(struct.sizeBits) && struct.sizeBits >= 0 && struct.fields.every(
    (field) => field.offsetBits !== undefined && Number.isSafeInteger(field.offsetBits) && field.offsetBits >= 0 && field.sizeBits !== undefined && Number.isSafeInteger(field.sizeBits) && field.sizeBits >= 0 && field.offsetBits + field.sizeBits <= struct.sizeBits!,
  );
  if (!complete) return { segments: [], complete: false };

  const segments: LayoutSegment[] = [];
  const fields = [...struct.fields].sort((a, b) => a.offsetBits! - b.offsetBits!);
  let cursor = 0;
  let paddingBits = 0;
  for (const field of fields) {
    const offset = field.offsetBits!;
    if (offset > cursor) {
      const gap = offset - cursor;
      segments.push({ id: `padding-${cursor}`, kind: 'padding', offsetBits: cursor, sizeBits: gap });
      paddingBits += gap;
    }
    segments.push({ id: field.id, kind: 'field', offsetBits: offset, sizeBits: field.sizeBits!, field });
    // Union members can overlap. Count only the union of occupied ranges.
    cursor = Math.max(cursor, offset + field.sizeBits!);
  }
  if (struct.sizeBits! > cursor) {
    const gap = struct.sizeBits! - cursor;
    segments.push({ id: `padding-${cursor}`, kind: 'padding', offsetBits: cursor, sizeBits: gap });
    paddingBits += gap;
  }
  return { segments, complete: true, paddingBits };
}
