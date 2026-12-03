import { expect, test, type Page } from '@playwright/test';
import { embeddedDataset } from '../fixtures/embeddedDataset';
import type { StructDataset } from '../../shared/types';
import { createGraphState, embeddedOccurrenceId } from '../../webview/src/graph/model';

async function openFixture(page: Page, dataset: StructDataset = embeddedDataset, positions?: Record<string, { x: number; y: number }>) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' || /couldn't create edge|source handle id/i.test(message.text())) errors.push(message.text()); });
  const saved = positions ? { version: 2, sessionId: 'inline-fixture', entries: { entry: { ...createGraphState(dataset), positions } } } : undefined;
  await page.addInitScript(({ dataset, saved }) => {
    const history = { sessionId: 'inline-fixture', revision: 1, index: 0, currentId: 'entry', entries: [{ id: 'entry', rootId: dataset.rootId,
      name: dataset.structs.find((record) => record.id === dataset.rootId)!.name, architecture: dataset.architecture, mode: 'mock' }] };
    (window as any).__exports = [];
    (window as any).__sourceJumps = [];
    window.acquireVsCodeApi = () => ({
      getState: () => JSON.parse(sessionStorage.getItem('inline-state') ?? 'null') ?? saved,
      setState: (state) => { sessionStorage.setItem('inline-state', JSON.stringify(state)); },
      postMessage: (message: any) => {
        if (message.type === 'loadDataset') setTimeout(() => window.postMessage({ type: 'dataset', requestId: message.requestId, dataset, history }, '*'), 0);
        if (message.type === 'requestExport') setTimeout(() => window.postMessage({ type: 'exportRequested', entryId: 'entry', exportId: 'export', format: 'svg' }, '*'), 0);
        if (message.type === 'saveExport') (window as any).__exports.push(message);
        if (message.type === 'openSource') (window as any).__sourceJumps.push(message);
      },
    });
  }, { dataset, saved });
  await page.goto('/');
  await expect(page.getByRole('article', { name: `struct ${dataset.structs.find((record) => record.id === dataset.rootId)!.name}`, exact: true })).toBeVisible();
  return errors;
}

