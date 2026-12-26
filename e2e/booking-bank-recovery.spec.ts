import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localCompany } from './local-company';

// Only the isolated test company, with the fixture owner, may create accounting examples.
test.use({ serviceWorkers: 'block', actionTimeout: 10000 });
test.beforeEach(() => test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.'));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const size = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: width < 800 ? 844 : 960 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
};
type Account = { id: string; code: string };
async function sale(page: Page, baseURL?: string) {
  const company = await localCompany(page, baseURL);
  const { request, today } = company;
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const project = await request('projects', {
    code: 'AR-' + tag, name: 'Example site ' + tag, type: 'development', stateCode: '23', siteAddress: 'Fictional site',
  });
  // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
  await request('projects/' + project.id + '/rera', { reraNo: 'P-BPL-' + tag, reraAccountId: null }, 'PUT');
  const unit = await request('units', { projectId: project.id, unitNo: 'AR-' + tag, unitType: 'Example flat', areaSqft: '100', ratePaise: 10000 });
  const booking = await request<{ id: string; stages: { id: string }[] }>('bookings', {
    unitId: unit.id, client: { name: 'Example customer ' + tag, stateCode: '23' }, bookingDate: today,
    agreementValuePaise: 1_000_000, gstBps: 0, stages: [{ name: 'Example completion', bps: 10000 }],
  });
  const account = (await request<Account[]>('accounts')).find(a => a.code === '1110')!;
  return { ...company, account, operator: (await request('me')).id, booking, path: 'bookings/' + booking.id };
}

for (const kind of ['token', 'advance_adjustment'] as const) {
  const adjusting = kind === 'advance_adjustment';
  test('recovers one ' + kind + ' draft after a committed response is lost', async ({ page, baseURL }, info) => {
    const { path, today, request, operator, booking, account, photo } = await sale(page, baseURL);
    if (adjusting) {
      const collect = await request<{ voucherId: string }>(path + '/receipts', {
        date: today, amountPaise: 200000, kind: 'token', cashBankAccountId: account.id,
      });
      await photo('voucher', collect.voucherId);
      for (const action of ['submit', 'verify', 'approve']) await request('vouchers/' + collect.voucherId + '/' + action, {});
      await request(path + '/agreement', { agreementDate: today });
      const invoice = await request<{ invoiceId: string }>(path + '/stages/' + booking.stages[0]!.id + '/demand', { invoiceDate: today, earlyReason: 'Fictional booking stage' });
      for (const action of ['submit', 'verify', 'approve']) await request('sales-invoices/' + invoice.invoiceId + '/' + action, {});
    }
    const width = adjusting ? 1440 : 390;
    await size(page, width);
    await page.goto('/' + path);
    if (adjusting) {
      await button(page, 'More').click();
      await page.getByText('Adjust advance against demands', { exact: true }).click();
    } else {
      await button(page, 'Record receipt').click();
      const editor = page.getByRole('dialog');
      await editor.getByRole('textbox', { name: 'Amount', exact: true }).fill('2000');
      await editor.getByRole('combobox', { name: 'Into' }).selectOption(account.id);
      await editor.getByRole('textbox', { name: 'Narration (optional)' }).fill('Fictional private transfer note');
    }
    let writes = 0, checks = 0, key = '', saved = '';
    const endpoint = '/api/' + path + (adjusting ? '/adjust-advance' : '/receipts');
    await page.route('**' + endpoint, async route => {
      expect(route.request().method()).toBe('POST');
      const payload = route.request().postDataJSON();
      expect(payload).toMatchObject({ expectedOperatorId: operator, amountPaise: 200000 });
      key = payload.requestId;
      expect(key).toMatch(/^[a-f0-9-]{36}$/i);
      if (++writes !== 1) return route.abort();
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(201);
      saved = (await response.json()).voucherId;
      return route.abort('failed');
    });
    await page.route('**/api/' + path + '/money-requests/**', route => {
      const url = new URL(route.request().url());
      expect(route.request().method()).toBe('GET');
      expect(url.searchParams.get('expectedOperatorId')).toBe(operator);
      expect(url.pathname.endsWith('/' + key)).toBe(true);
      checks++;
      return route.fallback();
    });
    await button(page, adjusting ? 'Create journal' : 'Create receipt').click();
    await expect.poll(() => saved).not.toBe('');
    const link = page.getByRole('dialog').getByRole('link', { name: 'Open voucher', exact: true });
    await expect(link).toHaveAttribute('href', '/vouchers/' + saved);
    expect(writes).toBe(1);
    expect(checks).toBeGreaterThan(0);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('Fictional private transfer note');
    const detail = await request<{ receipts: { kind: string; voucherId: string }[] }>(path);
    expect(detail.receipts.filter(row => row.kind === kind)).toEqual([
      expect.objectContaining({ voucherId: saved, amountPaise: 200000, voucherStatus: 'draft' }),
    ]);
    expect(await request('vouchers/' + saved)).toMatchObject({ status: 'draft', journalEntryId: null });
    await size(page, 320);
    await size(page, width);
    await link.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('recovered-' + kind + '-' + width + '.png'), animations: 'disabled' });
    await link.click();
    await expect(page).toHaveURL(new RegExp('/vouchers/' + saved + '$'));
    expect(writes).toBe(1);
  });
}

