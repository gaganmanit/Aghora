import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { getDocument } from '../apps/web/node_modules/pdfjs-dist/legacy/build/pdf.mjs';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
test.beforeEach(() => test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires isolated fictional records.'));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const fit = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const phone = () => '98' + String(Date.now()).slice(-8);
async function enquiry(page: Page, baseURL?: string) {
  const api = await localCompany(page, baseURL);
  const client = { name: 'Sample Home ' + randomUUID().slice(0, 6), phone: phone(), location: 'Example site' };
  const lead = await api.request('leads', { ...client, source: 'walk_in', path: 'turnkey' });
  return { ...api, client, lead };
}

test('preserves the latest phone while carrying draft notes through an edit conflict', async ({ page, baseURL }, info) => {
  const { request, lead } = await enquiry(page, baseURL);
  const path = 'leads/' + lead.id;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + path);
  await button(page, 'Edit').click();
  const notes = page.getByRole('textbox', { name: 'Notes' });
  await notes.fill('Review the stone sample');
  const updated = phone();
  await request(path, { phone: updated }, 'PATCH');
  const save = button(page, 'Save changes');
  const rejected = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/' + path));
  await save.click();
  expect((await rejected).status()).toBe(409);
  await button(page, 'Check saved lead').click();
  await expect(page.getByText('Saved lead changed')).toBeVisible();
  await expect(notes).toHaveValue('Review the stone sample');
  await expect(save).toBeDisabled();
  await fit(page);
  await page.screenshot({ path: info.outputPath('lead-conflict-390.png'), animations: 'disabled' });
  await button(page, 'Use saved details and keep my notes').click();
  await expect(page.getByRole('textbox', { name: /Phone/ })).toHaveValue(updated);
  await expect(notes).toHaveValue('Review the stone sample');
  expect(await request(path)).toMatchObject({ notes: null, phone: updated });
  await save.click();
  await expect(notes).toHaveCount(0);
  expect(await request(path)).toMatchObject({ phone: updated, notes: 'Review the stone sample' });
});

test('recognises an Indian mobile number and does not merge or post another enquiry', async ({ page, baseURL }, info) => {
  const { client, lead } = await enquiry(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/leads');
  await button(page, 'New lead').first().click();
  await page.getByRole('textbox', { name: /Name/ }).fill('A separate site');
  await page.getByRole('textbox', { name: /Phone/ }).fill('+91 ' + client.phone);
  const link = page.getByRole('link', { name: new RegExp(client.name) }).filter({ hasText: /LD/ });
  await expect(link).toHaveAttribute('href', '/leads/' + lead.id);
  await expect(button(page, 'Add lead')).toBeDisabled();
  await fit(page);
  await page.screenshot({ path: info.outputPath('existing-lead-390.png'), animations: 'disabled' });
  await page.getByRole('checkbox', { name: /separate enquiry/ }).check();
  await expect(button(page, 'Add lead')).toBeEnabled();
  await button(page, 'Cancel').click();
});

test('keeps the quotation customer in the negotiated Premium PDF after a CRM edit', async ({ page, baseURL }, info) => {
  const { request, client, lead, today } = await enquiry(page, baseURL);
  const tiers = await request<{ tier: string; ratePaise: number }[]>('quote-tiers');
  const quote = await request('quotations', {
    leadId: lead.id,
    quoteDate: today,
    validUntil: new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10),
    siteLocation: 'Fictional site',
    floors: [{ name: 'Ground floor', areaSqft: '1200' }],
    tiers: tiers.map(({ tier, ratePaise }) => ({ tier, ratePaise })),
    stages: [
      { name: 'Advance', bps: 1000 },
      { name: 'Completion', bps: 9000 },
    ],
  });
  const path = 'quotations/' + quote.id;
  for (const step of ['submit', 'approve']) await request(path + '/' + step, {});
  // This is a separate explicit fixture action in the isolated company. Never sign a document.
  await request(path + '/accept', { tier: 'premium' });
  await request('leads/' + lead.id, { name: 'Other CRM Name', phone: phone() }, 'PATCH');
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/' + path + '/agreement');
  await expect(page.getByText(client.name, { exact: true }).first()).toBeVisible();
  await button(page, 'Add upgrade').click();
  const item = page.getByRole('region', { name: 'Upgrade 1', exact: true });
  await item.getByLabel('Description').fill('Quartz worktop');
  await item.getByLabel('Quantity').fill('10');
  await item.getByLabel('Unit price', { exact: true }).fill('850');
  await item.getByLabel('Included per unit').fill('400');
  await button(page, 'Save agreement').click();
  const downloading = page.waitForEvent('download', { timeout: 30000 });
  await button(page, 'PDF for signing').click();
  const file = info.outputPath('client-review.pdf');
  await (await downloading).saveAs(file);
  const task = getDocument({ data: new Uint8Array(await readFile(file)) });
  try {
    const doc = await task.promise;
    let content = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const text = await (await doc.getPage(i)).getTextContent();
      content += text.items.map((item) => ('str' in item ? item.str : '')).join(' ') + '\n';
    }
    expect(content).toContain(client.name);
    expect(content).toContain('Quartz worktop');
    expect(content).not.toContain('Other CRM Name');
  } finally {
    await task.destroy();
  }
  expect(await request(path + '/agreement')).toMatchObject({ revision: 1, signedCopyOnFile: false, quoteSnapshot: { lead: client } });
  await fit(page);
  await page.screenshot({ path: info.outputPath('approved-contact-1440.png'), animations: 'disabled' });
});

