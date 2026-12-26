import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

// Browser presentation of a cancelled payment. The real settlement lifecycle is
// tested with posted vouchers in apps/api/src/sales/commissionReversal.test.ts.
test('retains commission context and blocks a stale payment after a refresh', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_SITE_FIXTURE !== 'disposable-payroll', 'Requires the isolated test company.');
  if (!baseURL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(baseURL)) throw Error('Requires loopback ERP');
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const phone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  expect(phone).toBe('9800000001');
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(new URL(page.url()).origin).toBe(origin);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const request = async <T = unknown>(path: string): Promise<T> => {
    const r = await page.request.get('/api/' + path, { maxRedirects: 0, headers: { authorization: 'Bearer ' + token } });
    expect(r.ok(), 'GET ' + path + ' returned ' + r.status()).toBeTruthy();
    return r.json();
  };
  const settings = await request<{ key: string; value: unknown }[]>('settings');
  const value = (k: string) => settings.find(row => row.key === k)?.value;
  expect(value('company.gstin')).toBe('23AAAFA1234B1Z9');
  expect(value('approval.owner_self_approve')).toBe(true);
  expect(await request('me')).toMatchObject({ phone, role: 'owner', active: true, ssoUsername: null });

  const cancelledVoucherId = randomUUID();
  const commission = {
    id: randomUUID(), bookingId: randomUUID(), bookingNo: 'BK/EXAMPLE/015', bookingStage: 'cancelled',
    projectCode: 'EX-15', channelPartnerId: randomUUID(), partnerName: 'Example Partners', partnerKyc: 'posted',
    unitNo: null, clientName: 'Fictional buyer', basePaise: 10000000, bps: 100, amountPaise: 100000,
    tdsPaise: 2000, netPaise: 98000, status: 'approved', entryNo: 'CM/EXAMPLE/15', approvedAt: null,
    voucherId: null, createdAt: new Date().toISOString(), cancelledVoucherId,
  };
  let changed = false;
  const totals = () => ({ accruedPaise: 0, eligiblePaise: 0, paidPaise: changed ? 98000 : 0, payablePaise: changed ? 0 : 98000 });
  await page.route('**/api/channel-partners', route => route.fulfill({ json: [{
    id: commission.channelPartnerId, name: commission.partnerName, active: true, status: 'posted',
    leadCount: 0, bookingCount: 0, commissionBps: 100, ...totals(),
  }] }));
  await page.route('**/api/sales/summary', route => route.fulfill({ json: { commission: totals() } }));
  let writes = 0;
  await page.route('**/api/commissions**', async route => {
    if (route.request().method() !== 'GET') {
      writes++;
      return route.abort();
    }
    const current = changed ? { ...commission, status: 'paid', cancelledVoucherId: null, voucherId: randomUUID() } : commission;
    return route.fulfill({ json: [current] });
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/channel-partners');
  await page.getByRole('tab', { name: 'Commission ledger' }).click();
  const cancelled = page.getByText('Booking cancelled', { exact: true });
  await expect(cancelled.filter({ visible: true })).toBeVisible();
  const link = page.getByRole('link', { name: 'Cancelled voucher' });
  await expect(link).toHaveAttribute('href', '/vouchers/' + cancelledVoucherId);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cancelled.filter({ visible: true })).toBeVisible();
  await expect(link).toHaveAttribute('href', '/vouchers/' + cancelledVoucherId);
  const pay = page.getByRole('button', { name: 'Pay', exact: true });
  await expect(page.getByText('₹980', { exact: true })).toBeVisible();
  await pay.evaluate(el => el.scrollIntoView({ block: 'center' }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('commission-390.png') });
  await pay.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Booking cancelled');
  await expect(dialog.getByRole('link', { name: 'Cancelled voucher' })).toHaveAttribute('href', '/vouchers/' + cancelledVoucherId);
  const account = dialog.getByLabel('Pay from');
  await expect(account.locator('option').nth(1)).toBeAttached();
  await account.selectOption({ index: 1 });
  const choice = await account.inputValue();
  const create = dialog.getByRole('button', { name: 'Create payment' });
  await expect(create).toBeEnabled();
  await page.setViewportSize({ width: 1440, height: 960 });
  changed = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await expect(create).toBeDisabled();
  await expect(account).toHaveValue(choice);
  await expect(dialog).toContainText('This commission has already been paid.');
  await expect(page.getByText('₹980 paid so far', { exact: true })).toBeAttached();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('commission-refresh-1440.png') });
  expect(writes).toBe(0);
});
