import type { FieldKind } from '../../../shared/types';

export const fieldKindLabels: Record<FieldKind, string> = {
  embedded: '结构体', pointer: '指针', 'function-pointer': '回调', scalar: '值',
  array: '数组', bitfield: '位域', union: '联合体',
};

export const fieldKinds = Object.keys(fieldKindLabels) as FieldKind[];

export function isFieldKind(value: unknown): value is FieldKind {
  return typeof value === 'string' && Object.hasOwn(fieldKindLabels, value);
}
