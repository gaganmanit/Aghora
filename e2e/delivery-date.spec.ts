import { expect, test } from '@playwright/test';
import { materialOrder as order } from './material-order';

test.use({ serviceWorkers: 'block', actionTimeout: 10000, viewport: { width: 390, height: 844 } });
test('keeps the photo and quantity while correcting a future delivery before posting', async ({ page, baseURL }, info) => {
  const { request, today, item, po, project, id } = await order(page, baseURL);
  await page.goto('/deliveries/new?poId=' + po.id);
  const date = page.getByLabel('Date received', { exact: true });
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  await date.fill(tomorrow);
  await page.getByLabel('Challan no.', { exact: true }).fill('DEL-' + id);
  const quantity = page.getByLabel(/received now$/);
  await quantity.fill('4');
  await page.getByLabel('Note', { exact: true }).fill('Four bags at gate');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'gate.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  });
  const preview = page.getByRole('img', { name: 'Photo 1' });
  await expect(preview).toBeVisible();
  const create: unknown[] = [], post: unknown[] = [];
  let uploads = 0;
  page.on('request', req => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path === '/api/grns') create.push(req.postDataJSON());
    if (path === '/api/files') uploads++;
    if (/^\/api\/grns\/[^/]+\/submit$/.test(path)) post.push(req.postDataJSON());
  });
  const record = page.getByRole('button', { name: 'Record delivery', exact: true });
  await record.click();
  await expect(page.getByText('Enter today or an earlier date.')).toBeVisible();
  await expect(date).toBeFocused();
  await expect(quantity).toHaveValue('4');
  await expect(preview).toBeVisible();
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Four bags at gate');
  expect([create.length, uploads, post.length]).toEqual([0, 0, 0]);
  await date.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('delivery-date-390.png') });
  await date.fill(today);
  await record.click();
  await expect(page).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/);
  const key = new URL(page.url()).pathname.split('/').at(-1);
  expect(create).toMatchObject([{ grnDate: today, challanNo: 'DEL-' + id, notes: 'Four bags at gate' }]);
  expect(uploads).toBe(1);
  expect(post).toEqual([{ expectedGrnDate: today }]);
  expect(await request('grns/' + key)).toMatchObject({
    status: 'posted', grnDate: today, attachments: [expect.anything()], lines: [{ acceptedQty: '4.000' }],
  });
  expect(await request('stock/movements?itemId=' + item.id + '&projectId=' + project.id)).toMatchObject([
    { type: 'GRN_IN', uom: 'bag', qty: '4.000', valuePaise: 160000 },
  ]);
});

test('checks the saved quantity after a same-day correction, then posts only the reviewed stock', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const { request, today, photo, item, po, project } = await order(page, baseURL);
  const issued = await request<{ lines: { id: string }[] }>('purchase-orders/' + po.id);
  const lines = (qty: string) => [{ poLineId: issued.lines[0]!.id, receivedQty: qty, rejectedQty: '0' }];
  type Delivery = { id: string; updatedAt: string };
  const draft = await request<Delivery>('grns', { purchaseOrderId: po.id, grnDate: today, lines: lines('7') });
  const path = 'grns/' + draft.id;
  await photo('grn', draft.id);
  await page.goto('/deliveries/' + draft.id);
  const post = page.getByRole('button', { name: 'Record delivery', exact: true });
  await expect(post).toBeEnabled();
  const corrected = await request<Delivery>(path, { lines: lines('6'), notes: 'Six bags counted at gate' }, 'PATCH');
  const revisions: (string | undefined)[] = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/' + path + '/submit') revisions.push(req.headers()['if-match']);
  });
  await post.click();
  const check = page.getByRole('button', { name: 'Check saved delivery' });
  await expect(check).toBeVisible();
  await expect(post).toBeDisabled();
  const stock = () => request('stock/movements?itemId=' + item.id + '&projectId=' + project.id);
  expect(await stock()).toEqual([]);
  await check.click();
  await expect(page.getByText('Six bags counted at gate', { exact: true })).toBeVisible();
  await expect(post).toBeEnabled();
  expect(revisions).toEqual([JSON.stringify(draft.updatedAt)]);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('delivery-reviewed-1440.png') });
  await post.click();
  await expect(page.getByRole('button', { name: 'Cancel delivery' })).toBeVisible();
  expect(revisions).toEqual([draft.updatedAt, corrected.updatedAt].map(value => JSON.stringify(value)));
  expect(await stock()).toMatchObject([{ type: 'GRN_IN', uom: 'bag', qty: '6.000', valuePaise: 240000 }]);
  expect(await request(path)).toMatchObject({ status: 'posted', attachments: [expect.anything()] });
});