test('expands duplicate members independently, shares pointer targets and restores hidden branches and filters', async ({ page }) => {
  const errors = await openFixture(page);
  const root = page.getByRole('article', { name: 'struct parent', exact: true });
  const left = page.getByRole('region', { name: 'Embedded member left: struct leaf', exact: true });
  const right = page.getByRole('region', { name: 'Embedded member right: struct leaf', exact: true });
  await root.getByRole('button', { name: 'Expand embedded member left', exact: true }).click();
  await root.getByRole('button', { name: 'Expand embedded member right', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await page.getByLabel('Focus an expanded structure').selectOption(embeddedOccurrenceId('parent', 'left'));
  await left.getByRole('button', { name: 'Expand pointer target for next', exact: true }).click();
  await right.getByRole('button', { name: 'Expand pointer target for next', exact: true }).click();
  await expect(page.getByRole('article', { name: 'struct leaf', exact: true })).toHaveCount(1);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 2 · Pointer links: 2');
  await right.getByRole('tab', { name: 'Memory Layout', exact: true }).click();
  await expect(right.locator('.layout-row').filter({ hasText: 'next' }).locator('.offset')).toHaveText('8 B');
  await expect(right.locator('.layout-row').filter({ hasText: 'next' }).locator('.root-offset')).toHaveText('24 B');
  await expect(left.getByRole('tab', { name: /^Fields/ })).toHaveAttribute('aria-selected', 'true');
  await root.getByRole('button', { name: 'Collapse embedded member left', exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.getByRole('article', { name: 'struct leaf', exact: true })).toHaveCount(1);
  await root.getByRole('button', { name: 'Expand embedded member left', exact: true }).click();
  await expect(left.getByRole('button', { name: 'Collapse pointer target for next' })).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await root.getByRole('group', { name: 'parent field type filters', exact: true }).getByRole('button', { name: 'Pointers', exact: true }).click();
  await expect(left).toHaveCount(0); await expect(right).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.reload();
  await root.getByRole('group', { name: 'parent field type filters', exact: true }).getByRole('button', { name: 'All', exact: true }).click();
  await expect(right.getByRole('tab', { name: 'Memory Layout' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await page.getByRole('button', { name: 'Export Image', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__exports.length)).toBe(1);
  const image = await page.evaluate(() => (window as any).__exports[0].data as string);
  expect(image.match(/marker-end=/g)).toHaveLength(2);
  expect(image).toContain('left: leaf'); expect(image).toContain('right: leaf');
  expect(image).toContain('Local 8 B · Root 24 B · Size 8 B');
  expect(errors).toEqual([]);
});

test('expands arrays as templates and unions as overlapping storage without following pointers in bulk', async ({ page }) => {
  const errors = await openFixture(page);
  const root = page.getByRole('article', { name: 'struct parent', exact: true });
  await root.getByRole('button', { name: 'Expand embedded', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 5 · Pointer links: 0');
  const items = page.getByRole('region', { name: 'Embedded member items: struct leaf', exact: true });
  await expect(items).toContainText('Record element template · 2 elements');
  const tail = page.getByRole('region', { name: 'Embedded member tail: struct leaf', exact: true });
  await expect(tail).toContainText('flexible count unknown');
  await page.getByLabel('Focus an expanded structure').selectOption(embeddedOccurrenceId('parent', 'choice'));
  const choice = page.getByRole('region', { name: 'Embedded member choice: union choice', exact: true });
  await choice.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(choice.locator('.layout-row .offset')).toHaveText(['0 B', '0 B']);
  await expect(choice.locator('.padding-total code')).toHaveText('0 B');
  await expect(root.locator(':scope > .node-meta > span').first()).toHaveText('96 B');
  await page.getByLabel('Focus an expanded structure').selectOption('parent');
  await root.locator(':scope > .record-content > .node-footer').getByRole('button', { name: 'Expand pointers', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 5 · Pointer links: 2');
  await expect(page.getByText('pointers · Pointer', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('moves overlapping cards after inline growth and keeps the expanded card in place', async ({ page }) => {
  const dataset: StructDataset = { id: 'resize-fixture', title: 'Resize', description: '', architecture: 'fixture', rootId: 'root', initialRelations: [{ structId: 'root', fieldId: 'first' }, { structId: 'root', fieldId: 'second' }], structs: [
    { id: 'root', name: 'root', layoutSource: 'mock', fields: [{ id: 'first', name: 'first', type: 'struct first *', kind: 'pointer', targetStructId: 'first' }, { id: 'second', name: 'second', type: 'struct second *', kind: 'pointer', targetStructId: 'second' }] },
    { id: 'first', name: 'first', layoutSource: 'mock', fields: [{ id: 'body', name: 'body', type: 'struct body', kind: 'embedded', targetStructId: 'body' }] },
    { id: 'second', name: 'second', layoutSource: 'mock', fields: [{ id: 'value', name: 'value', type: 'int', kind: 'scalar' }] },
    { id: 'body', name: 'body', layoutSource: 'mock', fields: Array.from({ length: 25 }, (_, i) => ({ id: `value${i}`, name: `value${i}`, type: 'int', kind: 'scalar' as const })) },
  ] };
  const errors = await openFixture(page, dataset, { root: { x: 0, y: 0 }, first: { x: 500, y: 0 }, second: { x: 500, y: 400 } });
  await page.waitForTimeout(350);
  const first = page.locator('.react-flow__node[data-id="first"]'), second = page.locator('.react-flow__node[data-id="second"]');
  const original = await first.evaluate((element) => (element as HTMLElement).style.transform);
  const before = await second.evaluate((element) => (element as HTMLElement).style.transform);
  await first.getByRole('button', { name: 'Expand embedded member body', exact: true }).click();
  await expect.poll(() => second.evaluate((element) => (element as HTMLElement).style.transform)).not.toBe(before);
  expect(await first.evaluate((element) => (element as HTMLElement).style.transform)).toBe(original);
  const a = (await first.boundingBox())!, b = (await second.boundingBox())!;
  expect(b.y).toBeGreaterThan(a.y + a.height);
  const body = page.getByRole('region', { name: 'Embedded member body: struct body', exact: true });
  await page.getByLabel('Focus an expanded structure').selectOption(embeddedOccurrenceId('first', 'body'));
  await body.getByRole('button', { name: 'body next page', exact: true }).click();
  await expect(body.getByRole('navigation')).toContainText('2 / 3');
  await first.getByRole('button', { name: 'Collapse embedded member body', exact: true }).click();
  await first.getByRole('button', { name: 'Expand embedded member body', exact: true }).click();
  await expect(body.getByRole('navigation')).toContainText('2 / 3');
  expect(errors).toEqual([]);
});

test('preserves deliberately overlapping saved positions on the first measurement', async ({ page }) => {
  const dataset = structuredClone(embeddedDataset);
  dataset.initialRelations = [{ structId: 'parent', fieldId: 'ptr' }];
  const positions = { parent: { x: 10, y: 20 }, leaf: { x: 80, y: 80 } };
  const errors = await openFixture(page, dataset, positions);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await page.waitForTimeout(300);
  const restored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('inline-state')!).entries.entry.positions);
  expect(restored).toEqual(positions);
  expect(errors).toEqual([]);
});
