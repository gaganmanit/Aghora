import { expect, test, type Page } from '@playwright/test';
import { call } from './asset-fixture';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

test('keeps the second editor’s work until they review the saved purchase order', async ({ page, request, playwright, baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP to check competing order drafts.');
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Saved order fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({ baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken } });
  const editor = await page.context().newPage();
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const project = await call(api, '/api/projects', {
      code: 'ED-' + run, name: 'Fictional order site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const item = await call(api, '/api/items', {
      code: 'EO-' + run, name: 'Fictional cement ' + run, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0,
    });
    const vendor = await call(api, '/api/parties', { type: 'vendor', name: 'Fictional order supplier ' + run, stateCode: '23' });
    await call(api, '/api/vendor-items', { vendorId: vendor.id, itemId: item.id, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today });
    const draft = await call(api, '/api/purchase-orders', {
      vendorId: vendor.id, projectId: project.id, poDate: today, expectedDate: null, terms: null,
      lines: [{ itemId: item.id, qty: '10', ratePaise: 40000, gstBps: 0 }],
    });
    const path = '/purchase-orders/' + draft.id;
    const url = '/api' + path;
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    const edit = async (tab: Page) => {
      await tab.goto(path);
      await tab.getByRole('button', { name: 'Edit draft', exact: true }).click();
      await expect(tab.getByLabel('Line 1 quantity')).toHaveValue('10');
    };
    await editor.setViewportSize({ width: 1440, height: 960 });
    await edit(page);
    await edit(editor);
    const terms = page.getByRole('textbox', { name: 'Terms', exact: true });
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    await expect(terms).toHaveValue('');
    await expect(page.getByLabel('Expected delivery')).toHaveValue('');
    await terms.fill('Phone discussion with supplier');
    await page.getByLabel('Line 1 quantity').fill('15');
    await editor.getByRole('textbox', { name: 'Terms', exact: true }).fill('Delivery at gate included');
    await editor.getByLabel('Line 1 quantity').fill('12');
    const updated = editor.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === url);
    await editor.getByRole('button', { name: 'Save draft', exact: true }).click();
    const first = await updated;
    expect(first.status()).toBe(200);
    expect(first.request().postDataJSON().expectedUpdatedAt).toBe(draft.updatedAt);
    const current = await first.json();
    expect(current.expectedDate).toBeNull();
    const attempts: string[] = [];
    page.on('request', r => {
      if (new URL(r.url()).pathname === url && r.method() === 'PATCH') attempts.push(r.postDataJSON().expectedUpdatedAt);
    });
    if (await save.isEnabled()) {
      const refused = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === url);
      await save.click();
      const response = await refused;
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'PO_DRAFT_CHANGED' });
      expect(attempts).toEqual([draft.updatedAt]);
    }
    const beforeReview = [...attempts];
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Check saved order', exact: true }).click();
    const useSaved = page.getByRole('button', { name: 'Use saved order', exact: true });
    await expect(useSaved).toBeVisible();
    await expect(terms).toHaveValue('Phone discussion with supplier');
    await expect(page.getByLabel('Line 1 quantity')).toHaveValue('15');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await page.getByRole('heading', { name: 'Edit purchase order' }).scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: test.info().outputPath('order-draft-' + width + '.png'), animations: 'disabled' });
    }
    await useSaved.click();
    await expect(terms).toHaveValue('Delivery at gate included');
    await expect(page.getByLabel('Line 1 quantity')).toHaveValue('12');
    expect(attempts).toEqual(beforeReview);
    await page.getByRole('textbox', { name: 'Note for the approver (optional)' }).fill('Agreed after review');
    await save.click();
    await expect(page.getByRole('button', { name: 'Edit draft', exact: true })).toBeVisible();
    expect(attempts).toEqual([...beforeReview, current.updatedAt]);
    expect(await call(api, url)).toMatchObject({
      terms: 'Delivery at gate included', notes: 'Agreed after review', expectedDate: null, lines: [{ qty: '12.000' }],
    });
  } finally {
    await editor.close();
    await api.dispose();
  }
});
