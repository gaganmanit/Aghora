import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { getDocument } from '../apps/web/node_modules/pdfjs-dist/legacy/build/pdf.mjs';

/** Fictional customer data in the isolated local stack. Never run against production. */
async function openDraft(page: Page, request: APIRequestContext, baseURL: string | undefined) {
  test.skip(!baseURL || !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(baseURL), 'Creates fictional data only on a local test stack');
  const owner = { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123' };
  const login = await request.post('/api/auth/login', { data: { ...owner, device: 'pdf-e2e' } });
  expect(login.ok()).toBe(true);
  const session = await login.json();
  const headers = { authorization: `Bearer ${session.accessToken}` };
  const name = `PDF review ${Date.now()}`;
  const leadRes = await request.post('/api/leads', { headers, data: { name, phone: `98${String(Date.now()).slice(-8)}`, source: 'walk_in', path: 'turnkey', location: 'Bhopal' } });
  expect(leadRes.status(), await leadRes.text()).toBe(201);
  const lead = await leadRes.json();
  const tiersRes = await request.get('/api/quote-tiers', { headers });
  expect(tiersRes.ok()).toBe(true);
  const tiers = await tiersRes.json();
  const quoteRes = await request.post('/api/quotations', { headers, data: {
    leadId: lead.id, quoteDate: '2026-12-12', validUntil: '2027-01-11',
    siteLocation: 'Kolar Road, Bhopal', floors: [{ name: 'Ground floor', areaSqft: '1000' }, { name: 'First floor', areaSqft: '1000' }],
    tiers: tiers.map((t: { tier: string; ratePaise: number }) => ({ tier: t.tier, ratePaise: t.ratePaise })),
    extras: [], stages: [{ name: 'Advance', bps: 1000 }, { name: 'Completion', bps: 9000 }],
    terms: 'Rates exclude GST.\nA civil labour contract will be signed before work starts.', notes: 'INTERNAL PDF E2E NOTE',
  } });
  expect(quoteRes.status(), await quoteRes.text()).toBe(201);
  const quote = await quoteRes.json();
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(owner.phone);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return { quote, name };
}

test('customer proposal downloads as a paginated PDF from detail and preview', async ({ page, request, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { quote, name } = await openDraft(page, request, baseURL);
  for (const route of [`/quotations/${quote.id}`, `/quotations/${quote.id}/print`]) {
    await page.goto(route);
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^Aghora-Buildcon-Draft-.+-v1\.pdf$/);
    const file = test.info().outputPath(route.endsWith('/print') ? 'preview-proposal.pdf' : 'detail-proposal.pdf');
    await download.saveAs(file);
    const bytes = await readFile(file);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const task = getDocument({ data: new Uint8Array(bytes) });
    const pdf = await task.promise;
    expect(pdf.numPages).toBeGreaterThanOrEqual(4);
    let contents = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const text = await (await pdf.getPage(i)).getTextContent();
      const pageText = text.items.map((item) => 'str' in item ? item.str : '').join(' ');
      expect(pageText).toContain('DRAFT - NOT APPROVED');
      expect(pageText).toContain(`Page ${i} of ${pdf.numPages}`);
      contents += pageText;
    }
    expect(contents).toContain(name);
    expect(contents).toContain('Essential');
    expect(contents).toContain('Smart');
    expect(contents).toContain('Premium');
    expect(contents).toContain('civil labour contract');
    expect(contents).not.toContain('INTERNAL PDF E2E NOTE');
    await task.destroy();
  }
  expect(errors).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('proposal-preview.png'), fullPage: true });
});

// Keep the worker out of this one test so the missing file reaches the page,
// matching an already-open tab after its release has aged out of the cache.
test.describe('PDF recovery across releases', () => {
  test.use({ serviceWorkers: 'block' });
  test('recovers a missing PDF module without editing the saved quote or losing Premium', async ({ page, request, baseURL }) => {
    const { quote } = await openDraft(page, request, baseURL);
    const url = `/quotations/${quote.id}`;
    await page.goto(url);
    const premium = page.getByRole('radio', { name: 'Premium', exact: true });
    await premium.check();
    const writes: string[] = [];
    page.on('request', req => {
      if (new URL(req.url()).pathname.startsWith('/api/quotations') && req.method() !== 'GET') writes.push(req.method());
    });
    let missing = false;
    await page.route(/\/quotationPdf(?:-[\w-]+)?\.(?:js|ts)(?:\?.*)?$/, async route => {
      missing = true;
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
    }, { times: 1 });
    const download = page.getByRole('button', { name: 'Download PDF', exact: true });
    await download.click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    expect(missing).toBe(true);
    expect(await alert.innerText()).toContain('PDF tools could not load');
    await expect(premium).toBeChecked();
    await page.getByRole('button', { name: 'Reload quotation' }).click();
    await expect(alert).toBeHidden();
    await expect(premium).toBeChecked();
    const file = page.waitForEvent('download');
    await download.click();
    const pdf = await file;
    expect(await pdf.failure()).toBeNull();
    expect(pdf.suggestedFilename()).toContain(quote.id.slice(0, 8));
    expect(writes).toEqual([]);
  });
});
