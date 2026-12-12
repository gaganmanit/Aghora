import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

// Provision a fictional GST registration in an isolated database before the run.
// Browser checks never change company settings, lock a period or use real invoices.
test('compares a cancelled invoice with its journal dates and downloads both sides', async ({ page }, info) => {
  const base = info.project.use.baseURL;
  if (!base || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw Error('Requires the isolated ERP fixture');
  test.skip(process.env.E2E_INVOICE_FIXTURE !== 'fictional', 'Run against the dedicated invoice fixture only.');
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const headers = { authorization: 'Bearer ' + token };
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const settings = await page.request.get('/api/settings', { headers });
  expect(settings.ok()).toBeTruthy();
  const registered = (await settings.json()).some((s: { key: string; value: unknown }) => s.key === 'company.gstin' && s.value === '23AAAFA1234B1Z9');
  expect(registered, 'Expected the fictional GST registration before creating any records').toBe(true);
  const suffix = Date.now().toString(36).toUpperCase();
  const project = await post('/api/projects', {
    code: 'REV-' + suffix, name: 'Reversal review ' + suffix, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  });
  const client = await post('/api/parties', { type: 'client', name: 'Reversal fixture ' + suffix, stateCode: '23' });
  const invoice = await post('/api/sales-invoices', {
    projectId: project.id, partyId: client.id, invoiceDate: '2026-11-18', placeOfSupply: '23',
    lines: [{ description: 'Fictional stage', taxablePaise: 1_000_100, gstBps: 1800 }],
  });
  const path = '/api/sales-invoices/' + invoice.id;
  for (const action of ['submit', 'verify', 'approve']) await post(path + '/' + action, {});
  const detail = await page.request.get(path, { headers });
  expect(detail.ok()).toBeTruthy();
  const { docNo } = await detail.json();
  await post(path + '/cancel', { date: '2026-12-05', comment: 'Fictional correction' });

  const writes: string[] = [];
  page.on('request', r => {
    if (new URL(r.url()).pathname.startsWith('/api/') && r.method() !== 'GET') writes.push(r.method());
  });
  for (const [month, width, amount, csvValue] of [
    ['2026-11', 1440, '+₹900.09', '900.09'],
    ['2026-12', 390, '−₹900.09', '-900.09'],
  ] as const) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 920 });
    await page.goto('/reports?tab=gst&month=' + month);
    const review = page.getByRole('region', { name: 'Invoice reversal period differences' });
    const row = review.getByRole('article', { name: docNo, exact: true });
    await expect(row).toBeVisible({ timeout: 7000 });
    await expect(row.getByText(amount, { exact: true })).toHaveCount(2);
    await expect(row.getByText('18 Nov 2026')).toBeVisible();
    await expect(row.getByText('5 Dec 2026')).toBeVisible();
    await review.evaluate(el => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, -70);
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('invoice-period-' + width + '.png') });
    const [csv] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      review.getByRole('button', { name: 'Download CSV', exact: true }).click(),
    ]);
    expect(csv.suggestedFilename()).toBe(`invoice-reversals-${month}.csv`);
    const content = await readFile(await csv.path(), 'utf-8');
    expect(content.split('\r\n')).toContain(`${month},${docNo},2026-11-18,2026-12-05,${csvValue},${csvValue},0.00`);
  }
  expect(writes).toEqual([]);
});
