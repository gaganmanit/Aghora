import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 15000 });
test('supplier preview reconciles three due groups, bill detail and Back without saving a preference', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires disposable fictional records');
  const { request, photo, today } = await localCompany(page, baseURL);
  const tag = randomUUID().slice(0, 7).toUpperCase();
  const project = await request('projects', {
    code: 'SR-' + tag,
    name: 'Example residence ' + tag,
    type: 'turnkey',
    siteAddress: 'Example address',
    stateCode: '23',
  });
  const accountId = (await request<{ id: string; code: string }[]>('accounts')).find((a) => a.code === '5100')!.id;
  const supplier = await request('parties', { type: 'vendor', name: 'Example stone supplier ' + tag, stateCode: '23', creditDays: 2 });
  const ids: string[] = [];
  for (const days of [3, 2, 0]) {
    const billDate = new Date(Date.parse(today + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10);
    const bill = await request('purchase-bills', {
      partyId: supplier.id,
      billNo: 'STONE-' + tag + '-' + days,
      billDate,
      projectId: project.id,
      placeOfSupply: '23',
      lines: [{ description: 'Example stone', qty: '1', unit: 'lot', accountId, ratePaise: (days + 1) * 200000, gstBps: 0 }],
    });
    await photo('purchase_bill', bill.id);
    for (const action of ['submit', 'verify', 'approve']) await request('purchase-bills/' + bill.id + '/' + action, {});
    ids.push(bill.id);
  }
  const before = await request('dashboard/design');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  const card = page.getByRole('listitem', { name: 'Supplier review design' });
  const preview = card.getByRole('img', { name: 'Supplier review dashboard preview' });
  await preview.scrollIntoViewIfNeeded();
  await expect.poll(() => preview.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await card.getByRole('link', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { name: 'Supplier review', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Bill project' }).selectOption(project.id);
  await expect(page.getByRole('button', { name: 'All bills 3' })).toContainText('₹16,000.00');
  for (const [name, value] of [
    ['Overdue 1', '₹8,000.00'],
    ['Due today 1', '₹6,000.00'],
    ['Upcoming 1', '₹2,000.00'],
  ] as const)
    await expect(page.getByRole('button', { name })).toContainText(value);
  await page.screenshot({ path: info.outputPath('suppliers-1440.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Due today 1' }).click();
  const source = page.getByRole('link', { name: 'STONE-' + tag + '-2' });
  await expect(source).toHaveAttribute('href', '/bills/' + ids[1]);
  await expect(page.getByText('STONE-' + tag + '-3')).toHaveCount(0);
  await page.getByRole('region', { name: 'Estimated balances by due date' }).evaluate((region) => region.scrollIntoView({ block: 'center' }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('suppliers-390.png'), animations: 'disabled' });
  await source.click();
  await expect(page).toHaveURL(new RegExp('/bills/' + ids[1] + '$'));
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Due today 1' })).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toBeVisible();
  expect(await request('dashboard/design')).toEqual(before);
});

test('a stale GST edit needs review and preserves the renamed item', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires disposable fictional records');
  const { request } = await localCompany(page, baseURL);
  const tag = randomUUID().slice(0, 7).toUpperCase();
  const item = await request('items', {
    code: 'STONE-' + tag,
    name: 'Example tile ' + tag,
    category: 'material',
    uom: 'box',
    hsnSac: '6907',
    gstBps: 1800,
  });
  const path = 'items/' + item.id;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + path);
  await page.getByRole('button', { name: 'Edit item' }).click();
  await page.getByRole('combobox', { name: 'GST rate' }).selectOption('1200');
  const nextName = 'Example ceramic tile ' + tag;
  await request(path, { name: nextName, gstBps: 500 }, 'PATCH');
  const save = page.getByRole('button', { name: 'Save changes', exact: true });
  const patch = () => page.waitForResponse((r) => r.url().endsWith('/api/' + path) && r.request().method() === 'PATCH');
  const conflict = patch();
  await save.click();
  expect((await conflict).status()).toBe(409);
  await page.getByRole('button', { name: 'Check saved item' }).click();
  const compare = page.getByRole('region', { name: 'Saved item review' });
  await expect(compare).toBeVisible();
  expect(await request(path)).toMatchObject({ gstBps: 500, name: nextName });
  await page.screenshot({ path: info.outputPath('item-review-390.png'), animations: 'disabled' });
  await compare.getByRole('button', { name: 'Keep my changes' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(nextName);
  await expect(page.getByRole('combobox', { name: 'GST rate' })).toHaveValue('1200');
  const accepted = patch();
  await save.click();
  expect((await accepted).status()).toBe(200);
  expect(await request(path)).toMatchObject({ name: nextName, gstBps: 1200, uom: 'box' });
});