async function contractorOrder(page: Page, baseURL?: string) {
  const { request, today, photo } = await localCompany(page, baseURL);
  const code = randomUUID().slice(0, 7).toUpperCase();
  const project = await request('projects', {
    code: 'WO-' + code,
    name: 'Example home ' + code,
    type: 'turnkey',
    stateCode: '23',
    siteAddress: 'Example site',
  });
  const contractor = await request('contractors', {
    name: 'Sample plaster firm ' + code,
    pan: 'ABCPS1234K',
    profile: { model: 'labour_only', defaultRetentionBps: 0 },
  });
  const card = await request<{ id: string; items: { id: string }[] }>('rate-cards', {
    contractorId: contractor.id,
    title: 'Plaster rates ' + code,
    validFrom: today,
    items: [{ description: 'Inside plaster', uom: 'sqm', measureType: 'area', ratePaise: 20000, gstBps: 0 }],
  });
  const order = await request('work-orders', {
    contractorId: contractor.id,
    projectId: project.id,
    rateCardId: card.id,
    contractModel: 'labour_only',
    title: 'Ground floor plaster',
    woDate: today,
    retentionBps: 0,
    items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
  });
  const path = 'work-orders/' + order.id;
  const verify = async () => {
    for (const step of ['submit', 'verify']) await request(path + '/' + step, {});
  };
  await verify();
  return { request, today, photo, verify, path, card, order };
}

test('reviews a revised contractor order and cannot print an issued copy after cancellation', async ({ page, baseURL }, info) => {
  const { request, verify, path, card } = await contractorOrder(page, baseURL);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/' + path);
  const issue = button(page, 'Approve and issue');
  await expect(issue).toBeVisible();
  await request(path + '/reject', { comment: 'Include the additional room' });
  await request(path, { title: 'Extended plaster scope', items: [{ rateItemId: card.items[0]!.id, qty: '125' }] }, 'PATCH');
  await verify();
  const attempt = page.waitForResponse((r) => r.url().endsWith('/api/' + path + '/approve'));
  await issue.click();
  expect((await attempt).status()).toBe(409);
  await expect(page.getByText('Extended plaster scope', { exact: true })).toBeVisible();
  expect(await request(path)).toMatchObject({ status: 'verified', docNo: null });
  await issue.click();
  // Pass 10, 3.3: the final account card has its own Print; the order's comes first.
  await page.getByRole('link', { name: 'Print', exact: true }).first().click();
  const print = button(page, 'Print');
  await expect(print).toBeEnabled();
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.printed = 'yes';
    };
  });
  await request(path + '/cancel', { comment: 'Example withdrawal' });
  await print.click();
  await expect(page.getByText('CANCELLED', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.body.dataset.printed)).toBeUndefined();
  await fit(page);
  await page.screenshot({ path: info.outputPath('contractor-review-1440.png'), animations: 'disabled' });
});

