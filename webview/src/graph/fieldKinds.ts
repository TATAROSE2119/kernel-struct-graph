import type { FieldKind } from '../../../shared/types';

export const fieldKindLabels: Record<FieldKind, string> = {
  embedded: 'Structs', pointer: 'Pointers', 'function-pointer': 'Callbacks', scalar: 'Values',
  array: 'Arrays', bitfield: 'Bitfields', union: 'Unions',
};

export const fieldKinds = Object.keys(fieldKindLabels) as FieldKind[];

export function isFieldKind(value: unknown): value is FieldKind {
  return typeof value === 'string' && Object.hasOwn(fieldKindLabels, value);
}
