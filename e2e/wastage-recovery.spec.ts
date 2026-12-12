import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for wastage recovery.');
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

const scenarios = {
  interrupted: 'keeps both wastage photos when the second upload fails on an existing draft',
  detail: 'checks the displayed wastage revision before sending a draft for approval',
  competing: 'preserves two local wastage photos when another tab edits the same draft',
};
for (const [scenario, title] of Object.entries(scenarios)) test(title, async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local wastage fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'WST-' + run, name: 'Fictional delivery site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'WIT-' + run, name: 'Fictional bags ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
    });
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional delivery supplier ' + run, stateCode: '23' });
    const visit = await call(api, '/api/vendors/' + vendor.id + '/verifications', {
      outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional local supplier verification',
    });
    await attach(api, 'vendor_verification', visit.id);
    await call(api, '/api/vendor-verifications/' + visit.id + '/record', {}, 200);
    await call(api, '/api/vendor-items', {
      vendorId: vendor.id, itemId: item.id, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today,
    });
    const order = await call(api, '/api/purchase-orders', {
      vendorId: vendor.id, projectId: project.id, poDate: today,
      lines: [{ itemId: item.id, qty: '100', ratePaise: 40000, gstBps: 0 }],
    });
    for (const action of ['submit', 'verify', 'approve']) await call(api, '/api/purchase-orders/' + order.id + '/' + action, {}, 200);
    const issued = await call(api, '/api/purchase-orders/' + order.id);

    const delivery = await call(api, '/api/grns', {
      purchaseOrderId: order.id, grnDate: today, challanNo: 'WST-' + run,
      lines: [{ poLineId: issued.lines[0].id, receivedQty: '100' }],
    });
    await attach(api, 'grn', delivery.id);
    await call(api, '/api/grns/' + delivery.id + '/submit', {}, 200);

    const draft = await call(api, '/api/wastage', {
      projectId: project.id, wastageDate: today, itemId: item.id, qty: '2', reason: 'handling', note: 'Bags damaged in transit',
    });
    const path = '/api/wastage/' + draft.id;
    const edit = '/stock-control/wastage/' + draft.id + '/edit';
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    if (scenario === 'detail') {
      await attach(api, 'wastage', draft.id);
      await page.goto('/stock-control/wastage/' + draft.id);
      const send = page.getByRole('button', { name: 'Send for approval', exact: true });
      await expect(send).toBeVisible();
      const fresh = await api.patch(path, { data: { note: 'Updated from site ' + run } });
      expect(fresh.status()).toBe(200);
      const action = page.waitForResponse(r => r.url().endsWith(path + '/submit') && r.request().method() === 'POST');
      await send.click();
      const result = await action;
      expect(result.status()).toBe(409);
      expect(result.request().headers()['if-match']).toBe(JSON.stringify(draft.updatedAt));
      expect((await result.json()).code).toBe('WASTAGE_CHANGED');
      await expect(page.getByText('Updated from site ' + run, { exact: true })).toBeVisible();
      expect((await call(api, path)).status).toBe('draft');
      return;
    }
    await page.goto(edit);
    const note = page.getByRole('textbox', { name: 'What happened' });
    const qty = page.getByRole('textbox', { name: 'Quantity lost' });
    const submit = page.getByRole('button', { name: 'Send for approval', exact: true });
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    const file = page.locator('input[type=file]');
    const edited = 'On-site transfer damage ' + run;
    await note.fill(edited);
    await qty.fill('3');
    await file.setInputFiles([{ ...photo, name: 'first-bag.png' }, { ...photo, name: 'second-bag.png' }]);
    await expect(page.getByRole('img', { name: 'Photo 2', exact: true })).toBeVisible();
    const writes: string[] = [];
    const versions: (string | undefined)[] = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (req.method() !== 'GET' && (url.pathname === '/api/files' || url.pathname.startsWith('/api/wastage'))) {
        writes.push(req.method() + ' ' + url.pathname);
        if (url.pathname.startsWith(path)) versions.push(req.headers()['if-match']);
      }
    });
    if (scenario === 'competing') {
      const other = await page.context().newPage();
      try {
        await other.goto(edit);
        await other.getByRole('textbox', { name: 'What happened' }).fill('Office confirmed ' + run);
        await other.getByRole('button', { name: 'Save draft', exact: true }).click();
        await expect(other).toHaveURL(new RegExp('/stock-control/wastage/' + draft.id + '$'));
      } finally { await other.close(); }
      const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(path));
      await save.click();
      const refused = await response;
      expect(refused.status()).toBe(409);
      expect((await refused.json()).code).toBe('WASTAGE_CHANGED');
      await expect(note).toHaveValue(edited);
      await expect(page.getByRole('img', { name: 'Photo 2', exact: true })).toBeVisible();
      await expect(submit).toBeDisabled();
      expect(writes).toEqual(['PATCH ' + path]);
      expect(versions).toEqual([JSON.stringify(draft.updatedAt)]);
      expect(await call(api, path)).toMatchObject({ status: 'draft', note: 'Office confirmed ' + run, attachments: [] });
      return;
    }
    // Let the first photo go through the real browser. Interrupt just the second request.
    let uploads = 0;
    await page.route('**/api/files', async route => {
      if (++uploads === 2) return route.abort('failed');
      return route.continue();
    });
    const failed = page.waitForEvent('requestfailed', r => new URL(r.url()).pathname === '/api/files');
    await submit.click();
    await failed;
    const remove = page.getByRole('button', { name: 'Remove photo 1', exact: true });
    await expect(remove).toHaveCount(0);
    const check = page.getByRole('button', { name: 'Check saved wastage', exact: true });
    await expect(check).toBeVisible();
    const initial = await call(api, path);
    expect(initial).toMatchObject({ status: 'draft', note: edited, attachments: [{ filename: 'first-bag.png' }] });
    await expect(note).toHaveValue(edited);
    await expect(qty).toHaveValue('3');
    await expect(submit).toBeDisabled();
    await check.click();
    const resume = page.getByRole('button', { name: 'Continue saved wastage', exact: true });
    await expect(resume).toBeVisible();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await resume.evaluate(el => el.scrollIntoView({ block: 'center' }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('wastage-recovery-' + width + '.png'), animations: 'disabled' });
    }
    await resume.click();
    await expect(remove).toHaveCount(0);
    await expect(submit).toBeEnabled();
    expect(writes).toEqual(['PATCH ' + path, 'POST /api/files', 'POST /api/files']);
    const patch = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(path));
    await submit.click();
    const changed = await (await patch).json();
    await expect(page).toHaveURL(new RegExp('/stock-control/wastage/' + draft.id + '$'));
    expect(writes).toEqual(['PATCH ' + path, 'POST /api/files', 'POST /api/files', 'PATCH ' + path, 'POST /api/files', 'POST ' + path + '/submit']);
    expect(versions).toEqual([draft.updatedAt, initial.updatedAt, changed.updatedAt].map(v => JSON.stringify(v)));
    const saved = await call(api, path);
    expect(saved).toMatchObject({ status: 'submitted', note: edited, projectId: project.id, itemId: item.id });
    expect(saved.attachments.map((a: { filename: string }) => a.filename).sort()).toEqual(['first-bag.png', 'second-bag.png']);
    expect(Number(saved.onHandQty)).toBe(100);
  } finally { await api.dispose(); }
});
