import { expect, test } from '@playwright/test';
import { materialOrder } from './material-order';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

test('retains a rank change without reinstating a withdrawn supplier rate', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { request, today, vendor, rate, id } = await materialOrder(page, baseURL);
  const operator = (await request('me')).id;
  const later = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  await page.goto('/vendors/' + vendor.id);
  await page.getByRole('button', { name: 'Edit rate for Example cement ' + id }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save rate' });
  const rank = dialog.getByLabel('Preference', { exact: true });
  await rank.fill('3');
  const terms = { ratePaise: 41000, gstBps: 1800, preferredRank: 2, active: false, validFrom: later };
  const key = 'vendor-items/' + rate.id;
  const newer = await request<{ updatedAt: string }>(key, terms, 'PATCH');
  const writes: { revision?: string; body: unknown }[] = [];
  page.on('request', req => {
    if (req.method() === 'PATCH' && new URL(req.url()).pathname === '/api/' + key)
      writes.push({ revision: req.headers()['if-match'], body: req.postDataJSON() });
  });
  const profile = () => request('vendors/' + vendor.id);
  await save.click();
  await dialog.getByRole('button', { name: 'Check saved rate' }).click();
  const compare = dialog.getByRole('region', { name: 'Compare supplier rate' });
  await expect(compare.getByText('₹410.00', { exact: true })).toBeVisible();
  await expect(compare.getByText('Not in use', { exact: true })).toBeVisible();
  await expect(rank).toHaveValue('3');
  expect(await profile()).toMatchObject({ items: [{ id: rate.id, ...terms }] });
  expect(writes).toMatchObject([{ revision: JSON.stringify(rate.updatedAt), body: { expectedOperatorId: operator } }]);
  await compare.getByLabel('Keep my change to Preference').check();
  await compare.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const label = compare.getByRole('rowheader', { name: 'Preference' });
  const date = compare.getByText(later, { exact: true });
  for (const cell of [label, date]) {
    expect(await cell.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    })).toBe(1);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('supplier-compare-390.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Continue with reviewed changes' }).click();
  await expect(rank).toHaveValue('3');
  await expect(dialog.getByLabel('Rate per bag')).toHaveValue('410.00');
  await expect(dialog.getByLabel('Valid from')).toHaveValue(later);
  await expect(dialog.getByRole('checkbox', { name: /^In use/ })).not.toBeChecked();
  expect(writes).toHaveLength(1);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({ revision: JSON.stringify(newer.updatedAt), body: { preferredRank: 3, expectedOperatorId: operator } });
  expect(await profile()).toMatchObject({ items: [{ id: rate.id, ...terms, preferredRank: 3 }] });
});

