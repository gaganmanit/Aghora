import { expect, test, type Browser, type Page } from '@playwright/test';

// This flow creates fictional payroll and accounting records in the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for wage posting.');
});
test.use({ actionTimeout: 15000 });

async function signIn(browser: Browser, phone: string, password: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}
const status = (page: Page) => page.getByRole('heading', { name: /^Wage sheet|^Payment voucher/ }).locator('xpath=following-sibling::span[1]');
async function choose(page: Page, name: string, text: string) {
  const control = page.getByRole('combobox', { name, exact: true });
  const option = control.locator('option').filter({ hasText: text }).first();
  await expect(option).toBeAttached();
  await control.selectOption((await option.getAttribute('value'))!);
}

test('posts wages after separate approvals, pays a labourer and reverses each entry exactly once', async ({ browser, request }, info) => {
  const run = Date.now().toString(36).toUpperCase();
  const ownerPhone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  const ownerPassword = process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123';
  const login = await request.post('/api/auth/login', { data: { phone: ownerPhone, password: ownerPassword, device: 'wage-e2e' } });
  expect(login.ok()).toBe(true);
  const { accessToken } = await login.json();
  const headers = { authorization: 'Bearer ' + accessToken };
  const api = async (path: string, data?: unknown, expected = data === undefined ? 200 : 201) => {
    const response = data === undefined ? await request.get(path, { headers }) : await request.post(path, { headers, data });
    expect(response.status(), await response.text()).toBe(expected);
    return response.json();
  };
  const project = await api('/api/projects', {
    code: 'WAGE-' + run,
    name: 'Wage test site ' + run,
    type: 'turnkey',
    siteAddress: 'Fictional payroll test site, Bhopal',
    stateCode: '23',
  });
  const worker = await api('/api/parties', { type: 'labour', name: 'Wage mason ' + run, trade: 'Mason', dailyRatePaise: 80000 });
  const randomPhone = () => '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const accountant = { name: 'Wage accountant ' + run, phone: randomPhone(), password: 'wage-accountant-1', role: 'accountant' };
  const manager = { name: 'Wage manager ' + run, phone: randomPhone(), password: 'wage-manager-1', role: 'manager' };
  await api('/api/users', accountant);
  await api('/api/users', manager);
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const previous = new Date(new Date(today + 'T00:00:00Z').valueOf() - 86400000).toISOString().slice(0, 10);
  for (const [day, mark, otHours] of [
    [previous, 'H', '0.0'],
    [today, 'P', '2.0'],
  ] as const) {
    const response = await request.put('/api/projects/' + project.id + '/attendance/' + day, {
      headers,
      data: { entries: [{ partyId: worker.id, status: mark, otHours }] },
    });
    expect(response.ok()).toBe(true);
  }
  const accounts = await api('/api/accounts');
  const labourAccount = accounts.find((a: { code: string }) => a.code === '5200');
  const wagesAccount = accounts.find((a: { code: string }) => a.code === '2120');
  const cashAccount = accounts.find((a: { code: string }) => a.code === '1110');
  expect(labourAccount && wagesAccount && cashAccount).toBeTruthy();
  const settings = await api('/api/settings');
  const setting = (key: string) => settings.find((s: { key: string }) => s.key === key).value;
  const expectedOt = Math.round((80000 / setting('labour.hours_per_day')) * 2 * setting('labour.ot_multiplier'));
  const expectedWages = 120000 + expectedOt;
  const pages: Page[] = [];
  try {
    const maker = await signIn(browser, accountant.phone, accountant.password);
    pages.push(maker);
    const reviewer = await signIn(browser, manager.phone, manager.password);
    pages.push(reviewer);
    const owner = await signIn(browser, ownerPhone, ownerPassword);
    pages.push(owner);
    await maker.goto('/labour/wage-sheets');
    await maker.getByRole('button', { name: 'New wage sheet', exact: true }).click();
    await choose(maker, 'Project', project.code);
    await maker.getByLabel('From', { exact: true }).fill(previous);
    await maker.getByLabel('To', { exact: true }).fill(today);
    const created = maker.waitForResponse((r) => r.url().endsWith('/api/wage-sheets') && r.request().method() === 'POST');
    await maker.getByRole('button', { name: 'Create wage sheet', exact: true }).click();
    const sheet = await (await created).json();
    await expect(maker).toHaveURL(new RegExp('/labour/wage-sheets/' + sheet.id));
    expect(sheet.totalPaise).toBe(expectedWages);
    expect(sheet.lines).toEqual([
      expect.objectContaining({
        partyId: worker.id,
        presentDays: 1,
        halfDays: 1,
        otHours: '2.0',
        otPaise: expectedOt,
        amountPaise: expectedWages,
      }),
    ]);
    await expect(maker.getByRole('table', { name: 'Wage sheet lines' })).toContainText(worker.name);
    await expect(status(maker)).toHaveText('Draft');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({ wagesPostedPaise: 0, paidPaise: 0, balancePaise: 0 });
    await maker.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(status(maker)).toHaveText('Submitted');
    await reviewer.goto('/labour/wage-sheets/' + sheet.id);
    await reviewer.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(status(reviewer)).toHaveText('Verified');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({ wagesPostedPaise: 0, balancePaise: 0 });
    await owner.goto('/labour/wage-sheets/' + sheet.id);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(status(owner)).toHaveText('Posted');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({
      wagesPostedPaise: expectedWages,
      paidPaise: 0,
      balancePaise: expectedWages,
    });
    const costLedger =
      '/api/reports/ledger?' + new URLSearchParams({ accountId: labourAccount.id, projectId: project.id, from: previous, to: today });
    const firstLedger = await api(costLedger);
    expect(firstLedger.rows).toHaveLength(1);
    expect(firstLedger.rows[0]).toMatchObject({ debitPaise: expectedWages, creditPaise: 0 });
    await owner.screenshot({ path: info.outputPath('wages-posted-desktop.png') });
    const repeatedApprove = await request.post('/api/wage-sheets/' + sheet.id + '/approve', { headers, data: {} });
    expect(repeatedApprove.status()).toBe(409);
    expect((await api(costLedger)).rows).toHaveLength(1);

    await maker.goto('/vouchers?new=payment');
    await choose(maker, 'Paid from', cashAccount.code);
    await choose(maker, 'Party', worker.name);
    await maker.getByLabel(/^Amount/).fill('500');
    await maker.getByLabel('Narration', { exact: true }).fill('Fictional wage payment ' + run);
    const paymentCreated = maker.waitForResponse((r) => r.url().endsWith('/api/vouchers') && r.request().method() === 'POST');
    await maker.getByRole('button', { name: 'Save draft', exact: true }).click();
    const payment = await (await paymentCreated).json();
    await expect(maker).toHaveURL(new RegExp('/vouchers/' + payment.id));
    await maker.locator('input[type="file"]').setInputFiles({
      name: 'fictional-wage-receipt.png',
      mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
    });
    await expect(maker.getByRole('img', { name: 'fictional-wage-receipt.png' })).toBeVisible();
    await maker.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(status(maker)).toHaveText('Submitted');
    await reviewer.goto('/vouchers/' + payment.id);
    await reviewer.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(status(reviewer)).toHaveText('Verified');
    await owner.goto('/vouchers/' + payment.id);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(status(owner)).toHaveText('Posted');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({
      wagesPostedPaise: expectedWages,
      paidPaise: 50000,
      advancesPaise: 0,
      balancePaise: expectedWages - 50000,
    });

    const wageLedger =
      '/api/reports/ledger?' + new URLSearchParams({ accountId: wagesAccount.id, partyId: worker.id, from: previous, to: today });
    const payable = await api(wageLedger);
    expect(payable.rows).toHaveLength(2);
    expect(payable.rows.reduce((sum: number, row: { debitPaise: number }) => sum + row.debitPaise, 0)).toBe(50000);
    expect(payable.rows.reduce((sum: number, row: { creditPaise: number }) => sum + row.creditPaise, 0)).toBe(expectedWages);
    expect(payable.closingPaise).toBe(50000 - expectedWages);
    await owner.goto(
      '/reports?' + new URLSearchParams({ tab: 'ledger', accountId: wagesAccount.id, partyId: worker.id, from: previous, to: today }),
    );
    await expect(owner.getByRole('table', { name: 'Ledger', exact: true })).toBeVisible();
    await owner.screenshot({ path: info.outputPath('wages-payment-ledger.png') });
    await owner.goto('/labour/wage-sheets/' + sheet.id);
    await owner.getByRole('button', { name: 'Cancel and reverse', exact: true }).click();
    const cancel = owner.getByRole('dialog', { name: 'Cancel posted document' });
    await cancel.getByLabel('Reason for cancelling (a reversal entry is posted)').fill('Fictional test reversal');
    await cancel.getByRole('button', { name: 'Cancel document', exact: true }).click();
    await expect(status(owner)).toHaveText('Cancelled');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({ wagesPostedPaise: 0, paidPaise: 50000, balancePaise: -50000 });
    const reversed = await api(costLedger);
    expect(reversed.rows).toHaveLength(2);
    expect(reversed.closingPaise).toBe(0);
    expect(
      (
        await request.post('/api/wage-sheets/' + sheet.id + '/cancel', { headers, data: { comment: 'Repeated cancellation attempt' } })
      ).status(),
    ).toBe(409);
    expect((await api(costLedger)).rows).toHaveLength(2);
    const grid = await api('/api/projects/' + project.id + '/attendance?' + new URLSearchParams({ from: previous, to: today }));
    const days = grid.labourers.find((p: { partyId: string }) => p.partyId === worker.id).days;
    expect(days[today].locked).toBe(false);
    expect(days[previous].locked).toBe(false);
    await owner.screenshot({ path: info.outputPath('wages-cancelled-desktop.png') });
    // Reversing the payroll leaves the real payment visible as money already paid.
    await owner.goto('/vouchers/' + payment.id);
    await owner.getByRole('button', { name: 'Cancel and reverse', exact: true }).click();
    await cancel.getByLabel('Reason for cancelling (a reversal entry is posted)').fill('Fictional payment reversal');
    await cancel.getByRole('button', { name: 'Cancel document', exact: true }).click();
    await expect(status(owner)).toHaveText('Cancelled');
    expect(await api('/api/labour/' + worker.id + '/balance')).toMatchObject({
      wagesPostedPaise: 0,
      paidPaise: 0,
      advancesPaise: 0,
      balancePaise: 0,
    });
    const cleared = await api(wageLedger);
    expect(cleared.rows).toHaveLength(4);
    expect(cleared.closingPaise).toBe(0);
    // Each running balance must reflect the sequence seen by the office, including both reversals.
    expect(cleared.rows.map((row: { balancePaise: number }) => row.balancePaise)).toEqual([-expectedWages, 50000 - expectedWages, 50000, 0]);
    expect(
      (
        await request.post('/api/vouchers/' + payment.id + '/cancel', { headers, data: { comment: 'Repeated payment cancellation attempt' } })
      ).status(),
    ).toBe(409);
    expect((await api(wageLedger)).rows).toHaveLength(4);
    await owner.goto(
      '/reports?' + new URLSearchParams({ tab: 'ledger', accountId: wagesAccount.id, partyId: worker.id, from: previous, to: today }),
    );
    await expect(owner.getByRole('table', { name: 'Ledger', exact: true })).toBeVisible();
    await owner.screenshot({ path: info.outputPath('wages-reversed-ledger.png') });
  } finally {
    await Promise.all(pages.map((page) => page.context().close()));
  }
});
