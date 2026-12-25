import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 11, Group 2b browser checks on fictional records in an isolated local ERP, signed in as
 * the owner: the trade rate list loaded from the starter lines with rates entered, a
 * painting-only quotation, a nine-trade quotation with one rate changed on the quote (the list
 * unchanged afterwards) and the owner's margin, the PDF, and acceptance, conversion to a booking
 * and project, and the booking's stages.
 *
 * With E2E_SHOTS set to a folder, each step is saved there at 1280 and 390 px.
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 1280, height: 900 } });
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 11 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string) => Promise<T>;
type TradeRate = Row & { trade: string; description: string; unit: string; costRatePaise: number | null; sellRatePaise: number | null; updatedAt: string };

const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
const phone = () => '97' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');

/** The owner's API, signed in through the same origin as the browser. */
async function ownerApi(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', {
    data: { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Pass 11 browser checks' },
  });
  expect(login.status()).toBe(200);
  const token = (await login.json()).accessToken as string;
  await anon.dispose();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const call: Call = async (path, data, method = data === undefined ? 'GET' : 'POST') => {
    const r = await api.fetch('/api/' + path, { method, data, maxRedirects: 0 });
    expect(r.status(), method + ' ' + path + ': ' + (await r.text())).toBeLessThan(300);
    return r.json();
  };
  return call;
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Saves the page at 1280 px and at 390 px when E2E_SHOTS names a folder; the page returns to 1280 px. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: join(dir, `1280-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(dir, `390-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(200);
}

/** The nine trades of a fictional repair job: the starter line, our cost and our selling rate, and the quantity quoted. */
const NINE = [
  { description: 'Removing old floor tiles', cost: 800, sell: 1_200, qty: '600' },
  { description: 'Brickwork 4.5 inch partition in CM 1:4', cost: 6_000, sell: 8_000, qty: '300' },
  { description: 'Internal plaster 12 mm in CM 1:6', cost: 2_200, sell: 3_000, qty: '1800' },
  { description: 'Bathroom waterproofing', cost: 4_000, sell: 5_500, qty: '250' },
  { description: 'Vitrified tile flooring 600 x 600, laying only', cost: 2_500, sell: 3_500, qty: '600' },
  { description: 'Wall putty, 2 coats', cost: 800, sell: 1_200, qty: '3200' },
  { description: 'Plastic emulsion, 2 coats on putty', cost: 1_800, sell: 2_800, qty: '3200' },
  { description: 'Electrical point wiring with switch', cost: 85_000, sell: 120_000, qty: '24' },
  { description: 'Bathroom plumbing, CPVC and drainage', cost: 1_500_000, sell: 2_000_000, qty: '2' },
] as const;

/** A lead for a fictional client. */
async function lead(call: Call, name: string) {
  return call<Row>('leads', { name, phone: phone(), source: 'referral', location: 'Shahpura, Bhopal' });
}

/** Adds `descriptions` from the rate list on the open works form. */
async function addFromList(page: Page, descriptions: readonly string[]) {
  await page.getByRole('button', { name: 'Add from the rate list' }).click();
  const picker = page.getByRole('dialog', { name: 'Add from the rate list' });
  for (const d of descriptions) {
    await picker.getByLabel('Search the rate list').fill(d);
    await picker.getByRole('button', { name: 'Add ' + d, exact: true }).click();
  }
  await picker.getByRole('button', { name: 'Done' }).click();
}

let paintingQuoteId = '';
let nineQuoteId = '';

