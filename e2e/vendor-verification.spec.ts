import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for vendor verification.');
});
test.use({ serviceWorkers: 'block', permissions: ['geolocation'], geolocation: { latitude: 23.2599, longitude: 77.4126 }, viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

const photo = {
  name: 'fictional-visit.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};

async function call(api: APIRequestContext, path: string, data?: unknown, status = data === undefined ? 200 : 201) {
  const response = data === undefined ? await api.get(path) : await api.post(path, { data });
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

test('holds a photographed visit when vendor bank details change and requires a fresh decision', async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local vendor verification fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional site supplier ' + run, stateCode: '23' });
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    const vendorPath = '/api/vendors/' + vendor.id;
    const original = await call(api, vendorPath);
    await page.goto('/vendors/' + vendor.id);
    await page.getByRole('button', { name: 'Record visit', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Record a visit' });
    const addEvidence = async (name: string, note: string) => {
      await drawer.locator('input[type="file"]').setInputFiles({ ...photo, name });
      await drawer.getByRole('button', { name: "Use this phone's location", exact: true }).click();
      await expect(drawer.getByText('Location captured', { exact: true })).toBeVisible();
      await drawer.getByLabel('Note (optional)', { exact: true }).fill(note);
    };
    const mark = drawer.getByRole('button', { name: 'Mark verified', exact: true });
    let records = 0;
    let discards = 0;
    const revisions: Array<string | undefined> = [];
    page.on('request', req => {
      if (req.method() !== 'POST') return;
      const path = new URL(req.url()).pathname;
      if (path === vendorPath + '/verifications') revisions.push(req.postDataJSON().expectedVerificationRevision);
      if (/\/vendor-verifications\/[^/]+\/discard$/.test(path)) discards++;
    });
    await page.route('**/api/vendor-verifications/*/record', async route => {
      if (++records === 1) {
        // The photo is already saved. A different editor changes the fictional supplier.
        const changed = await api.patch('/api/parties/' + vendor.id, {
          data: { bank: { accountNo: 'FICTIONAL-TEST', accountName: 'Fictional reviewed payee', ifsc: 'TEST0000000' } },
        });
        expect(changed.status(), await changed.text()).toBe(200);
      }
      await route.continue();
    });
    await addEvidence('previous-visit.png', 'Visit before supplier change');
    const response = page.waitForResponse(r => r.url().endsWith('/record') && r.request().method() === 'POST');
    await mark.click();
    const rejected = await response;
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).code).toBe('VENDOR_VERIFICATION_STALE');
    const alert = drawer.getByRole('alert').filter({ hasText: 'Vendor details changed' });
    await expect(alert).toBeVisible();
    await expect(mark).toHaveCount(0);
    await alert.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('vendor-change-phone.png'), animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(records).toBe(1);
    expect(discards).toBe(0);
    const current = await call(api, vendorPath);
    expect(current.verificationStatus).toBe('unverified');
    expect(current.verificationRevision).not.toBe(original.verificationRevision);
    expect(current.verifications).toHaveLength(1);
    const prior = current.verifications[0];
    expect(prior).toMatchObject({ status: 'draft', note: 'Visit before supplier change' });
    expect(prior.attachments).toHaveLength(1);
    expect(prior.attachments[0].filename).toBe('previous-visit.png');

    await drawer.getByRole('button', { name: 'Review updated vendor' }).click();
    const restart = drawer.getByRole('button', { name: 'Start a fresh visit' });
    await expect(restart).toBeVisible();
    await expect(drawer).toContainText('TEST0000000');
    await expect(drawer).toContainText('Fictional reviewed payee');
    await expect(drawer).toContainText('••••TEST');
    await expect(drawer).not.toContainText('FICTIONAL-TEST');
    expect(records).toBe(1);
    await page.setViewportSize({ width: 1440, height: 960 });
    await restart.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('vendor-review-desktop.png'), animations: 'disabled' });
    await restart.click();
    await expect(drawer.getByLabel('Note (optional)', { exact: true })).toHaveValue('');
    await expect(drawer.getByText('Location captured', { exact: true })).toHaveCount(0);
    await addEvidence('new-visit.png', 'Fresh visit after review');
    await mark.click();
    await expect(drawer).toBeHidden();
    const saved = await call(api, vendorPath);
    expect(saved.verificationStatus).toBe('verified');
    expect(saved.verification).toMatchObject({ status: 'posted', note: 'Fresh visit after review' });
    expect(saved.verification.id).not.toBe(prior.id);
    expect(saved.verification.attachments).toHaveLength(1);
    expect(saved.verification.attachments[0].filename).toBe('new-visit.png');
    expect(saved.verification.attachments[0].id).not.toBe(prior.attachments[0].id);
    expect(saved.verifications).toHaveLength(2);
    expect(saved.verifications.find((v: {id: string}) => v.id === prior.id).status).toBe('draft');
    expect(revisions).toEqual([original.verificationRevision, current.verificationRevision]);
    expect(records).toBe(2);
    expect(discards).toBe(0);
  } finally {
    await api.dispose();
  }
});
