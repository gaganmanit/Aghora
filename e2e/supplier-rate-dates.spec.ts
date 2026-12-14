import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for supplier rate checks.');
});
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

const photo = {
  name: 'fictional-delivery.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};

async function call(api: APIRequestContext, path: string, data?: unknown, status = data === undefined ? 200 : 201) {
  const response = data === undefined ? await api.get(path) : await api.post(path, { data });
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

async function attach(api: APIRequestContext, docType: string, docId: string) {
  const response = await api.post('/api/files', { multipart: { docType, docId, file: photo } });
  expect(response.status(), await response.text()).toBe(201);
}

test('respects supplier effective dates at entry and issue without repricing an agreed order', async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local supplier rate checks fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'VD-' + run, name: 'Fictional validity site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'VDC-' + run, name: 'Fictional cement ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
    });
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional validity supplier ' + run, stateCode: '23' });
    const visit = await call(api, '/api/vendors/' + vendor.id + '/verifications', {
      outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional local supplier verification',
    });
    await attach(api, 'vendor_verification', visit.id);
    await call(api, '/api/vendor-verifications/' + visit.id + '/record', {}, 200);
    const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
    const mapping = await call(api, '/api/vendor-items', {
      vendorId: vendor.id, itemId: item.id, ratePaise: 40_000, gstBps: 0, preferredRank: 1, validFrom: tomorrow,
    });
    const indent = await call(api, '/api/indents', {
      projectId: project.id, requiredBy: today, note: 'Fictional cement needed for the full site', lines: [{ itemId: item.id, qty: '100' }],
    });
    // Submitting a draft indent checks the saved version, as the indent form sends it.
    const submitted = await api.post('/api/indents/' + indent.id + '/submit', {
      data: {}, headers: { 'if-match': JSON.stringify(indent.updatedAt) },
    });
    expect(submitted.status(), await submitted.text()).toBe(200);
    await call(api, '/api/indents/' + indent.id + '/approve', {}, 200);
    const approvedIndent = await call(api, '/api/indents/' + indent.id);
    const indentLine = approvedIndent.lines[0];

    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto('/indents/' + indent.id);
    await page.getByRole('link', { name: 'Create purchase order', exact: true }).click();
    await expect(page.getByLabel('Line 1 quantity', { exact: true })).toHaveValue('100');

    const vendorField = page.getByRole('combobox', { name: 'Vendor', exact: true });
    const rate = page.getByLabel('Line 1 rate', { exact: true });
    const date = page.getByLabel('Order date', { exact: true });
    const terms = page.getByRole('textbox', { name: 'Terms', exact: true });
    await expect(date).toHaveValue(today);
    await expect(vendorField).toHaveValue('');
    await expect(rate).toHaveValue('');
    await vendorField.selectOption(vendor.id);
    const later = page.getByText(/^Rate starts /).first();
    await expect(later).toBeVisible();
    await expect(rate).toHaveValue('');
    await later.evaluate(el => el.scrollIntoView({ block: 'center' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('supplier-rate-phone.png'), animations: 'disabled' });
    await date.fill(tomorrow);
    await expect(later).toBeHidden();
    await expect(rate).toHaveValue('');
    await page.getByRole('button', { name: /Use agreed rate/ }).click();
    await expect(rate).toHaveValue('400.00');
    const entered = 'Fictional price includes unloading';
    await rate.fill('389.25');
    await terms.fill(entered);
    await date.fill(today);
    await expect(later).toBeVisible();
    await expect(rate).toHaveValue('389.25');
    await expect(terms).toHaveValue(entered);
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/purchase-orders' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(201);
    const draft = await response.json();
    const retained = {
      vendorId: vendor.id, poDate: today, terms: entered, totalPaise: 3_892_500,
      lines: [{ itemId: item.id, indentLineId: indentLine.id, qty: '100.000', ratePaise: 38_925 }],
    };
    expect(draft).toMatchObject({ ...retained, status: 'draft' });
    const endpoint = '/api/purchase-orders/' + draft.id;
    await expect(page).toHaveURL(new RegExp('/purchase-orders/' + draft.id + '$'));
    await page.setViewportSize({ width: 1440, height: 960 });
    for (const name of ['Submit', 'Verify']) await page.getByRole('button', { name, exact: true }).click();
    const issue = async () => {
      const result = page.waitForResponse(r => new URL(r.url()).pathname === endpoint + '/approve' && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Approve and issue', exact: true }).click();
      return result;
    };
    const refused = await issue();
    expect(refused.status(), await refused.text()).toBe(422);
    const reason = await refused.json();
    expect(reason.code).toBe('VENDOR_RATE_NOT_EFFECTIVE');
    const alert = page.getByRole('alert').filter({ hasText: item.name });
    await expect(alert).toBeVisible();
    await alert.evaluate(el => el.scrollIntoView({ block: 'center' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
    await page.screenshot({ path: info.outputPath('supplier-rate-desktop.png'), animations: 'disabled' });
    expect(await call(api, endpoint)).toMatchObject({ ...retained, status: 'verified', docNo: null, issuedAt: null });
    const correction = await api.patch('/api/vendor-items/' + mapping.id, { data: { validFrom: today, ratePaise: 47_500 } });
    expect(correction.status(), await correction.text()).toBe(200);
    const accepted = await issue();
    expect(accepted.status(), await accepted.text()).toBe(200);
    await expect(page.getByRole('link', { name: 'Record delivery', exact: true })).toBeVisible();
    expect(await call(api, endpoint)).toMatchObject({ ...retained, status: 'posted', docNo: expect.stringMatching(/^PO\//) });
  } finally {
    await api.dispose();
  }
});