test('the trade rate list: the starter lines, and the owner enters rates', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  await signIn(page);
  await page.goto('/trade-rates');
  const list = await call<TradeRate[]>('trade-rates');
  if (list.length === 0) {
    await page.getByRole('button', { name: 'Load starter list' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Load the starter list' });
    await dialog.getByRole('button', { name: /^Add \d+ lines$/ }).click();
    await expect(page.getByRole('heading', { name: 'Painting' })).toBeVisible();
  }
  // The owner enters the painting rates on the screen; the other eight through the same API.
  const lines = await call<TradeRate[]>('trade-rates');
  const painting = lines.find((l) => l.description === 'Plastic emulsion, 2 coats on putty')!;
  await page.reload();
  await page.getByRole('button', { name: 'Edit Plastic emulsion, 2 coats on putty' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit trade rate' });
  await edit.getByLabel('Our cost per sq ft').fill('18');
  await edit.getByLabel('Selling rate per sq ft').fill('28');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  for (const n of NINE) {
    if (n.description === painting.description) continue;
    const l = lines.find((x) => x.description === n.description)!;
    await call('trade-rates/' + l.id, { costRatePaise: n.cost, sellRatePaise: n.sell, expectedUpdatedAt: l.updatedAt }, 'PATCH');
  }
  await page.reload();
  await expect(page.getByText('Margin 35.7%').first()).toBeVisible();
  await shot(page, 'trade-rate-list');
});

test('a painting-only quotation of 1,200 sq ft at ₹28', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const l = await lead(call, 'Mrs P. Joshi ' + run() + ' (fictional)');
  await signIn(page);
  await page.goto('/quotations/new?leadId=' + l.id);
  await page.getByRole('radio', { name: /Trade works/ }).check();
  await addFromList(page, ['Plastic emulsion, 2 coats on putty']);
  await page.getByLabel('Line 1 quantity').fill('1200');
  await expect(page.getByLabel('Line 1 rate')).toHaveValue('28.00');
  await expect(page.getByLabel('Quotation total')).toContainText('₹39,648.00');
  await shot(page, 'painting-only-form');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/);
  paintingQuoteId = page.url().split('/').pop()!;
  await expect(page.getByRole('list', { name: 'Lines of work' })).toContainText('₹33,600.00');
  await expect(page.getByText('Our cost ₹18 · Margin 35.7%')).toBeVisible();
  await shot(page, 'painting-only-quotation');
});

test('nine trades, one rate changed on the quote; the list keeps its rate', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const before = await call<TradeRate[]>('trade-rates');
  const l = await lead(call, 'Mr S. Verma ' + run() + ' (fictional)');
  await signIn(page);
  await page.goto('/quotations/new?leadId=' + l.id + '&kind=works');
  await addFromList(page, NINE.map((n) => n.description));
  for (const [i, n] of NINE.entries()) await page.getByLabel(`Line ${i + 1} quantity`).fill(n.qty);
  // Brickwork at ₹72 instead of the list's ₹80, on this quotation only.
  const brick = page.getByLabel('Line 2 rate');
  await brick.fill('72');
  await brick.blur();
  await expect(page.getByText('List ₹80 · Rate changed on this quote')).toBeVisible();
  await shot(page, 'nine-trades-form');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/);
  nineQuoteId = page.url().split('/').pop()!;
  const q = await call<{ lines: Array<{ description: string; ratePaise: number; listRatePaise: number }>; works: { taxablePaise: number } }>('quotations/' + nineQuoteId);
  expect(q.lines).toHaveLength(9);
  expect(q.lines.find((x) => x.description.startsWith('Brickwork'))).toMatchObject({ ratePaise: 7_200, listRatePaise: 8_000 });
  // The list reads exactly as before.
  expect(await call<TradeRate[]>('trade-rates')).toEqual(before);
  await expect(page.getByText(/Margin on our cost:/)).toBeVisible();
  await shot(page, 'nine-trades-quotation-owner-margin');
});

test('the PDF is a bill of quantities, downloaded from the approved quotation', async ({ page }) => {
  test.skip(!nineQuoteId, 'Needs the nine-trade quotation.');
  await signIn(page);
  await page.goto('/quotations/' + nineQuoteId);
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const confirm = page.getByRole('dialog');
  if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: /Approve/ }).last().click();
  await expect(page.getByRole('heading', { name: /Quotation QT\// })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /PDF/ }).first().click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^Aghora-Buildcon-QT-.+-v1\.pdf$/);
  const path = await file.path();
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(path!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  await page.goto('/quotations/' + nineQuoteId + '/print');
  const doc = page.getByRole('article', { name: 'Quotation for works' });
  await expect(doc).toContainText('Subtotal, Brickwork');
  await expect(doc).toContainText('CGST 9%');
  await expect(doc).not.toContainText(/Our cost|margin/i);
  await shot(page, 'nine-trades-bill-of-quantities');
});

test('accept, convert to a booking and a project, and the booking stages', async ({ page }) => {
  test.skip(!nineQuoteId, 'Needs the approved nine-trade quotation.');
  await signIn(page);
  await page.goto('/quotations/' + nineQuoteId);
  await page.getByRole('button', { name: 'Mark sent' }).click();
  await page.getByRole('button', { name: 'Record acceptance' }).click();
  const accept = page.getByRole('dialog', { name: 'Did the client accept the quotation?' });
  await expect(accept).toContainText('The client accepts the whole priced list: 9 lines');
  await shot(page, 'nine-trades-acceptance');
  await accept.getByRole('button', { name: 'Record acceptance' }).click();
  await expect(page.getByText(/Client accepted the trade works/)).toBeVisible();
  await page.getByRole('button', { name: 'Convert to booking' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('As quoted: trade works')).toBeVisible();
  await drawer.getByLabel('Project code').fill('TW-' + run().slice(-6));
  await shot(page, 'nine-trades-convert');
  await drawer.getByRole('button', { name: 'Create booking' }).click();
  await expect(page.getByRole('dialog', { name: /Booking .+ created/ })).toBeVisible();
  await shot(page, 'nine-trades-booking-setup-list');
  await page.getByRole('button', { name: 'Go to the booking' }).click();
  await expect(page).toHaveURL(/\/bookings\//);
  await expect(page.getByText('Trade works').first()).toBeVisible();
  await expect(page.getByText('Start of work').first()).toBeVisible();
  // The quotation card names the kind; a works quotation has no floor area to show.
  await expect(page.getByText('0 sq ft')).toHaveCount(0);
  await shot(page, 'nine-trades-booking-stages');
});

test('the painting-only quotation shares on WhatsApp with its trade and total', async ({ page, playwright }, info) => {
  test.skip(!paintingQuoteId, 'Needs the painting-only quotation.');
  const call = await ownerApi(playwright, info);
  for (const step of ['submit', 'approve']) await call('quotations/' + paintingQuoteId + '/' + step, {});
  const share = await call<{ text: string }>('quotations/' + paintingQuoteId + '/share-text');
  expect(share.text).toMatch(/for Painting at Shahpura, Bhopal: ₹39,648 including GST \(1 item\)/);
  expect(share.text).not.toMatch(/cost|margin/i);
  await signIn(page);
  await page.goto('/quotations');
  await expect(page.getByText('Trade works').first()).toBeVisible();
  await shot(page, 'quotation-list-with-kind');
});
