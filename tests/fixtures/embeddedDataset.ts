import type { StructDataset } from '../../shared/types';

export const embeddedDataset: StructDataset = {
  id: 'inline-record-fixture', title: 'Embedded records', description: 'Type layout fixture', architecture: '64-bit fixture', dataSource: 'mock',
  rootId: 'parent', initialRelations: [], structs: [
    { id: 'parent', name: 'parent', recordKind: 'struct', sizeBits: 768, alignBits: 64, layoutSource: 'mock', fields: [
      { id: 'left', name: 'left', type: 'struct leaf', kind: 'embedded', relationKind: 'embedded', targetStructId: 'leaf', offsetBits: 0, sizeBits: 128 },
      { id: 'right', name: 'right', type: 'struct leaf', kind: 'embedded', relationKind: 'embedded', targetStructId: 'leaf', offsetBits: 128, sizeBits: 128 },
      { id: 'ptr', name: 'ptr', type: 'struct leaf *', kind: 'pointer', relationKind: 'pointer', targetStructId: 'leaf', pointerDepth: 1, offsetBits: 256, sizeBits: 64 },
      { id: 'items', name: 'items', type: 'struct leaf[2]', kind: 'array', relationKind: 'embedded', targetStructId: 'leaf', arrayLength: 2, elementSizeBits: 128, offsetBits: 320, sizeBits: 256 },
      { id: 'pointers', name: 'pointers', type: 'struct leaf *[2]', kind: 'array', relationKind: 'pointer', targetStructId: 'leaf', pointerDepth: 1, arrayLength: 2, elementSizeBits: 64, offsetBits: 576, sizeBits: 128 },
      { id: 'choice', name: 'choice', type: 'union choice', kind: 'union', relationKind: 'embedded', targetStructId: 'choice', offsetBits: 704, sizeBits: 64 },
      { id: 'tail', name: 'tail', type: 'struct leaf[]', kind: 'array', relationKind: 'embedded', targetStructId: 'leaf', flexibleArray: true, elementSizeBits: 128, offsetBits: 768, sizeBits: 0 },
    ] },
    { id: 'leaf', name: 'leaf', recordKind: 'struct', sizeBits: 128, alignBits: 64, layoutSource: 'mock', fields: [
      { id: 'value', name: 'value', type: 'int', kind: 'scalar', offsetBits: 0, sizeBits: 32 },
      { id: 'next', name: 'next', type: 'struct leaf *', kind: 'pointer', relationKind: 'pointer', targetStructId: 'leaf', pointerDepth: 1, offsetBits: 64, sizeBits: 64 },
    ] },
    { id: 'choice', name: 'choice', recordKind: 'union', sizeBits: 64, alignBits: 64, layoutSource: 'mock', fields: [
      { id: 'number', name: 'number', type: 'long', kind: 'scalar', offsetBits: 0, sizeBits: 64 },
      { id: 'bytes', name: 'bytes', type: 'char[4]', kind: 'array', arrayLength: 4, elementSizeBits: 8, offsetBits: 0, sizeBits: 32 },
    ] },
  ],
};