type Transfer = { id: string; status: string; updatedAt: string; journalEntryId: string | null };
type Movement = { type: string; qty: string; valuePaise: number; sourceId: string };
for (const lost of ['create', 'submit'] as const) {
  test('checks one stock transfer after the ' + lost + ' response is lost', async ({ page, baseURL }, info) => {
    const width = lost === 'create' ? 390 : 1440;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const { request, photo, item, today, project, po, id } = await materialOrder(page, baseURL);
    const operator = (await request('me')).id;
    const target = await request('projects', {
      code: 'DST-' + id, name: 'Example receiving site ' + id, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
    });
    const issued = await request<{ lines: { id: string }[] }>('purchase-orders/' + po.id);
    const delivery = await request('grns', {
      purchaseOrderId: po.id, grnDate: today, challanNo: 'DST-' + id,
      lines: [{ poLineId: issued.lines[0]!.id, receivedQty: '10', rejectedQty: '0' }],
    });
    await photo('grn', delivery.id);
    await request('grns/' + delivery.id + '/submit', {});
    await page.goto('/stock-control/transfers/new');
    await page.getByRole('combobox', { name: 'From site', exact: true }).selectOption(project.id);
    await page.getByRole('combobox', { name: 'To site', exact: true }).selectOption(target.id);
    await page.getByRole('combobox', { name: 'Item 1', exact: true }).selectOption(item.id);
    await page.getByLabel(/Quantity/).fill('3');
    await page.getByLabel('Note', { exact: true }).fill('Three bags for the new site');
    let created: Transfer | undefined;
    let nonce = '', creates = 0, submits = 0, checks = 0;
    await page.route('**/api/stock-transfers**', async route => {
      if (route.request().method() !== 'POST' || new URL(route.request().url()).pathname !== '/api/stock-transfers') return route.fallback();
      const data = route.request().postDataJSON();
      creates++;
      expect(creates).toBe(1);
      const reply = await route.fetch({ maxRedirects: 0 });
      expect(reply.status()).toBe(201);
      created = await reply.json() as Transfer;
      nonce = data.requestId;
      if (lost === 'create') return route.abort('failed');
      return route.fulfill({ response: reply });
    });
    await page.route('**/api/stock-transfers/*/submit', async route => {
      submits++;
      expect(submits).toBe(1);
      expect(new URL(route.request().url()).pathname).toBe('/api/stock-transfers/' + created!.id + '/submit');
      expect(route.request().postDataJSON()).toMatchObject({ expectedOperatorId: operator, expectedUpdatedAt: created!.updatedAt });
      const reply = await route.fetch({ maxRedirects: 0 });
      expect(reply.status()).toBe(200);
      if (lost === 'submit') return route.abort('failed');
      return route.fulfill({ response: reply });
    });
    await page.route('**/api/stock-transfers/requests/**', async route => {
      const url = new URL(route.request().url());
      expect(route.request().method()).toBe('GET');
      expect(url.pathname).toBe('/api/stock-transfers/requests/' + nonce);
      expect(url.searchParams.get('expectedOperatorId')).toBe(operator);
      checks++;
      return route.fallback();
    });
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await expect.poll(() => created?.id).toBeTruthy();
    const check = page.getByRole('button', { name: 'Check saved transfer', exact: true });
    // The form stores its key before sending. Wait for the intercepted request to settle before reloading.
    await expect(check).toBeEnabled();
    expect(nonce).toMatch(/^[0-9a-f-]{36}$/i);
    expect(submits).toBe(lost === 'submit' ? 1 : 0);
    if (lost === 'submit') await page.reload();
    await check.click();
    const review = page.getByRole('button', { name: 'Review saved transfer' });
    const send = page.getByRole('button', { name: 'Send saved draft for approval' });
    await expect(lost === 'submit' ? review : send).toBeVisible();
    expect(checks).toBeGreaterThan(0);
    expect(submits).toBe(lost === 'submit' ? 1 : 0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('transfer-' + lost + '-' + width + '.png') });
    if (lost === 'create') await send.click();
    else await review.click();
    await expect(page).toHaveURL(new RegExp('/stock-control/transfers/' + created!.id + '$'));
    expect([creates, submits]).toEqual([1, 1]);
    const transfers = () => request<Transfer[]>('stock-transfers?projectId=' + project.id);
    expect(await transfers()).toMatchObject([{ id: created!.id, status: 'submitted' }]);
    const stock = (site: string) => request<Movement[]>('stock/movements?itemId=' + item.id + '&projectId=' + site);
    expect(await stock(target.id)).toHaveLength(0);
    const posted = await request<Transfer>('stock-transfers/' + created!.id + '/approve', {});
    expect(posted.status).toBe('posted');
    expect(posted.journalEntryId).toBeTruthy();
    expect((await stock(project.id)).filter(row => row.type === 'TRANSFER_OUT')).toMatchObject([
      { sourceId: created!.id, qty: '-3.000', valuePaise: -120000 },
    ]);
    expect(await stock(target.id)).toMatchObject([
      { type: 'TRANSFER_IN', sourceId: created!.id, qty: '3.000', valuePaise: 120000 },
    ]);
    expect(await transfers()).toHaveLength(1);
  });
}
