import type { StructDataset, StructInfo } from './types';

// Deliberately simplified fixtures, NOT layouts from any Linux kernel build.
// The sizes are internally consistent with this illustrative 64-bit model.
const structs: StructInfo[] = [
  {
    id: 'demo:pci_driver', name: 'pci_driver', sizeBits: 640, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'name', name: 'name', type: 'const char *', kind: 'pointer', offsetBits: 0, sizeBits: 64 },
      { id: 'id_table', name: 'id_table', type: 'const struct pci_device_id *', kind: 'pointer', offsetBits: 64, sizeBits: 64, targetStructId: 'demo:pci_device_id' },
      { id: 'probe', name: 'probe', type: 'int (*)(struct pci_dev *, const struct pci_device_id *)', kind: 'function-pointer', offsetBits: 128, sizeBits: 64 },
      { id: 'remove', name: 'remove', type: 'void (*)(struct pci_dev *)', kind: 'function-pointer', offsetBits: 192, sizeBits: 64 },
      { id: 'driver', name: 'driver', type: 'struct device_driver', kind: 'embedded', offsetBits: 256, sizeBits: 384, targetStructId: 'demo:device_driver' },
    ],
  },
  {
    id: 'demo:device_driver', name: 'device_driver', sizeBits: 384, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'name', name: 'name', type: 'const char *', kind: 'pointer', offsetBits: 0, sizeBits: 64 },
      { id: 'bus', name: 'bus', type: 'const struct bus_type *', kind: 'pointer', offsetBits: 64, sizeBits: 64, targetStructId: 'demo:bus_type' },
      { id: 'owner', name: 'owner', type: 'struct module *', kind: 'pointer', offsetBits: 128, sizeBits: 64, targetStructId: 'demo:module' },
      { id: 'of_match_table', name: 'of_match_table', type: 'const struct of_device_id *', kind: 'pointer', offsetBits: 192, sizeBits: 64, targetStructId: 'demo:of_device_id' },
      { id: 'suppress_bind_attrs', name: 'suppress_bind_attrs', type: 'bool', kind: 'scalar', offsetBits: 256, sizeBits: 8 },
      { id: 'probe', name: 'probe', type: 'int (*)(struct device *)', kind: 'function-pointer', offsetBits: 320, sizeBits: 64 },
    ],
  },
  {
    id: 'demo:bus_type', name: 'bus_type', sizeBits: 320, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'name', name: 'name', type: 'const char *', kind: 'pointer', offsetBits: 0, sizeBits: 64 },
      { id: 'dev_root', name: 'dev_root', type: 'struct device *', kind: 'pointer', offsetBits: 64, sizeBits: 64, targetStructId: 'demo:device' },
      { id: 'match', name: 'match', type: 'int (*)(struct device *, struct device_driver *)', kind: 'function-pointer', offsetBits: 128, sizeBits: 64 },
      { id: 'probe', name: 'probe', type: 'int (*)(struct device *)', kind: 'function-pointer', offsetBits: 192, sizeBits: 64 },
      { id: 'remove', name: 'remove', type: 'void (*)(struct device *)', kind: 'function-pointer', offsetBits: 256, sizeBits: 64 },
    ],
  },
  {
    id: 'demo:pci_device_id', name: 'pci_device_id', sizeBits: 256, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'vendor', name: 'vendor', type: '__u32', kind: 'scalar', offsetBits: 0, sizeBits: 32 },
      { id: 'device', name: 'device', type: '__u32', kind: 'scalar', offsetBits: 32, sizeBits: 32 },
      { id: 'subvendor', name: 'subvendor', type: '__u32', kind: 'scalar', offsetBits: 64, sizeBits: 32 },
      { id: 'subdevice', name: 'subdevice', type: '__u32', kind: 'scalar', offsetBits: 96, sizeBits: 32 },
      { id: 'class', name: 'class', type: '__u32', kind: 'scalar', offsetBits: 128, sizeBits: 32 },
      { id: 'class_mask', name: 'class_mask', type: '__u32', kind: 'scalar', offsetBits: 160, sizeBits: 32 },
      { id: 'driver_data', name: 'driver_data', type: 'kernel_ulong_t', kind: 'scalar', offsetBits: 192, sizeBits: 64 },
    ],
  },
  {
    id: 'demo:module', name: 'module', sizeBits: 256, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'state', name: 'state', type: 'enum module_state', kind: 'scalar', offsetBits: 0, sizeBits: 32 },
      { id: 'name', name: 'name', type: 'char[16]', kind: 'array', offsetBits: 32, sizeBits: 128 },
      { id: 'init', name: 'init', type: 'int (*)(void)', kind: 'function-pointer', offsetBits: 192, sizeBits: 64 },
    ],
  },
  {
    id: 'demo:of_device_id', name: 'of_device_id', sizeBits: 192, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'compatible', name: 'compatible', type: 'char[16]', kind: 'array', offsetBits: 0, sizeBits: 128 },
      { id: 'data', name: 'data', type: 'const void *', kind: 'pointer', offsetBits: 128, sizeBits: 64 },
    ],
  },
  {
    id: 'demo:device', name: 'device', sizeBits: 256, alignBits: 64, layoutSource: 'mock',
    fields: [
      { id: 'parent', name: 'parent', type: 'struct device *', kind: 'pointer', offsetBits: 0, sizeBits: 64, targetStructId: 'demo:device' },
      { id: 'bus', name: 'bus', type: 'const struct bus_type *', kind: 'pointer', offsetBits: 64, sizeBits: 64, targetStructId: 'demo:bus_type' },
      { id: 'driver', name: 'driver', type: 'struct device_driver *', kind: 'pointer', offsetBits: 128, sizeBits: 64, targetStructId: 'demo:device_driver' },
      { id: 'release', name: 'release', type: 'void (*)(struct device *)', kind: 'function-pointer', offsetBits: 192, sizeBits: 64 },
    ],
  },
];

export const mockDataset: StructDataset = {
  dataSource: 'mock',
  id: 'linux-driver-demo-v1',
  title: 'PCI Driver Model',
  description: 'Simplified demo data, not actual Linux kernel layouts. Click related fields to explore type relationships.',
  architecture: '64-bit · demo ABI',
  rootId: 'demo:pci_driver',
  structs,
  initialRelations: [
    { structId: 'demo:pci_driver', fieldId: 'driver' },
    { structId: 'demo:device_driver', fieldId: 'bus' },
  ],
};
