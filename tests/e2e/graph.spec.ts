import { expect, test } from '@playwright/test';

test('explores types, updates layout handles, folds relations and restores the graph', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await expect(page.locator('.react-flow__minimap-node')).toHaveCount(2);
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  await root.getByRole('button', { name: 'Expand pointer target for id_table', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 3 · Embedded: 1 · Pointer links: 2');
  await expect(page.getByRole('article', { name: 'struct pci_device_id', exact: true })).toBeVisible();

  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(driver.locator('.layout-row.is-padding')).toHaveText('33 B65 BPadding7 B');
  await expect(driver.getByText('7 B', { exact: true })).toHaveCount(2);
  await driver.getByRole('button', { name: 'Expand pointer target for owner', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 4 · Embedded: 1 · Pointer links: 3');
  await driver.getByRole('button', { name: 'Collapse fields in driver', exact: true }).click();
  await expect(driver.getByRole('tab')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Types: 4 · Embedded: 1 · Pointer links: 3');
  await expect(driver.getByRole('tab')).toHaveCount(0);
  await root.getByRole('button', { name: 'Collapse embedded member driver', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 0 · Pointer links: 1');
  await root.getByRole('button', { name: 'Expand embedded member driver', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 4 · Embedded: 1 · Pointer links: 3');
  await expect(driver.getByRole('tab')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 1 · Pointer links: 1');
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await page.getByRole('button', { name: 'Auto Layout', exact: true }).click();
  // Let the viewport's 250 ms animation settle before capturing the preview artifact.
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/struct-graph.png' });
  expect(errors).toEqual([]);
});

test('reuses shared types for cycles and self pointers', async ({ page }) => {
  await page.goto('/');
  const bus = page.getByRole('article', { name: 'struct bus_type', exact: true });
  await bus.getByRole('button', { name: 'Expand pointer target for dev_root', exact: true }).click();
  const device = page.getByRole('article', { name: 'struct device', exact: true });
  await device.getByRole('button', { name: 'Expand pointers', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 4 · Embedded: 1 · Pointer links: 6');
  await expect(page.getByRole('article', { name: 'struct device_driver', exact: true })).toHaveCount(1);
  await device.getByRole('button', { name: 'Collapse branches', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 3 · Embedded: 1 · Pointer links: 2');
});

test('works in a narrow panel and supports dragging and zooming', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto('/');
  await page.getByLabel('Focus an expanded structure').selectOption('demo:pci_driver');
  const node = page.locator('.react-flow__node').filter({ has: page.getByRole('article', { name: 'struct pci_driver', exact: true }) });
  const before = await node.getAttribute('style');
  const header = node.locator('.node-header');
  await header.hover();
  const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + 72, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => node.getAttribute('style')).not.toBe(before);
  const viewport = page.locator('.react-flow__viewport');
  const transform = await viewport.getAttribute('style');
  await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
  await expect.poll(async () => viewport.getAttribute('style')).not.toBe(transform);
  await expect(page.locator('.toolbar-actions').getByRole('button', { name: 'Fit View', exact: true })).toBeVisible();
});

test('filters kinds independently in each node, preserves relationships and restores selections', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /couldn't create edge|source handle id/i.test(message.text())) errors.push(message.text());
  });
  await page.goto('/');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  const driver = page.getByRole('region', { name: 'Embedded member driver: struct device_driver', exact: true });
  const rootFilter = root.getByRole('group', { name: 'pci_driver field type filters', exact: true });
  const driverFilter = driver.getByRole('group', { name: 'driver field type filters', exact: true });

  await rootFilter.getByRole('button', { name: 'Pointers', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(2);
  await expect(driver).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Types: 1 · Embedded: 0 · Pointer links: 0');
  await root.getByRole('button', { name: 'Expand pointers', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 0 · Pointer links: 1');
  await rootFilter.getByRole('button', { name: 'Callbacks', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(4);
  await rootFilter.getByRole('button', { name: 'Pointers', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(2);
  await expect(root.locator('.kind-function-pointer')).toHaveCount(2);

  await rootFilter.getByRole('button', { name: 'All', exact: true }).click();
  await rootFilter.getByRole('button', { name: 'Values', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(0);
  await expect(root.getByText('No matching fields.', { exact: true })).toBeVisible();
  await expect(root.getByRole('button', { name: 'Expand embedded', exact: true })).toBeDisabled();
  await expect(page.getByRole('status')).toHaveText('Types: 2 · Embedded: 0 · Pointer links: 1');
  await rootFilter.getByRole('button', { name: 'All', exact: true }).click();
  await rootFilter.getByRole('button', { name: 'Structs', exact: true }).click();
  await expect(root.locator(':scope > .record-content > .field-list > .field-row')).toHaveCount(1);

  await driver.getByText('Filter members', { exact: true }).click();
  await driverFilter.getByRole('button', { name: 'Callbacks', exact: true }).click();
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(driver.locator('.layout-row')).toHaveCount(1);
  await expect(driver.locator('.layout-member')).toHaveText('probe');
  await expect(driver.locator('.memory-strip > span')).toHaveCount(7);
  await expect(driver.locator('.padding-total code')).toHaveText('7 B');
  await expect(rootFilter.getByRole('button', { name: 'Structs', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(rootFilter.getByRole('button', { name: 'Structs', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(driverFilter.getByRole('button', { name: 'Callbacks', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(driver.locator('.layout-row')).toHaveCount(1);
  await expect(page.getByRole('status')).toHaveText('Types: 3 · Embedded: 1 · Pointer links: 2');
  await driverFilter.getByRole('button', { name: 'All', exact: true }).click();
  await expect(driver.locator('.layout-row')).toHaveCount(7);
  expect(errors).toEqual([]);
});
