import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for bill matching.');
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

test('reviews a split bill against accepted goods and restores the balance after discarding the mismatch', async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local bill matching fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'BQR-' + run, name: 'Fictional matching site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'BQC-' + run, name: 'Fictional aggregate test ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
    });
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional matching supplier ' + run, stateCode: '23' });
    const visit = await call(api, '/api/vendors/' + vendor.id + '/verifications', {
      outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional local supplier verification',
    });
    await attach(api, 'vendor_verification', visit.id);
    await call(api, '/api/vendor-verifications/' + visit.id + '/record', {}, 200);
    await call(api, '/api/vendor-items', {
      vendorId: vendor.id, itemId: item.id, ratePaise: 1, gstBps: 0, preferredRank: 1, validFrom: today,
    });
    const order = await call(api, '/api/purchase-orders', {
      vendorId: vendor.id, projectId: project.id, poDate: today,
      lines: [{ itemId: item.id, qty: '100', ratePaise: 1, gstBps: 0 }],
    });
    for (const action of ['submit', 'verify', 'approve']) await call(api, '/api/purchase-orders/' + order.id + '/' + action, {}, 200);
    const issued = await call(api, '/api/purchase-orders/' + order.id);
    const delivery = await call(api, '/api/grns', {
      purchaseOrderId: order.id, grnDate: today, challanNo: 'BQR-' + run,
      lines: [{ poLineId: issued.lines[0].id, receivedQty: '100' }],
    });
    await attach(api, 'grn', delivery.id);
    await call(api, '/api/grns/' + delivery.id + '/submit', {}, 200);

    const accounts: { id: string; code: string }[] = await call(api, '/api/accounts');
    const clearing = accounts.find(a => a.code === '2170');
    expect(clearing).toBeDefined();
    const endpoint = '/api/purchase-bills';
    const bill = (number: string, quantities: string[]) => call(api, endpoint, {
      partyId: vendor.id, projectId: project.id, billNo: number + run, billDate: today, placeOfSupply: '23', purchaseOrderId: order.id,
      lines: quantities.map((qty, i) => ({
        poLineId: issued.lines[0].id, description: 'Fictional split ' + (i + 1),
        accountId: clearing!.id, unit: 'bag', ratePaise: 1, gstBps: 0, qty,
      })),
    });
    const prior = await bill('BP-', ['60']);
    const split = await bill('BS-', ['60000000000.123', '60000000000.456']);
    const total = '120000000060.579';
    expect(split.match).toMatchObject({
      status: 'qty_mismatch',
      lines: [{ billQty: '60000000000.123', billedTotalQty: total }, { billQty: '60000000000.456', billedTotalQty: total }],
    });
    const billable = '/api/purchase-orders/' + order.id + '/billable';
    expect(await call(api, billable)).toMatchObject({ lines: [{ billedQty: total, billableQty: '0.000' }] });

    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto('/bills/' + split.id);
    const match = page.getByText('3-way match', { exact: true }).first();
    await expect(match).toBeVisible();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : 844 });
      await match.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.evaluate(() => window.scrollBy(0, -85));
      for (const qty of [total, '120000000000.579', '60000000000.123', '60000000000.456']) {
        await expect.poll(() => page.evaluate(q => document.body.innerText.replace(/,/g, '').includes(q), qty)).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const review = page.getByRole('region', { name: '3-way match' });
      if (width === 1440) {
        const table = review.getByRole('table');
        await expect(table).toBeVisible();
        expect(await table.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth + 1)).toBe(true);
      } else {
        await expect(review.getByRole('article', { name: 'Match for bill line 1' })).toBeVisible();
        await expect(review.getByRole('table')).toHaveCount(0);
      }
      if (width !== 320) await page.screenshot({ path: info.outputPath('bill-match-' + width + '.png'), animations: 'disabled' });
    }
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Discard this draft?', exact: true });
    const discarded = page.waitForResponse(r => new URL(r.url()).pathname === endpoint + '/' + split.id + '/discard' && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Discard draft', exact: true }).click();
    expect((await discarded).status()).toBe(200);
    await page.goto('/bills/' + split.id);
    await expect(page.getByText('Including this cancelled bill', { exact: true })).toBeVisible();
    await expect(page.getByText(/This cancelled bill is excluded from live totals/)).toBeVisible();
    await expect(page.getByText(/Approving needs a reason/)).toHaveCount(0);
    expect(await call(api, endpoint + '/' + split.id)).toMatchObject({ status: 'cancelled' });
    expect(await call(api, endpoint + '/' + prior.id)).toMatchObject({ status: 'draft', match: { status: 'matched', lines: [{ billedTotalQty: '60.000' }] } });
    expect(await call(api, billable)).toMatchObject({ lines: [{ billedQty: '60.000', billableQty: '40.000' }] });
    expect(await call(api, '/api/purchase-orders/' + order.id)).toMatchObject({ status: 'posted', lines: [{ receivedQty: '100.000', billedQty: '60.000' }] });
  } finally {
    await api.dispose();
  }
});
