import { expect, test } from '@playwright/test';

test('explores types, updates layout handles, folds relations and restores the graph', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('3 个类型 · 2 条关系');
  await expect(page.locator('.react-flow__minimap-node')).toHaveCount(3);
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  const driver = page.getByRole('article', { name: 'struct device_driver', exact: true });
  await root.getByRole('button', { name: '展开 id_table 的关联类型', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 3 条关系');
  await expect(page.getByRole('article', { name: 'struct pci_device_id', exact: true })).toBeVisible();

  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(driver.locator('.layout-row.is-padding')).toHaveText('33 BPadding7 B');
  await expect(driver.getByText('7 B', { exact: true })).toHaveCount(2);
  await driver.getByRole('button', { name: '展开 owner 的关联类型', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('5 个类型 · 4 条关系');
  await page.getByRole('button', { name: '折叠 device_driver 字段', exact: true }).click();
  await expect(driver.getByRole('tab')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('5 个类型 · 4 条关系');
  await expect(driver.getByRole('tab')).toHaveCount(0);
  await root.getByRole('button', { name: '收起 driver 的关联类型', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('2 个类型 · 1 条关系');
  await page.getByRole('button', { name: '重置', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('3 个类型 · 2 条关系');
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await page.getByRole('button', { name: '自动布局', exact: true }).click();
  // Let the viewport's 250 ms animation settle before capturing the preview artifact.
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'artifacts/struct-graph.png' });
  expect(errors).toEqual([]);
});

test('reuses shared types for cycles and self pointers', async ({ page }) => {
  await page.goto('/');
  const bus = page.getByRole('article', { name: 'struct bus_type', exact: true });
  await bus.getByRole('button', { name: '展开 dev_root 的关联类型', exact: true }).click();
  const device = page.getByRole('article', { name: 'struct device', exact: true });
  await device.getByRole('button', { name: '展开一层' }).click();
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 6 条关系');
  await expect(page.getByRole('article', { name: 'struct device_driver', exact: true })).toHaveCount(1);
  await device.getByRole('button', { name: '收起关系', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 3 条关系');
});

test('works in a narrow panel and supports dragging and zooming', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto('/');
  await page.getByLabel('定位已展开的结构体').selectOption('demo:pci_driver');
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
  await expect(page.getByRole('button', { name: '适应画布', exact: true })).toBeVisible();
});

test('filters kinds independently in each node, preserves relationships and restores selections', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /couldn't create edge|source handle id/i.test(message.text())) errors.push(message.text());
  });
  await page.goto('/');
  const root = page.getByRole('article', { name: 'struct pci_driver', exact: true });
  const driver = page.getByRole('article', { name: 'struct device_driver', exact: true });
  const rootFilter = root.getByRole('group', { name: 'pci_driver 字段类型筛选', exact: true });
  const driverFilter = driver.getByRole('group', { name: 'device_driver 字段类型筛选', exact: true });

  await rootFilter.getByRole('button', { name: '指针', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(2);
  await expect(driver.locator('.field-row')).toHaveCount(6);
  await expect(root.locator('.hidden-relations')).toContainText('1 条关系');
  await root.getByRole('button', { name: '展开一层' }).click();
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 3 条关系');
  await expect(page.getByRole('article', { name: 'struct device_driver', exact: true })).toBeVisible();
  await rootFilter.getByRole('button', { name: '回调', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(4);
  await rootFilter.getByRole('button', { name: '指针', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(2);
  await expect(root.locator('.kind-function-pointer')).toHaveCount(2);

  await rootFilter.getByRole('button', { name: '全部', exact: true }).click();
  await rootFilter.getByRole('button', { name: '值', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(0);
  await expect(root.getByText('没有匹配的字段。可选择其他类型或点击“全部”。', { exact: true })).toBeVisible();
  await expect(root.getByRole('button', { name: '展开一层' })).toBeDisabled();
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 3 条关系');
  await rootFilter.getByRole('button', { name: '全部', exact: true }).click();
  await rootFilter.getByRole('button', { name: '结构体', exact: true }).click();
  await expect(root.locator('.field-row')).toHaveCount(1);

  await driverFilter.getByRole('button', { name: '回调', exact: true }).click();
  await driver.getByRole('tab', { name: 'Memory Layout' }).click();
  await expect(driver.locator('.layout-row')).toHaveCount(1);
  await expect(driver.locator('.layout-member')).toHaveText('probe');
  await expect(driver.locator('.memory-strip > span')).toHaveCount(7);
  await expect(driver.locator('.padding-total code')).toHaveText('7 B');
  await expect(rootFilter.getByRole('button', { name: '结构体', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(rootFilter.getByRole('button', { name: '结构体', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(driverFilter.getByRole('button', { name: '回调', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(driver.locator('.layout-row')).toHaveCount(1);
  await expect(page.getByRole('status')).toHaveText('4 个类型 · 3 条关系');
  await driverFilter.getByRole('button', { name: '全部', exact: true }).click();
  await expect(driver.locator('.layout-row')).toHaveCount(7);
  expect(errors).toEqual([]);
});
