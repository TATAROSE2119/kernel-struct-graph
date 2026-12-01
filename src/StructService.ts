import { mockDataset } from '../shared/mockData';
import type { StructDataset } from '../shared/types';

export interface StructProvider {
  loadDataset(): Promise<StructDataset>;
}

export class MockStructProvider implements StructProvider {
  async loadDataset(): Promise<StructDataset> {
    return mockDataset;
  }
}

// Replace the provider with a Clang-backed provider in the next stage.
// Cache promises as well as results, so concurrent requests share the same work.
export class StructService {
  private cachedDataset?: Promise<StructDataset>;

  constructor(private readonly provider: StructProvider = new MockStructProvider()) {}

  loadDataset(): Promise<StructDataset> {
    if (!this.cachedDataset) {
      this.cachedDataset = this.provider.loadDataset().catch((error: unknown) => {
        this.cachedDataset = undefined;
        throw error;
      });
    }
    return this.cachedDataset;
  }
}
