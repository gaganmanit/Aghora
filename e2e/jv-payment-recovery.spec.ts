import { expect, test } from '@playwright/test';

// Each run uses a fictional parcel on an isolated local development project.
test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', actionTimeout: 15000 });

test('recovers a partial JV payment draft after a lost response without a second submission', async ({ page, request, baseURL }, info) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname))
    throw new Error('Only run the JV recovery check on a disposable local ERP.');
  const credentials = { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123' };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local JV recovery fixture' } });
  expect(login.status()).toBe(200);
  const headers = { authorization: 'Bearer ' + (await login.json()).accessToken };
  async function api(path: string, data?: unknown) {
    const response = data === undefined ? await request.get(path, { headers }) : await request.post(path, { headers, data });
    expect(response.status(), await response.text()).toBe(data === undefined ? 200 : 201);
    return response.json();
  }
  const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
  const project = await api('/api/projects', {
    code: 'JV-' + run, name: 'Fictional JV ' + run, type: 'development', stateCode: '23', siteAddress: 'Fictional project, Bhopal',
  });
  const agreement = await api('/api/jv', {
    name: 'Fictional parcel ' + run, village: 'Fictional village', district: 'Bhopal', khasraNos: 'TEST', areaSqft: '1000',
    shareModel: 'area', ownerShareBps: 4000, status: 'active', projectId: project.id, depositPaise: 1_000_000,
    landowners: [{ name: 'Fictional landowner ' + run, shareBps: 10000 }],
    tranches: [{ name: 'Initial deposit', kind: 'deposit', amountPaise: 1_000_000, requires: [] }],
  });
  const tranche = agreement.tranches[0];
  const path = '/api/jv/tranches/' + tranche.id + '/pay';
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(credentials.phone);
  await page.getByLabel('Password', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/jv/' + agreement.id);
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Pay Initial deposit' });
  await dialog.getByRole('textbox', { name: 'Amount', exact: true }).fill('2500');
  const bank = dialog.getByRole('combobox', { name: 'Pay from' });
  const cash = bank.getByRole('option', { name: /1110/ }).first();
  await expect(cash).toBeAttached();
  await bank.selectOption((await cash.getAttribute('value'))!);
  await dialog.getByLabel(/Narration/).fill('Fictional quarter deposit ' + run);
  let committed: string | undefined;
  let key: string | undefined;
  let posts = 0;
  await page.route('**' + path, async route => {
    posts++;
    key = route.request().postDataJSON().requestId;
    const saved = await route.fetch();
    expect(saved.status(), await saved.text()).toBe(201);
    committed = (await saved.json()).voucherId;
    // The transaction has committed. Lose only this response.
    await route.abort('failed');
  });
  await dialog.getByRole('button', { name: 'Create payment' }).click();
  await expect.poll(() => committed).toBeTruthy();
  const link = page.getByRole('link', { name: 'Open voucher', exact: true });
  await expect(link).toHaveAttribute('href', '/vouchers/' + committed);
  expect(key).toMatch(/^[0-9a-f-]{36}$/i);
  expect(posts).toBe(1);
  await expect(page.getByRole('button', { name: 'Create payment' })).toHaveCount(0);
  await link.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('jv-recovery-phone.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.screenshot({ animations: 'disabled', path: info.outputPath('jv-recovery-desktop.png') });
  const lookup = await api('/api/jv/tranches/' + tranche.id + '/payment-requests/' + key);
  expect(lookup).toEqual({ voucherId: committed });
  const saved = await api('/api/jv/' + agreement.id);
  expect(saved.tranches[0]).toMatchObject({
    paidPaise: 0, pendingPaise: 250_000, payments: [{ voucherId: committed, amountPaise: 250_000, status: 'draft' }],
  });
  expect(saved.tranches[0].payments).toHaveLength(1);
  expect(await api('/api/vouchers/' + committed)).toMatchObject({ status: 'draft', journalEntryId: null, projectId: project.id });
  await link.click();
  await expect(page).toHaveURL(new RegExp('/vouchers/' + committed + '$'));
  await expect(page.getByRole('heading', { name: 'Payment voucher (draft)' })).toBeVisible();
  expect(posts).toBe(1);
});
