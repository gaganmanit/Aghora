import { expect, test } from '@playwright/test';

// Fictional local records only. Master settings are read and never changed.
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Use an isolated local ERP for quotation pricing review.');
});
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

test('reviews a stale pricing basis without losing the negotiated Premium quote', async ({ page, request }, info) => {
  const login = await request.post('/api/auth/login', { data: {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Local pricing review fixture',
  } });
  expect(login.status()).toBe(200);
  const headers = { authorization: 'Bearer ' + (await login.json()).accessToken };
  const settingsResponse = await request.get('/api/settings', { headers });
  expect(settingsResponse.status()).toBe(200);
  const settings: { key: string; value: unknown }[] = await settingsResponse.json();
  const actualGst = settings.find((row) => row.key === 'sales.gst_bps')!.value as number;
  const staleGst = actualGst === 1200 ? 1800 : 1200;
  const tiersResponse = await request.get('/api/quote-tiers', { headers });
  expect(tiersResponse.status()).toBe(200);
  const actualTiers: { tier: string; ratePaise: number; specs: { label: string; value: string }[] }[] = await tiersResponse.json();
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const leadResponse = await request.post('/api/leads', { headers, data: {
    name: 'Pricing review client ' + run, phone: '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
    source: 'walk_in', path: 'turnkey', location: 'Fictional pricing review site, Bhopal', tierInterest: 'premium',
  } });
  expect(leadResponse.status(), await leadResponse.text()).toBe(201);
  const lead = await leadResponse.json();
  // Only this first tab response differs from the server. This models a saved catalog in an open tab.
  await page.route('**/api/settings', async (route) => {
    const response = await route.fetch();
    const rows: { key: string; value: unknown }[] = await response.json();
    await route.fulfill({ response, json: rows.map((row) => row.key === 'sales.gst_bps' ? { ...row, value: staleGst } : row) });
  }, { times: 1 });
  await page.route('**/api/quote-tiers', async (route) => {
    const response = await route.fetch();
    const rows: typeof actualTiers = await response.json();
    await route.fulfill({ response, json: rows.map((row) => row.tier === 'premium' ? {
      ...row, ratePaise: row.ratePaise + 5000,
      specs: row.specs.map((spec, index) => index === 0 ? { ...spec, value: 'Earlier synthetic construction specification' } : spec),
    } : row) });
  }, { times: 1 });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/quotations/new?leadId=' + lead.id);
  await page.getByLabel('Floor 1 area').fill('1200');
  await page.getByLabel('Floor 2 area').fill('800');
  await page.getByRole('radio', { name: 'Premium', exact: true }).check();
  await page.getByLabel('Premium rate per sq ft').fill('1753.25');
  await page.getByLabel('Note for the approver', { exact: true }).fill('Keep negotiated flooring choice ' + run);
  const preview = page.getByLabel('Selected tier total');
  // Only the numeric amount is shown on both phone and desktop. The desktop also spells it out.
  const total = (gst: number) => Math.round((350650000 + 2 * Math.round(350650000 * gst / 20000)) / 100) * 100;
  const display = (gst: number) => '₹' + (total(gst) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
  await expect(preview).toContainText(display(staleGst));
  const attempts: number[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/quotations' && response.request().method() === 'POST') attempts.push(response.status());
  });
  const rejected = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/quotations' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const staleResponse = await rejected;
  expect(staleResponse.status()).toBe(409);
  expect((await staleResponse.json()).code).toBe('QUOTE_PRICING_CHANGED');
  await expect(page.getByText('Review pricing changes', { exact: true })).toBeVisible();
  await expect(preview).toContainText(display(staleGst));
  await expect(page.getByLabel('Premium rate per sq ft')).toHaveValue('1753.25');
  await expect(page.getByLabel('Floor 1 area')).toHaveValue('1200');
  await expect(page.getByLabel('Floor 2 area')).toHaveValue('800');
  await expect(page.getByLabel('Note for the approver', { exact: true })).toHaveValue('Keep negotiated flooring choice ' + run);
  await page.getByRole('button', { name: 'Apply to preview', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('pricing-review-phone.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.screenshot({ path: info.outputPath('pricing-review-desktop.png') });
  await page.getByRole('button', { name: 'Apply to preview', exact: true }).click();
  await expect(preview).toContainText(display(actualGst));
  await expect(page.getByRole('radio', { name: 'Premium', exact: true })).toBeChecked();
  await expect(page.getByLabel('Premium rate per sq ft')).toHaveValue('1753.25');
  const created = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/quotations' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  const savedResponse = await created;
  expect(savedResponse.status(), await savedResponse.text()).toBe(201);
  const saved = await savedResponse.json();
  await expect(page).toHaveURL(new RegExp('/quotations/' + saved.id + '$'));
  expect(saved.gstBps).toBe(actualGst);
  expect(saved.notes).toBe('Keep negotiated flooring choice ' + run);
  expect(saved.floors).toEqual([{ name: 'Ground floor', areaSqft: '1200.000' }, { name: 'First floor', areaSqft: '800.000' }]);
  const premium = saved.tiers.find((tier: { tier: string }) => tier.tier === 'premium');
  const actualPremium = actualTiers.find((tier) => tier.tier === 'premium')!;
  expect(premium.ratePaise).toBe(175325);
  expect(premium.listRatePaise).toBe(actualPremium.ratePaise);
  expect(premium.specs).toEqual(actualPremium.specs);
  // 2,000 sq ft × ₹1,753.25 = ₹35,06,500 before the configured tax.
  expect(premium.taxablePaise).toBe(350650000);
  expect(premium.totalPaise).toBe(total(actualGst));
  expect(attempts).toEqual([409, 201]);
  const listResponse = await request.get('/api/quotations?leadId=' + lead.id, { headers });
  expect(listResponse.status()).toBe(200);
  const savedQuotes = await listResponse.json();
  expect(savedQuotes.map((quote: { id: string }) => quote.id)).toEqual([saved.id]);
});
