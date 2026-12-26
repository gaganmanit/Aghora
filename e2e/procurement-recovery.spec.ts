import { expect, test, type APIRequestContext } from '@playwright/test';

// Every mutation belongs to a new fictional site on the isolated local ERP.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for procurement recovery.');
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

test('reorders only undelivered indent quantities after a partial rejected delivery and short close', async ({ page, request, playwright }, info) => {
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local procurement recovery fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'PR-' + run, name: 'Fictional reorder site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'PRC-' + run, name: 'Fictional recovery cement ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
    });
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional reorder supplier ' + run, stateCode: '23' });
    const visit = await call(api, '/api/vendors/' + vendor.id + '/verifications', {
      outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional local supplier verification',
    });
    await attach(api, 'vendor_verification', visit.id);
    await call(api, '/api/vendor-verifications/' + visit.id + '/record', {}, 200);
    await call(api, '/api/vendor-items', {
      vendorId: vendor.id, itemId: item.id, ratePaise: 40_000, gstBps: 0, preferredRank: 1, validFrom: today,
    });
    const indent = await call(api, '/api/indents', {
      projectId: project.id, requiredBy: today, note: 'Fictional cement needed for the full site', lines: [{ itemId: item.id, qty: '100' }],
    });
    const submitted = await api.post('/api/indents/' + indent.id + '/submit', {
      data: {}, headers: { 'if-match': JSON.stringify(indent.updatedAt) },
    });
    expect(submitted.status(), await submitted.text()).toBe(200);
    await call(api, '/api/indents/' + indent.id + '/approve', {}, 200);
    const approvedIndent = await call(api, '/api/indents/' + indent.id);
    const indentLine = approvedIndent.lines[0];
    const order = await call(api, '/api/purchase-orders', {
      vendorId: vendor.id, projectId: project.id, poDate: today,
      lines: [{ itemId: item.id, qty: '100', ratePaise: 40_000, gstBps: 0, indentLineId: indentLine.id }],
    });
    for (const action of ['submit', 'verify', 'approve']) await call(api, '/api/purchase-orders/' + order.id + '/' + action, {}, 200);
    const issued = await call(api, '/api/purchase-orders/' + order.id);
    const delivery = await call(api, '/api/grns', {
      purchaseOrderId: order.id, grnDate: today, challanNo: 'PR-' + run,
      lines: [{ poLineId: issued.lines[0].id, receivedQty: '45', rejectedQty: '5', rejectReason: 'Fictional damaged bags, rejected at site' }],
    });
    await attach(api, 'grn', delivery.id);
    await call(api, '/api/grns/' + delivery.id + '/submit', {}, 200);
    expect(await call(api, '/api/purchase-orders/' + order.id)).toMatchObject({
      status: 'posted', receiptStatus: 'partial', lines: [{ qty: '100.000', receivedQty: '40.000', rejectedQty: '5.000' }],
    });
    expect(await call(api, '/api/indents/' + indent.id)).toMatchObject({ orderStatus: 'ordered', lines: [{ orderedQty: '100.000' }] });

    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto('/purchase-orders/' + order.id);
    await page.getByRole('button', { name: 'Short-close', exact: true }).click();
    const close = page.getByRole('dialog', { name: 'Short-close this order?', exact: true });
    await close.getByLabel('Reason', { exact: true }).fill('Fictional supplier cannot deliver the remaining bags');
    await close.getByRole('button', { name: 'Short-close', exact: true }).click();
    await expect(close).toBeHidden();
    expect(await call(api, '/api/purchase-orders/' + order.id)).toMatchObject({ status: 'posted', receiptStatus: 'short_closed' });
    await page.goto('/indents/' + indent.id);
    await expect(page.getByRole('heading', { name: 'Indent ' + approvedIndent.docNo, exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('reorder-indent-phone.png'), animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const createOrder = page.getByRole('link', { name: 'Create purchase order', exact: true });
    await expect(createOrder).toBeVisible();
    const released = await call(api, '/api/indents/' + indent.id);
    expect(released).toMatchObject({ status: 'posted', orderStatus: 'partial', lines: [{ qty: '100.000', orderedQty: '40.000' }] });
    expect(released.orders).toContainEqual(expect.objectContaining({ id: order.id, status: 'posted', receiptStatus: 'short_closed' }));
    await createOrder.click();
    const quantity = page.getByLabel('Line 1 quantity', { exact: true });
    await expect(quantity).toHaveValue('60');
    await expect(page.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue(vendor.id);
    await expect(page.getByRole('combobox', { name: 'Line 1 item', exact: true })).toHaveValue(item.id);
    await page.setViewportSize({ width: 1440, height: 960 });
    await quantity.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('reorder-quantity-desktop.png'), animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/purchase-orders' && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const savedResponse = await saved;
    expect(savedResponse.status(), await savedResponse.text()).toBe(201);
    const replacement = await savedResponse.json();
    await expect(page).toHaveURL(new RegExp('/purchase-orders/' + replacement.id + '$'));
    expect(replacement).toMatchObject({ status: 'draft', projectId: project.id, vendorId: vendor.id, lines: [{ itemId: item.id, qty: '60.000', indentLineId: indentLine.id }] });
    expect(replacement.id).not.toBe(order.id);
    expect(await call(api, '/api/indents/' + indent.id)).toMatchObject({ orderStatus: 'ordered', lines: [{ orderedQty: '100.000' }] });

    await call(api, '/api/purchase-orders/' + replacement.id + '/discard', {}, 200);
    await page.goto('/indents/' + indent.id);
    await expect(page.getByRole('link', { name: 'Create purchase order', exact: true })).toBeVisible();
    expect(await call(api, '/api/indents/' + indent.id)).toMatchObject({ orderStatus: 'partial', lines: [{ orderedQty: '40.000' }] });
    expect(await call(api, '/api/purchase-orders/' + replacement.id)).toMatchObject({ status: 'cancelled', lines: [{ qty: '60.000', indentLineId: indentLine.id }] });
    expect(await call(api, '/api/purchase-orders/' + order.id)).toMatchObject({ status: 'posted', receiptStatus: 'short_closed', lines: [{ receivedQty: '40.000', rejectedQty: '5.000' }] });
    // Two purchasing staff opening the same approved balance need to review each other's saves.
    await page.getByRole('link', { name: 'Create purchase order', exact: true }).click();
    await expect(quantity).toHaveValue('60');
    const competing = await page.context().newPage();
    await competing.setViewportSize({ width: 390, height: 844 });
    await competing.goto(page.url());
    const secondQty = competing.getByLabel('Line 1 quantity', { exact: true });
    await expect(secondQty).toHaveValue('60');
    const note = competing.getByRole('textbox', { name: 'Note for the approver (optional)', exact: true });
    const terms = competing.getByRole('textbox', { name: 'Terms', exact: true });
    const notes = 'Fictional replacement ' + run;
    await note.fill(notes);
    await terms.fill('Fictional delivery to the site gate');
    const saves: Array<string | undefined> = [];
    competing.on('request', req => {
      if (new URL(req.url()).pathname === '/api/purchase-orders' && req.method() === 'POST') saves.push(req.postDataJSON().lines[0].expectedOrderedQty);
    });
    const saveOrder = async (tab: typeof page) => {
      const response = tab.waitForResponse(r => new URL(r.url()).pathname === '/api/purchase-orders' && r.request().method() === 'POST');
      await tab.getByRole('button', { name: 'Save draft', exact: true }).click();
      return response;
    };
    await quantity.fill('25');
    const first = await saveOrder(page);
    expect(first.status(), await first.text()).toBe(201);
    const stale = await saveOrder(competing);
    expect(stale.status()).toBe(409);
    expect((await stale.json()).code).toBe('INDENT_ALLOCATION_CHANGED');
    const confirm = competing.getByRole('button', { name: 'Confirm current allocation', exact: true });
    await expect(confirm).toBeVisible();
    await expect(competing.getByText('Indent allocation changed', { exact: true })).toBeVisible();
    await expect(competing.getByRole('checkbox', { name: 'I intend to order the additional quantity' })).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(competing.getByRole('link', { name: 'Draft purchase order', exact: true })).toHaveCount(1);
    await expect(competing.locator('a[href="/purchase-orders/' + replacement.id + '"]')).toHaveCount(0);
    await expect(secondQty).toHaveValue('60');
    await expect(note).toHaveValue(notes);
    await expect(terms).toHaveValue('Fictional delivery to the site gate');
    await expect(competing.getByRole('combobox', { name: 'Vendor', exact: true })).toHaveValue(vendor.id);
    expect(saves).toEqual(['40.000']);
    expect(await call(api, '/api/indents/' + indent.id)).toMatchObject({ orderStatus: 'partial', lines: [{ orderedQty: '65.000' }] });
    await confirm.scrollIntoViewIfNeeded();
    expect(await competing.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await competing.screenshot({ path: info.outputPath('order-conflict-phone.png'), animations: 'disabled' });
    await competing.setViewportSize({ width: 1440, height: 960 });
    await confirm.scrollIntoViewIfNeeded();
    await competing.screenshot({ path: info.outputPath('order-conflict-desktop.png'), animations: 'disabled' });
    await secondQty.fill('35');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(competing.getByText('The linked indent has changed', { exact: true })).toHaveCount(0);
    await expect(secondQty).toHaveValue('35');
    await expect(note).toHaveValue(notes);
    await expect(terms).toHaveValue('Fictional delivery to the site gate');
    expect(saves).toHaveLength(1);
    const second = await saveOrder(competing);
    expect(second.status(), await second.text()).toBe(201);
    expect(saves).toEqual(['40.000', '65.000']);
    expect(await second.json()).toMatchObject({ status: 'draft', notes, terms: 'Fictional delivery to the site gate', lines: [{ qty: '35.000', ratePaise: 40000, indentLineId: indentLine.id }] });
    expect(await call(api, '/api/indents/' + indent.id)).toMatchObject({ orderStatus: 'ordered', lines: [{ orderedQty: '100.000' }] });
    await competing.close();
    const stock = await call(api, '/api/stock/balances?projectId=' + project.id);
    expect(stock.filter((row: { itemId: string }) => row.itemId === item.id)).toEqual([
      expect.objectContaining({ projectId: project.id, itemId: item.id, qty: '40.000', valuePaise: 1_600_000 }),
    ]);
  } finally {
    await api.dispose();
  }
});
