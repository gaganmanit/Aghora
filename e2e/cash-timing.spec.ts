import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
test.beforeEach(() => test.skip(process.env.E2E_P3_RECORDS !== 'disposable-company', 'Uses a dedicated local company.'));

test('separates posted cash, a future receipt and an outstanding invoice across a retry and scope change', async ({ page, baseURL }, info) => {
  const { request, photo, today } = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const { id: projectId } = await request('projects', {
    code: 'CASH-' + id, name: 'Example site ' + id, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  });
  const accounts = await request<{ id: string; systemKey: string | null }[]>('accounts');
  const account = (code: string) => accounts.find(a => a.systemKey === code)!.id;
  const post = async (path: string) => {
    for (const step of ['submit', 'verify', 'approve']) await request(path + '/' + step, {});
  };
  for (const [days, amount] of [[0, 100000], [14, 5005], [84, 8756]] as const) {
    const date = new Date(Date.parse(today + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    const voucher = await request('vouchers', {
      type: 'receipt', projectId, date, narration: 'Fictional site receipt ' + days,
      lines: [{ accountId: account('1110'), debitPaise: amount }, { accountId: account('5310'), creditPaise: amount }],
    });
    await photo('voucher', voucher.id);
    await post('vouchers/' + voucher.id);
  }
  const client = await request('parties', { type: 'client', name: 'Example client ' + id, stateCode: '23', creditDays: 14 });
  const invoice = await request('sales-invoices', {
    projectId, partyId: client.id, invoiceDate: today, placeOfSupply: '23',
    lines: [{ description: 'Example stage', taxablePaise: 2500, gstBps: 0 }],
  });
  await post('sales-invoices/' + invoice.id);
  const origin = new URL(baseURL!).origin;
  let fail = true;
  await page.route(url => url.origin === origin && url.pathname === '/api/analytics', route => fail
    ? route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Example interruption' } })
    : route.fallback());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/analytics?projectId=' + projectId);
  const retry = page.getByRole('button', { name: 'Retry analytics' });
  await expect(retry).toBeVisible();
  const section = page.getByRole('region', { name: 'Cash breakdown' });
  await expect(section).toHaveCount(0);
  await expect(page.getByText('Project net cash', { exact: true })).toHaveCount(0);
  fail = false;
  await retry.click();
  await expect(page.getByText('Project net cash', { exact: true }).first()).toBeVisible();
  await expect(section.getByText('₹1,000.00')).toBeVisible();
  const period = page.getByRole('combobox', { name: 'Forecast period' });
  await period.selectOption('2');
  await expect(section.getByRole('row', { name: /Posted/ })).toContainText('₹50.05');
  await expect(section.getByRole('row', { name: /Estimated/ })).toContainText('₹25.00');
  await expect(section.getByText('₹1,075.05')).toBeVisible();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width > 800 ? 960 : 844 });
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (width > 320) await page.screenshot({ path: info.outputPath('cash-week-' + width + '.png'), animations: 'disabled' });
  }
  await expect(page.getByRole('listitem').filter({ hasText: 'Posted cash receipt' })).toContainText('₹50.05');
  await period.selectOption('later');
  await expect(section.getByText('₹87.56')).toBeVisible();
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('');
  await expect(section.getByText('Closing cash', { exact: true })).toBeVisible();
  await expect(period).toHaveValue('0');
  await expect(page.getByText('Cash & bank today', { exact: true }).first()).toBeVisible();
});
