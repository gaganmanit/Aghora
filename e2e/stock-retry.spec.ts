import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
type Entity = { id: string };
type Movement = Entity & { type: string; qty: string; uom: string; valuePaise: number };

for (const timing of ['before', 'after']) test(`keeps the order unit and recovers a stock interruption ${timing} commit`, async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_STOCK_FIXTURE !== 'disposable-company', 'Requires the isolated inventory fixture.');
  const { request, photo, today } = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const project = await request('projects', { code: 'ISS-' + id, name: 'Example site ' + id, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' });
  const item = await request('items', { code: 'CEM-' + id, name: 'Example cement ' + id, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0 });
  const vendor = await request('parties', { type: 'vendor', name: 'Example supplier ' + id, stateCode: '23' });
  const visit = await request('vendors/' + vendor.id + '/verifications', { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Synthetic fixture' });
  await photo('vendor_verification', visit.id);
  await request('vendor-verifications/' + visit.id + '/record', {});

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/items/' + item.id);
  await page.getByRole('button', { name: 'Edit item' }).click();
  const editor = page.getByRole('dialog');
  const unit = editor.getByRole('textbox', { name: 'Unit', exact: true });
  await unit.fill('kg');
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  const revised = 'Example Portland cement ' + id;
  await name.fill(revised);
  await request('vendor-items', { vendorId: vendor.id, itemId: item.id, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today });
  const save = editor.getByRole('button', { name: 'Save changes' });
  await save.click();
  await expect(editor.getByText(/Records already use bag/)).toBeVisible();
  await expect(save).toBeDisabled();
  await editor.getByRole('button', { name: 'Use saved unit' }).click();
  await expect(unit).toHaveValue('bag');
  await expect(unit).toBeDisabled();
  await expect(name).toHaveValue(revised);
  await unit.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ animations: 'disabled', path: info.outputPath('unit-reviewed-390.png') });
  await save.click();
  await expect(editor).not.toBeVisible();
  expect(await request('items/' + item.id)).toMatchObject({ name: revised, unitLocked: true, uom: 'bag' });

  const po = await request('purchase-orders', { vendorId: vendor.id, projectId: project.id, poDate: today,
    lines: [{ itemId: item.id, qty: '10', ratePaise: 40000, gstBps: 0 }] });
  for (const action of ['submit', 'verify', 'approve']) await request('purchase-orders/' + po.id + '/' + action, {});
  const order = await request<{ lines: (Entity & { unit: string })[] }>('purchase-orders/' + po.id);
  expect(order.lines[0]!.unit).toBe('bag');
  const delivery = await request('grns', { purchaseOrderId: po.id, grnDate: today, challanNo: 'ISS-' + id,
    lines: [{ poLineId: order.lines[0]!.id, receivedQty: '10', rejectedQty: '0' }] });
  await photo('grn', delivery.id);
  await request('grns/' + delivery.id + '/submit', {});
  const history = () => request<Movement[]>('stock/movements?itemId=' + item.id + '&projectId=' + project.id);
  expect(await history()).toMatchObject([{ type: 'GRN_IN', uom: 'bag', qty: '10.000', valuePaise: 400000 }]);

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/stock');
  await page.getByRole('button', { name: 'Issue to work', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Site', exact: true }).selectOption(project.id);
  await dialog.getByRole('combobox', { name: 'Item', exact: true }).selectOption(item.id);
  await dialog.getByLabel(/Quantity used/).fill('10');
  await dialog.getByLabel(/Used for/).fill('Ground floor slab');
  const requests: unknown[] = [];
  let committed = '';
  await page.route('**/api/stock/issues', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    requests.push(route.request().postDataJSON());
    if (timing === 'before' && requests.length === 1) return route.abort('failed');
    if (requests.length > (timing === 'before' ? 2 : 1)) return route.abort();
    const reply = await route.fetch({ maxRedirects: 0 });
    expect(reply.status()).toBe(201);
    committed = (await reply.json()).id;
    if (timing === 'before') await route.fulfill({ response: reply });
    else await route.abort('failed');
  });
  await dialog.getByRole('button', { name: 'Issue', exact: true }).click();
  // The intent is saved before the first access check. Wait for the intercepted
  // POST as well so reload actually tests a dropped response in both cases.
  await expect.poll(() => requests.length).toBe(1);
  if (timing === 'after') await expect.poll(() => committed).not.toBe('');
  await expect(page.getByText('Unconfirmed stock issue', { exact: true }).first()).toBeVisible();
  if (timing === 'before') {
    await page.route('**/api/stock/balances', route => route.fulfill({
      status: 503, json: { code: 'TEMPORARY', message: 'Stock check interrupted' },
    }));
  }
  await page.reload();
  const review = page.getByRole('button', { name: 'Review saved issue' });
  await expect(review).toBeVisible();
  if (timing === 'before') {
    await expect(page.getByText('Stock check interrupted').first()).toBeVisible();
    await page.unroute('**/api/stock/balances');
  }
  await page.screenshot({ animations: 'disabled', path: info.outputPath('stock-check-1440.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await review.click();
  const check = dialog.getByRole('button', { name: 'Check saved issue' });
  await expect(check).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('stock-review-390.png') });
  await check.click();
  if (timing === 'before') {
    const retry = dialog.getByRole('button', { name: 'Retry this issue' });
    await expect(retry).toBeEnabled();
    expect(await history()).toHaveLength(1);
    expect(requests).toHaveLength(1);
    await expect(dialog.getByLabel(/Quantity used/)).toHaveValue('10');
    await expect(dialog.getByLabel(/Quantity used/)).toBeDisabled();
    await expect(dialog.getByLabel(/Used for/)).toHaveValue('Ground floor slab');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('stock-retry-390.png') });
    await retry.click();
    await expect.poll(() => committed).not.toBe('');
    expect(requests[1]).toEqual(requests[0]);
  }
  await expect(dialog).not.toBeVisible();
  await expect(review).toHaveCount(0);
  expect(requests).toHaveLength(timing === 'before' ? 2 : 1);
  const all = await history();
  expect(all).toHaveLength(2);
  expect(all.filter(m => m.type === 'ISSUE')).toMatchObject([{ id: committed, uom: 'bag', qty: '-10.000', valuePaise: -400000 }]);
  expect(all.reduce((sum, m) => sum + m.valuePaise, 0)).toBe(0);
});
