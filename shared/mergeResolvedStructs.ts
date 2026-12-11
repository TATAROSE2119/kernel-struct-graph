import type { StructDataset, StructInfo } from './types';

export function mergeResolvedStructs(dataset: StructDataset, struct: StructInfo, extraStructs: StructInfo[] = []): StructDataset {
  const records = new Map(dataset.structs.map((record) => [record.id, record]));
  for (const extra of extraStructs) {
    // Retain a pointer target that the user has already resolved on this graph.
    if (!records.get(extra.id)?.resolvedOrigin) records.set(extra.id, extra);
  }
  records.set(struct.id, struct);
  return { ...dataset, indexAvailable: true, structs: [...records.values()] };
}
