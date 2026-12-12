import { expect, test, type APIRequestContext, type PlaywrightTestArgs, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for asset transfer checks.');
});
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

const photo = {
  name: 'fictional-asset.png', mimeType: 'image/png',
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

async function withAsset(
  { page, request, playwright }: Pick<PlaywrightTestArgs & PlaywrightWorkerArgs, 'request' | 'playwright' | 'page'>, info: TestInfo,
  exercise: (fixture: {
    api: APIRequestContext; path: string; detail: () => Promise<any>; holder: { custodianType: string; custodianUserId: string };
    to: { id: string }; today: string;
  }) => Promise<void>,
) {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local asset transfer fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const owner = await call(api, '/api/me');
    const site = (suffix: string) => call(api, '/api/projects', {
      code: 'AT' + suffix + '-' + run, name: 'Fictional tool site ' + suffix + ' ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const from = await site('A'), to = await site('B');
    const holder = { custodianType: 'user', custodianUserId: owner.id };
    const asset = await call(api, '/api/assets', {
      source: 'direct', name: 'Fictional mixer ' + run, category: 'tool', qty: 2,
      costPaise: 15000, acquiredOn: today, projectId: from.id, ...holder,
    });
    const path = '/assets/' + asset.id;
    const detail = () => call(api, '/api' + path);
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await exercise({ api, path, detail, holder, to, today });
  } finally {
    await api.dispose();
  }
}

test('keeps original evidence after a transfer and records only a new inspection at the destination', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ api, path, detail, holder, to, today }) => {
    const draft = await call(api, '/api' + path + '/verifications', {
      foundQty: 1, condition: 'damaged', note: 'Fictional count before transfer',
    });
    await attach(api, 'asset_verification', draft.id);
    await page.goto(path);
    const record = page.getByRole('button', { name: 'Record check-in', exact: true });
    await expect(record).toBeVisible();
    await call(api, '/api' + path + '/transfer', { date: today, toProjectId: to.id, ...holder }, 200);
    const attempts: string[] = [];
    page.on('request', r => {
      const url = new URL(r.url());
      if (r.method() !== 'GET' && /^\/api\/(assets|asset-verifications|files)(\/|$)/.test(url.pathname)) attempts.push(r.method() + ' ' + url.pathname);
    });
    const endpoint = '/api/asset-verifications/' + draft.id + '/record';
    const response = page.waitForResponse(r => new URL(r.url()).pathname === endpoint);
    await record.click();
    const denied = await response;
    expect(denied.status()).toBe(409);
    expect((await denied.json()).code).toBe('ASSET_CHECK_IN_STALE');
    await page.reload();
    const stale = page.getByText('Check-in belongs to an earlier site assignment', { exact: true });
    await expect(stale).toBeVisible();
    await expect(page.getByText('Fictional count before transfer', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Discard draft', exact: true })).toBeVisible();
    await expect(record).toHaveCount(0);
    expect(attempts).toEqual(['POST ' + endpoint]);
    const current = await detail();
    expect(current).toMatchObject({
      projectId: to.id, condition: 'active', lastVerifiedOn: null,
      verifications: [{ id: draft.id, status: 'draft', stale: true }],
    });
    expect(current.verifications[0].attachments).toHaveLength(1);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await stale.evaluate(el => el.scrollIntoView({ block: 'center' }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('asset-transfer-' + width + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Check in', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Note (optional)' }).fill('Fictional count after transfer');
    await dialog.locator('input[type="file"]').setInputFiles(photo);
    const body = page.waitForRequest(req => new URL(req.url()).pathname === '/api' + path + '/verifications' && req.method() === 'POST');
    await dialog.getByRole('button', { name: 'Record check-in', exact: true }).click();
    expect((await body).postDataJSON()).toMatchObject({ expectedProjectId: to.id, expectedTransferId: current.transferId });
    await expect(dialog).toHaveCount(0);
    await expect(stale).toBeVisible();
    const after = await detail();
    expect(after).toMatchObject({ condition: 'active', lastVerifiedOn: today });
    expect(after.verifications).toHaveLength(2);
    expect(after.verifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: draft.id, status: 'draft', stale: true }),
      expect.objectContaining({ note: 'Fictional count after transfer', status: 'posted', foundQty: 2 }),
    ]));
    const recorded = after.verifications.find((v: { status: string }) => v.status === 'posted');
    expect(recorded.attachments).toHaveLength(1);
    expect(attempts).toEqual([
      'POST ' + endpoint,
      'POST /api' + path + '/verifications',
      'POST /api/files',
      'POST /api/asset-verifications/' + recorded.id + '/record',
    ]);
  });
});

test('finishes a saved inspection after the second photograph fails without repeating the first', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ path, detail }) => {
    await page.goto(path);
    await page.getByRole('button', { name: 'Check in', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Note (optional)' }).fill('Fictional inspection with two photos');
    const picker = dialog.locator('input[type="file"]');
    await picker.setInputFiles(photo);
    await picker.setInputFiles({ ...photo, name: 'fictional-detail.png' });
    const uploads: string[] = [];
    await page.route('**/api/files', async route => {
      const file = route.request().postDataBuffer()?.toString('latin1').match(/filename="([^"]+)"/)?.[1];
      uploads.push(file ?? 'unknown');
      if (uploads.length === 2) return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Synthetic interrupted upload' } });
      await route.continue();
    });
    const writes: string[] = [];
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (req.method() === 'POST' && path.includes('verifications')) writes.push(path);
    });
    await dialog.getByRole('button', { name: 'Record check-in', exact: true }).click();
    const check = dialog.getByRole('button', { name: 'Check status', exact: true });
    await expect(check).toBeVisible();
    const first = await detail();
    expect(first.verifications).toHaveLength(1);
    const draft = first.verifications[0];
    expect(draft).toMatchObject({ status: 'draft', attachments: [{ filename: photo.name }] });
    await expect(dialog.getByRole('img', { name: 'Photo 2' })).toBeVisible();
    await check.click();
    const finish = dialog.getByRole('button', { name: 'Finish saved check-in', exact: true });
    await expect(finish).toBeVisible();
    expect(writes).toEqual(['/api' + path + '/verifications']);
    expect(uploads).toEqual([photo.name, 'fictional-detail.png']);
    await finish.click();
    await expect(dialog).toHaveCount(0);
    expect(uploads).toEqual([photo.name, 'fictional-detail.png', 'fictional-detail.png']);
    expect(writes).toEqual(['/api' + path + '/verifications', '/api/asset-verifications/' + draft.id + '/record']);
    const after = await detail();
    expect(after.verifications).toMatchObject([{ id: draft.id, status: 'posted' }]);
    expect(after.verifications[0].attachments.map((f: { filename: string }) => f.filename).sort()).toEqual([photo.name, 'fictional-detail.png'].sort());
  });
});
