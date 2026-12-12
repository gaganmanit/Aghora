import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for delivery order recovery.');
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
  cancelled: 'keeps the entered delivery when the office cancels the selected order before saving',
  recorded: 'confirms a completed delivery by reading its receipt after the submit response is lost',
};
for (const [scenario, title] of Object.entries(scenarios)) test(title, async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local delivery order recovery fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'DOC-' + run, name: 'Fictional delivery site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'DOM-' + run, name: 'Fictional bags ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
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

    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    const path = '/purchase-orders/' + order.id;
    await page.goto(path);
    await page.getByRole('link', { name: 'Record delivery', exact: true }).click();
    const quantity = page.getByLabel(item.name + ' received now', { exact: true });
    const challan = page.getByLabel('Challan no.', { exact: true });
    const note = page.getByRole('textbox', { name: 'Note', exact: true });
    await quantity.fill(scenario === 'recorded' ? '100' : '25.125');
    await challan.fill('CH-' + run);
    await note.fill('Fictional load held at gate');
    await page.locator('input[type="file"]').setInputFiles(photo);
    const preview = page.getByRole('img', { name: 'Photo 1', exact: true });
    await expect(preview).toBeVisible();
    const written: string[] = [];
    page.on('request', r => {
      const url = new URL(r.url());
      if (r.method() !== 'GET' && /^\/api\/(grns|files)(\/|$)/.test(url.pathname)) written.push(r.method() + ' ' + url.pathname);
    });
    if (scenario === 'recorded') {
      const vehicle = page.getByLabel('Vehicle no.', { exact: true });
      await vehicle.fill('  mp04 fic777  ');
      let postedId = '';
      let reads = 0;
      await page.route(/\/api\/grns\/[\da-f-]+\/submit$/, async route => {
        const submitted = await route.fetch();
        expect(submitted.status()).toBe(200);
        const saved = await submitted.json();
        expect(saved).toMatchObject({ status: 'posted', purchaseOrderId: order.id });
        postedId = saved.id;
        await route.abort('failed');
      });
      await page.route(/\/api\/grns\/[\da-f-]+$/, async route => {
        const req = route.request();
        if (req.method() === 'GET' && postedId && req.url().endsWith('/' + postedId) && ++reads === 1)
          return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Fictional interrupted receipt lookup' } });
        await route.continue();
      });
      await page.getByRole('button', { name: 'Record delivery', exact: true }).click();
      const recover = page.getByRole('button', { name: 'Check delivery again', exact: true });
      await expect(recover).toBeVisible();
      expect(postedId).toBeTruthy();
      expect(reads).toBe(1);
      await expect(page.getByRole('button', { name: 'Record delivery', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
      await expect(challan).toHaveValue('CH-' + run);
      await expect(quantity).toHaveValue('100');
      await expect(preview).toBeVisible();
      await expect(vehicle).toHaveValue('  mp04 fic777  ');
      await recover.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath('delivery-check-390.png'), animations: 'disabled' });
      await recover.click();
      await expect(page).toHaveURL(new RegExp('/deliveries/' + postedId + '$'));
      await expect(page.getByRole('heading', { name: /^Delivery GRN\// })).toBeVisible();
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(written).toEqual(['POST /api/grns', 'POST /api/files', 'POST /api/grns/' + postedId + '/submit']);
      const saved = await call(api, '/api/grns/' + postedId);
      expect(saved.vehicleNo).toBe('MP04 FIC777');
      expect(saved.attachments).toHaveLength(1);
      expect(await call(api, '/api' + path)).toMatchObject({
        receiptStatus: 'received', receipts: [{ id: postedId, status: 'posted' }], lines: [{ receivedQty: '100.000' }],
      });
      return;
    }
    expect(await call(api, '/api' + path + '/cancel', { comment: 'Fictional duplicate order, office cancellation' }, 200)).toMatchObject({ status: 'cancelled' });
    const result = page.waitForResponse(r => new URL(r.url()).pathname === '/api/grns' && r.request().method() === 'POST');
    const record = page.getByRole('button', { name: 'Record delivery', exact: true });
    await record.click();
    const refused = await result;
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe('PO_NOT_OPEN');
    const alert = page.getByText('Order no longer open for delivery', { exact: true });
    await expect(alert).toBeVisible();
    const retry = page.getByRole('button', { name: 'Check order again', exact: true });
    const check = page.waitForResponse(r => new URL(r.url()).pathname === '/api' + path && r.request().method() === 'GET');
    await retry.click();
    expect((await check).status()).toBe(200);
    await expect(alert).toBeVisible();
    await expect(record).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'Purchase order', exact: true })).toHaveValue(issued.id);
    await expect(quantity).toHaveValue('25.125');
    await expect(challan).toHaveValue('CH-' + run);
    await expect(note).toHaveValue('Fictional load held at gate');
    await expect(preview).toBeVisible();
    expect(written).toEqual(['POST /api/grns']);
    expect(await call(api, '/api/grns?purchaseOrderId=' + order.id)).toEqual([]);
    expect(await call(api, '/api' + path)).toMatchObject({ status: 'cancelled', receipts: [], lines: [{ receivedQty: '0.000' }] });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await alert.evaluate(el => el.scrollIntoView({ block: 'center' }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('cancelled-order-' + width + '.png'), animations: 'disabled' });
    }
  } finally {
    await api.dispose();
  }
});
