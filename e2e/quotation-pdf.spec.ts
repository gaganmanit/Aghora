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
  const ist = Date.now() + 330 * 60_000;
  const quoteRes = await request.post('/api/quotations', { headers, data: {
    leadId: lead.id, quoteDate: new Date(ist).toISOString().slice(0, 10), validUntil: new Date(ist + 30 * 86_400_000).toISOString().slice(0, 10),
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
  return { quote, name, lead, headers };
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

test.describe('Approved proposal contacts', () => {
  test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

  test('reprints the approved contacts and reflects the latest status after a new revision', async ({ page, request, baseURL }, info) => {
    const { quote, lead, name, headers } = await openDraft(page, request, baseURL);
    const path = '/api/quotations/' + quote.id;
    const approve = async (url: string) => {
      for (const step of ['submit', 'approve']) {
        const response = await request.post(url + '/' + step, { headers, data: {} });
        expect(response.status(), await response.text()).toBe(200);
      }
    };
    const download = async (kind: string) => {
      const pending = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
      const file = await pending;
      const output = info.outputPath(kind + '.pdf');
      await file.saveAs(output);
      const task = getDocument({ data: new Uint8Array(await readFile(output)) });
      try {
        const pdf = await task.promise;
        const pages: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const content = await (await pdf.getPage(i)).getTextContent();
          pages.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
        }
        expect(pages.length).toBeGreaterThanOrEqual(4);
        expect(pages.join(' ')).not.toContain('INTERNAL PDF E2E NOTE');
        return { filename: file.suggestedFilename(), pages, text: pages.join(' ') };
      } finally {
        await task.destroy();
      }
    };

    await approve(path);
    await page.goto('/quotations/' + quote.id);
    const issued = await download('issued');
    expect(issued.text).toContain(name);
    expect(issued.text).not.toContain('DRAFT - NOT APPROVED');

    const nextName = 'Fictional revised client';
    const nextEmail = 'changed@example.com';
    const nextOffice = 'Fictional revised office';
    const edit = await request.patch('/api/leads/' + lead.id, { headers, data: { name: nextName, email: nextEmail } });
    expect(edit.status(), await edit.text()).toBe(200);
    // Change company details only in the browser. Never write to shared settings.
    const settingsResponse = await request.get('/api/settings', { headers });
    expect(settingsResponse.status()).toBe(200);
    const rows: { key: string; value: unknown }[] = await settingsResponse.json();
    await page.route('**/api/settings', route => route.fulfill({
      json: [...rows.filter(row => row.key !== 'company.address'), { key: 'company.address', value: nextOffice }],
    }));
    const copy = await download('reprint');
    expect(copy.filename).toBe(issued.filename);
    expect(copy.text).toContain(name);
    for (const changed of [nextName, nextEmail, nextOffice]) expect(copy.text).not.toContain(changed);
    expect(copy.pages).toEqual(issued.pages);
    const freshResponse = await request.get(path, { headers });
    expect(freshResponse.status()).toBe(200);
    const fresh = await freshResponse.json();
    expect(fresh.lead.name).toBe(nextName);
    expect(fresh.documentContacts.client.name).toBe(name);

    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/quotations/' + quote.id + '/print');
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(nextName, { exact: false })).toHaveCount(0);
    await expect(page.getByText(nextOffice, { exact: false })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('issued-contacts-desktop.png') });
    await page.unroute('**/api/settings');

    const revise = await request.post(path + '/revise', { headers, data: {} });
    expect(revise.status(), await revise.text()).toBe(201);
    const v2 = await revise.json();
    expect(v2.version).toBe(fresh.version + 1);
    await approve('/api/quotations/' + v2.id);
    // Keep the old preview open. Its download must refresh the workflow state.
    const superseded = await download('superseded');
    expect(superseded.text).toContain(name);
    expect(superseded.text).not.toContain(nextName);
    for (const pageText of superseded.pages) expect(pageText).toContain('SUPERSEDED');
    await page.goto('/quotations/' + v2.id);
    const latest = await download('revision');
    expect(latest.filename).not.toBe(issued.filename);
    expect(latest.text).toContain(nextName);
    expect(latest.text).toContain(nextEmail);
    expect(latest.text).not.toContain(name);
    expect(latest.text).not.toContain('SUPERSEDED');
  });
});

test('shows every rupee amount within its tier on a phone, tablet and laptop', async ({ page, request, baseURL }) => {
  const { quote } = await openDraft(page, request, baseURL);
  await page.goto(`/quotations/${quote.id}`);
  const tiers = page.getByRole('radiogroup', { name: 'Preview tier' });
  for (const view of ['detail', 'edit']) {
    if (view === 'edit') await page.getByRole('button', { name: 'Edit draft' }).click();
    await expect(tiers.getByText('Construction', { exact: true })).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const width of [1280, 1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const clipped = await tiers.locator('dl > div').evaluateAll((rows) =>
        rows.filter(row => {
          const card = row.closest('dl')!.getBoundingClientRect();
          const label = row.querySelector('dt')!.getBoundingClientRect();
          const amount = row.querySelector('dd')!.getBoundingClientRect();
          return row.scrollWidth > row.clientWidth + 1 || amount.right > card.right + 1
            || (amount.top < label.bottom - 1 && amount.left < label.right + 4);
        }).map(row => row.textContent));
      expect(clipped, `${view} at ${width}px`).toEqual([]);
    }
  }
});