test('keeps the initial app and framework scripts within the service worker precache limit', async ({ request, baseURL }) => {
  if (!baseURL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(baseURL)) throw Error('Requires a local ERP');
  const get = async (path: string) => {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    return response;
  };
  const html = await (await get('/index.html')).text();
  const worker = await (await get('/sw.js')).text();
  const scripts = Array.from(html.matchAll(/(?:href|src)="(\/assets\/[\w.-]+\.js)"/g), (match) => match[1]!);
  expect(scripts.some((s) => s.startsWith('/assets/framework-'))).toBe(true);
  expect(scripts.some((s) => s.startsWith('/assets/index-'))).toBe(true);
  for (const path of scripts) {
    const file = await get(path);
    expect(file.headers()['content-type']).toContain('javascript');
    expect(file.headers()['cache-control']).toContain('immutable');
    const bytes = (await file.body()).byteLength;
    expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    // Pass 9 review: pages load on first use, so the entry itself stays well under the limit.
    if (path.startsWith('/assets/index-')) expect(bytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);
    expect(worker).toContain(path.slice(1));
  }
  // Every script the worker precaches fits its limit, and the pages split out of the entry
  // (and the PDF code) are precached too, so they still open offline.
  const precached = Array.from(new Set(Array.from(worker.matchAll(/"(assets\/[\w.-]+\.js)"/g), (match) => match[1]!)));
  expect(precached.length).toBeGreaterThan(scripts.length);
  for (const page of ['BookingDetailPage-', 'VoucherDetailPage-', 'DashboardPage-']) expect(precached.some((p) => p.startsWith('assets/' + page)), page).toBe(true);
  expect(precached.some((p) => /^assets\/(?:quotationPdf|poPdf)-/.test(p))).toBe(true);
  for (const path of precached) {
    const file = await get('/' + path);
    expect((await file.body()).byteLength, path).toBeLessThanOrEqual(2 * 1024 * 1024);
  }
});

test('keeps new verified work billable when an older tab attempts closure', async ({ page, baseURL }, info) => {
  const { request, today, photo, path, order } = await contractorOrder(page, baseURL);
  const issued = await request<{ items: { id: string }[] }>(path + '/approve', {});
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + path);
  await button(page, 'Close order').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('Test handover');
  const sheet = await request('measurements', {
    workOrderId: order.id,
    mbDate: today,
    lines: [{ woItemId: issued.items[0]!.id, location: 'Sample room', length: '5', breadth: '2' }],
  });
  await photo('measurement', sheet.id);
  await request('measurements/' + sheet.id + '/submit', {});
  const verified = await request<{ docNo: string }>('measurements/' + sheet.id + '/approve', {});
  const close = page.waitForResponse((r) => r.url().endsWith('/api/' + path + '/close'));
  await dialog.getByRole('button', { name: 'Close order' }).click();
  const response = await close;
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({ code: 'UNBILLED_MEASUREMENTS' });
  const review = page.getByRole('region', { name: 'Verified work awaiting billing' });
  await expect(review.getByRole('link', { name: verified.docNo })).toHaveAttribute('href', '/measurements/' + sheet.id);
  await expect(button(page, 'Close order')).toHaveCount(0);
  await fit(page);
  await page.screenshot({ path: info.outputPath('unbilled-390.png'), animations: 'disabled' });
  const bill = await request('ra-bills', { workOrderId: order.id, billDate: today, contractorBillNo: 'RA-' + order.id.slice(0, 8) });
  for (const action of ['submit', 'verify', 'approve']) await request('ra-bills/' + bill.id + '/' + action, {});
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  await button(page, 'Close order').click();
  await dialog.getByLabel('Reason').fill('All recorded work billed');
  await dialog.getByRole('button', { name: 'Close order' }).click();
  await expect(page.getByText('All recorded work billed', { exact: true })).toBeVisible();
  await request('ra-bills/' + bill.id + '/cancel', { comment: 'Test correction after closing' });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Unbilled work on a closed order' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New RA bill' })).toHaveCount(0);
  expect(await request(path)).toMatchObject({ workStatus: 'closed' });
  await fit(page);
  await page.screenshot({ path: info.outputPath('closed-review-1440.png'), animations: 'disabled' });
});