async function bankCharge(page: Page, baseURL?: string) {
  const { request, today } = await localCompany(page, baseURL);
  const accounts = await request<Account[]>('accounts');
  const code = String(randomInt(800000, 900000));
  const bank = await request('accounts', {
    code, name: 'Example bank ' + code, parentId: accounts.find(a => a.code === '1120')!.id, isCashBank: true,
  });
  const description = 'Example processing fee ' + code;
  await request('bank/statements', {
    accountId: bank.id, content: 'Date,Narration,Withdrawal,Deposit,Balance\n' + today + ',' + description + ',17.70,,982.30\n',
    fileName: 'example-account.csv',
    mapping: { date: 'Date', description: 'Narration', withdrawal: 'Withdrawal', deposit: 'Deposit', balance: 'Balance', dateFormat: 'YYYY-MM-DD' },
  });
  const lines = () => request<{ id: string; status: string; voucherId: string | null }[]>('bank/lines?accountId=' + bank.id);
  const line = (await lines())[0]!;
  const path = 'bank/lines/' + line.id;
  const create = async () => (await request<{ voucherId: string }>(path + '/voucher', {
    accountId: accounts.find(a => a.code === '5850')!.id, narration: description,
  })).voucherId;
  const voucherId = await create();
  await request('vouchers/' + voucherId + '/discard', {});
  expect(await lines()).toMatchObject([{ id: line.id, status: 'voucher_pending', voucherId, voucherStatus: 'cancelled' }]);
  const operator = (await request('me')).id;
  return { bank, request, lines, path, create, voucherId, operator };
}

test('releases a discarded bank link once without deleting the voucher or posting a replacement', async ({ page, baseURL }, info) => {
  const { bank, request, lines, path, voucherId, operator } = await bankCharge(page, baseURL);
  await size(page, 390);
  await page.goto('/bank-reco?accountId=' + bank.id);
  const release = button(page, 'Release cancelled voucher');
  await expect(release).toBeVisible();
  let writes = 0;
  await page.route('**/api/bank/**', async route => {
    if (route.request().method() === 'GET') return route.fallback();
    expect(new URL(route.request().url()).pathname).toBe('/api/' + path + '/release-voucher');
    expect(route.request().postDataJSON()).toEqual({ expectedOperatorId: operator, voucherId });
    if (++writes > 1) return route.abort();
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    return route.abort('failed');
  });
  await release.click();
  const confirm = button(page, 'Release link');
  await expect(confirm).toBeVisible();
  await size(page, 320);
  await size(page, 390);
  await page.screenshot({ path: info.outputPath('bank-release-390.png'), animations: 'disabled' });
  await confirm.click();
  await expect(button(page, 'Check statement line')).toBeVisible();
  await button(page, 'Check statement line').click();
  await expect(button(page, 'Match')).toBeVisible();
  await expect(release).toHaveCount(0);
  expect(await lines()).toMatchObject([{ status: 'unmatched', voucherId: null, journalLineId: null }]);
  expect(await request('vouchers/' + voucherId)).toMatchObject({ status: 'cancelled', journalEntryId: null });
  await size(page, 1440);
  await page.screenshot({ path: info.outputPath('bank-recovered-1440.png'), animations: 'disabled' });
  expect(writes).toBe(1);
});

test('a pending replacement voucher survives an old release confirmation', async ({ page, baseURL }) => {
  const { bank, request, lines, path, create, voucherId, operator } = await bankCharge(page, baseURL);
  await size(page, 1440);
  await page.goto('/bank-reco?accountId=' + bank.id);
  await button(page, 'Release cancelled voucher').click();
  await expect(button(page, 'Release link')).toBeEnabled();
  await request(path + '/release-voucher', { voucherId, expectedOperatorId: operator });
  const replacement = await create();
  expect(replacement).not.toBe(voucherId);
  let writes = 0;
  await page.route('**/api/bank/**', route => {
    if (route.request().method() !== 'GET') {
      expect(route.request().postDataJSON().voucherId).toBe(voucherId);
      writes++;
    }
    return route.fallback();
  });
  await button(page, 'Release link').click();
  await expect(button(page, 'Release link').and(page.locator(':enabled'))).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/Voucher draft/i).first()).toBeVisible();
  await expect(button(page, 'Release cancelled voucher')).toHaveCount(0);
  expect(await lines()).toMatchObject([{ status: 'voucher_pending', voucherId: replacement, voucherStatus: 'draft' }]);
  expect(writes).toBeLessThanOrEqual(1);
});
