import { expect, test, type Page } from '@playwright/test';

// Every person, site and accounting record is a fictional local test fixture.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Retention release requires the isolated local ERP.');
});
test.use({ actionTimeout: 15000, serviceWorkers: 'block' });

async function choose(page: Page, name: string, text: string) {
  const control = page.getByRole('combobox', { name, exact: true });
  const option = control.locator('option').filter({ hasText: text }).first();
  await expect(option).toBeAttached();
  await control.selectOption((await option.getAttribute('value'))!);
}

test('previews project retention, preserves a saved release and prevents releasing its credit twice', async ({ page, request }, info) => {
  const run = Date.now().toString(36).toUpperCase();
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const ownerPhone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  const ownerPassword = process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123';
  const login = async (phone: string, password: string) => {
    const response = await request.post('/api/auth/login', { data: { phone, password, device: 'Retention release fixture' } });
    expect(response.status()).toBe(200);
    return (await response.json()).accessToken as string;
  };
  const ownerToken = await login(ownerPhone, ownerPassword);
  const api = async (token: string, path: string, data?: unknown, expected = data === undefined ? 200 : 201) => {
    const headers = { authorization: 'Bearer ' + token };
    const response = data === undefined ? await request.get(path, { headers }) : await request.post(path, { headers, data });
    expect(response.status(), await response.text()).toBe(expected);
    return response.json();
  };
  const randomPhone = () => '95' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const maker = { name: 'Retention accountant ' + run, phone: randomPhone(), password: 'fixture-retention-1', role: 'accountant' };
  const reviewer = { name: 'Retention manager ' + run, phone: randomPhone(), password: 'fixture-retention-1', role: 'manager' };
  await api(ownerToken, '/api/users', maker);
  await api(ownerToken, '/api/users', reviewer);
  const makerToken = await login(maker.phone, maker.password);
  const reviewerToken = await login(reviewer.phone, reviewer.password);
  const project = await api(ownerToken, '/api/projects', {
    code: 'RET-' + run, name: 'Retention test site ' + run, type: 'turnkey', stateCode: '23', siteAddress: 'Fictional completed site, Bhopal',
  });
  const contractor = await api(ownerToken, '/api/parties', { type: 'contractor', name: 'Retention civil works ' + run });
  const accounts = await api(ownerToken, '/api/accounts');
  const account = (key: string) => accounts.find((a: { systemKey: string }) => a.systemKey === key);
  const retention = account('2150');
  const expense = account('5100');
  const cash = account('1110');
  expect(retention && expense && cash).toBeTruthy();
  const act = (token: string, id: string, action: string, data: object = {}) => api(token, '/api/vouchers/' + id + '/' + action, data, 200);
  const approved = async (id: string) => {
    await act(makerToken, id, 'submit');
    await act(reviewerToken, id, 'verify');
    return act(ownerToken, id, 'approve');
  };
  const handover = await api(reviewerToken, '/api/handovers', {
    projectId: project.id, unit: 'Completed test unit', handoverDate: '2024-01-01', receivedBy: 'Fictional recipient', dlpMonths: 12,
    checklist: [{ label: 'Keys delivered', handed: true }],
  });
  await api(reviewerToken, '/api/handovers/' + handover.id + '/submit', {}, 200);
  await api(ownerToken, '/api/handovers/' + handover.id + '/approve', {}, 200);
  const source = await api(makerToken, '/api/vouchers', {
    type: 'journal', date: today, projectId: project.id, narration: 'Fixture retention withheld ' + run,
    lines: [
      { accountId: expense.id, projectId: project.id, debitPaise: 100000 },
      { accountId: retention.id, projectId: project.id, partyId: contractor.id, creditPaise: 100000 },
    ],
  });
  await approved(source.id);
  // The defect period can end after site work has already closed.
  // Pass 10, 3.6: a close goes through the check; with retention held, the owner gives a reason.
  const closed = await request.post('/api/projects/' + project.id + '/close', {
    headers: { authorization: 'Bearer ' + ownerToken }, data: { reason: 'Site work over; retention held to the end of the defect period (fictional)' },
  });
  expect(closed.status()).toBe(200);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(maker.phone);
  await page.getByLabel('Password').fill(maker.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/vouchers?new=payment');
  await choose(page, 'Paid from', cash.code);
  await choose(page, 'Party', contractor.name);
  await page.getByLabel('Release retention', { exact: true }).check();
  await choose(page, 'Project', project.code);
  await page.getByLabel(/^Amount/).fill('1100');
  await page.getByLabel('Narration', { exact: true }).fill('Fixture partial retention release ' + run);
  await expect(page.getByText('Held on date', { exact: true })).toBeVisible();
  await expect(page.getByText('Available to release', { exact: true })).toBeVisible();
  await expect(page.getByText('Held on date', { exact: true }).locator('..')).toContainText('₹1,000.00');
  await expect(page.getByText('Available to release', { exact: true }).locator('..')).toContainText('₹1,000.00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByText('Exceeds available retention', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('retention-exceeded-mobile.png'), animations: 'disabled' });

  // A global width check misses text clipped by a child with overflow:hidden.
  await page.setViewportSize({ width: 320, height: 740 });
  const preview = page.getByRole('region', { name: 'Posting preview' });
  await expect(preview).toContainText(contractor.name);
  const clipped = () => preview.locator('li, li span').evaluateAll((nodes) => nodes
    .filter((n) => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1)
    .map((n) => n.textContent));
  expect(await clipped()).toEqual([]);
  await expect(page.getByText(/Closed project/)).toBeVisible();
  await preview.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  await expect.poll(async () => {
    const section = await preview.boundingBox();
    const button = await save.boundingBox();
    return !!section && !!button && section.y + section.height <= button.y;
  }).toBe(true);
  await page.screenshot({ path: info.outputPath('retention-posting-phone.png'), animations: 'disabled' });
  await page.getByLabel(/^Amount/).fill('400');
  await expect(page.getByText('Exceeds available retention', { exact: true })).toBeHidden();
  const created = page.waitForResponse((r) => r.url().endsWith('/api/vouchers') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const payment = await (await created).json();
  await expect(page).toHaveURL(new RegExp('/vouchers/' + payment.id));
  expect(payment.lines).toContainEqual(expect.objectContaining({ accountId: retention.id, partyId: contractor.id, projectId: project.id, debitPaise: 40000 }));
  expect(payment.lines).toContainEqual(expect.objectContaining({ accountId: cash.id, creditPaise: 40000 }));
  await page.reload();
  await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
  await expect(page.getByLabel('Release retention', { exact: true })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Party', exact: true })).toHaveValue(contractor.id);
  await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(project.id);
  await expect(page.getByLabel(/^Amount/)).toHaveValue('400.00');
  await page.setViewportSize({ width: 1440, height: 950 });
  await expect(page.getByText('Held on date', { exact: true }).locator('..')).toContainText('₹1,000.00');
  await page.screenshot({ path: info.outputPath('retention-restored-desktop.png'), animations: 'disabled' });
  const updated = page.waitForResponse((r) => r.url().endsWith('/api/vouchers/' + payment.id) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await updated).ok()).toBe(true);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'fictional-retention-receipt.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  });
  await expect(page.getByRole('img', { name: 'fictional-retention-receipt.png' })).toBeVisible();
  const submitted = page.waitForResponse((r) => r.url().endsWith('/api/vouchers/' + payment.id + '/submit'));
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  expect((await submitted).ok()).toBe(true);
  await act(reviewerToken, payment.id, 'verify');
  await act(ownerToken, payment.id, 'approve');
  const gatePath = '/api/dlp/retention-gate?' + new URLSearchParams({ projectId: project.id, contractorId: contractor.id, asOf: today });
  expect(await api(makerToken, gatePath)).toMatchObject({ blocked: false, heldPaise: 60000, availablePaise: 60000 });
  const rejected = await request.post('/api/vouchers/' + source.id + '/cancel', {
    headers: { authorization: 'Bearer ' + ownerToken }, data: { date: today, comment: 'Attempt to reverse already released credit' },
  });
  expect(rejected.status()).toBe(422);
  expect((await rejected.json()).code).toBe('RETENTION_EXCEEDED');
  expect((await api(ownerToken, '/api/vouchers/' + source.id)).status).toBe('posted');
  await act(ownerToken, payment.id, 'cancel', { date: today, comment: 'Fixture release reversal' });
  await act(ownerToken, source.id, 'cancel', { date: today, comment: 'Fixture withholding reversal' });
  expect(await api(makerToken, gatePath)).toMatchObject({ heldPaise: 0, availablePaise: 0 });
  const ledger = await api(makerToken, '/api/reports/ledger?' + new URLSearchParams({ accountId: retention.id, projectId: project.id, partyId: contractor.id, from: today, to: today }));
  expect(ledger.rows).toHaveLength(4);
  expect(ledger.closingPaise).toBe(0);
});
