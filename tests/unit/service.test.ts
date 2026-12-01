import { expect, it, vi } from 'vitest';
import { StructService } from '../../src/StructService';
import { mockDataset } from '../../shared/mockData';

it('shares in-flight provider work across requests', async () => {
  const provider = { loadDataset: vi.fn(async () => mockDataset) };
  const service = new StructService(provider);
  const [one, two] = await Promise.all([service.loadDataset(), service.loadDataset()]);
  expect(one).toBe(two);
  expect(provider.loadDataset).toHaveBeenCalledTimes(1);
});

it('allows a failed provider request to be retried', async () => {
  const provider = { loadDataset: vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(mockDataset) };
  const service = new StructService(provider);
  await expect(service.loadDataset()).rejects.toThrow('unavailable');
  await expect(service.loadDataset()).resolves.toBe(mockDataset);
  expect(provider.loadDataset).toHaveBeenCalledTimes(2);
});
