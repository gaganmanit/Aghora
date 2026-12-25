import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 12, Group 1 browser checks on fictional records in an isolated local ERP: a works quotation
 * with length, breadth and height under a line, "The list now says" after the list changes, a copy to
 * another lead at today's rates, the booking and the job's lines, a supervisor measuring at 390 px, a
 * manager verifying (and giving the reason when a line goes past the agreed quantity), the measurement
 * sheet PDF with and without rates, the client's signed copy, and a daily report row picked from the
 * job's lines.
 *
 * With E2E_SHOTS set to a folder, each step is saved there at 1280 and 390 px, and the two PDFs are
 * saved beside them.
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 1280, height: 900 } });
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 12 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string) => Promise<T>;
type PW = { request: { newContext: (o: object) => Promise<APIRequestContext> } };

const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
const phone = () => '97' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const OWNER = { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123' };
const PNG = {
  name: 'fictional-site.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const PAINT = 'Plastic emulsion, 2 coats on putty';
const TILES = 'Vitrified tile flooring 600 x 600, laying only';

async function apiAs(playwright: PW, info: TestInfo, who = OWNER) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', { data: { ...who, device: 'Pass 12 browser checks' } });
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

async function signIn(page: Page, who = OWNER) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(who.phone);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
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

/** A phone page: saved at 390 px, then at 1280 px; the page returns to 390 px. */
async function phoneShot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: join(dir, `390-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(dir, `1280-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
}

async function phonePage(browser: Browser, info: TestInfo, who: { phone: string; password: string }) {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page, who);
  return { ctx, page };
}

const W = { quoteId: '', bookingId: '', projectId: '', supervisor: { phone: '', password: 'super-pass-123' }, manager: { phone: '', password: 'manager-pass-123' }, firstSheet: '', overSheet: '' };

test('a works quotation with length, breadth and height under its painting line', async ({ page, playwright }, info) => {
  const call = await apiAs(playwright, info);
  const rates = await call<Array<Row & { description: string; updatedAt: string; sellRatePaise: number | null }>>('trade-rates');
  if (!rates.some((r) => r.description === PAINT)) await call('trade-rates/starter', {});
  for (const [description, cost, sell] of [[PAINT, 1_800, 2_800], [TILES, 2_500, 3_500]] as const) {
    const l = (await call<Array<Row & { description: string; updatedAt: string }>>('trade-rates')).find((x) => x.description === description)!;
    await call('trade-rates/' + l.id, { costRatePaise: cost, sellRatePaise: sell, expectedUpdatedAt: l.updatedAt }, 'PATCH');
  }
  const lead = await call<Row>('leads', { name: 'Mrs A. Sharma ' + run() + ' (fictional)', phone: phone(), source: 'referral', location: 'Kolar Road, Bhopal' });
  await signIn(page);
  await page.goto('/quotations/new?kind=works&leadId=' + lead.id);
  await page.getByRole('button', { name: 'Add from the rate list' }).click();
  const picker = page.getByRole('dialog', { name: 'Add from the rate list' });
  for (const d of [PAINT, TILES]) {
    await picker.getByLabel('Search the rate list').fill(d);
    await picker.getByRole('button', { name: 'Add ' + d, exact: true }).click();
  }
  await picker.getByRole('button', { name: 'Done' }).click();
  // Painting: four walls of the hall and four of bedroom 1, less the door.
  await page.getByRole('button', { name: 'Measure line 1' }).click();
  const rows = [
    ['Hall walls', '4', '12', '10', false],
    ['Bedroom 1 walls', '4', '11', '10', false],
    ['Hall door', '1', '3', '7', true],
  ] as const;
  for (const [i, [place, nos, length, height, less]] of rows.entries()) {
    if (i > 0) await page.getByRole('button', { name: 'Add a row to line 1' }).click();
    await page.getByLabel(`Line 1 row ${i + 1} place`).fill(place);
    await page.getByLabel(`Line 1 row ${i + 1} nos`).fill(nos);
    await page.getByLabel(`Line 1 row ${i + 1} length`).fill(length);
    await page.getByLabel(`Line 1 row ${i + 1} height`).fill(height);
    if (less) await page.getByLabel(`Line 1 row ${i + 1} is a deduction`).check();
  }
  await expect(page.getByLabel('Line 1 measured total')).toHaveText('899 sq ft');
  await expect(page.getByLabel('Line 1 quantity')).toHaveValue('899');
  await page.getByLabel('Line 2 quantity').fill('400');
  await shot(page, 'works-line-with-rows');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/);
  W.quoteId = page.url().split('/').pop()!;
  await page.getByText('Measured in 3 rows').first().click();
  await expect(page.getByRole('list', { name: 'Rows of line 1' }).first()).toContainText('Hall walls');
  await shot(page, 'works-quotation-with-rows');
});

test('the list changes: "The list now says", and a copy to another lead at today\'s rate', async ({ page, playwright }, info) => {
  test.skip(!W.quoteId, 'Needs the works quotation.');
  const call = await apiAs(playwright, info);
  const paint = (await call<Array<Row & { description: string; updatedAt: string }>>('trade-rates')).find((x) => x.description === PAINT)!;
  await call('trade-rates/' + paint.id, { sellRatePaise: 3_000, expectedUpdatedAt: paint.updatedAt }, 'PATCH');
  const other = await call<Row & { name: string }>('leads', { name: 'Mr G. Mehta ' + run() + ' (fictional)', phone: phone(), source: 'referral', location: 'Arera Colony, Bhopal' });
  await signIn(page);
  await page.goto('/quotations/' + W.quoteId);
  await expect(page.getByText('The list now says ₹30 (this quote ₹28)')).toBeVisible();
  await shot(page, 'list-now-says');
  await page.getByRole('button', { name: 'Copy to another lead' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy to another lead' });
  await dialog.getByLabel('Find the lead').fill(other.name);
  await dialog.getByRole('combobox', { name: 'Lead' }).selectOption({ index: 1 });
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('list', { name: 'Lines changed since the source' })).toBeVisible();
  await shot(page, 'copy-with-changed-rates');
});

test('the quotation is booked; the booking opens the job\'s lines', async ({ page, playwright }, info) => {
  test.skip(!W.quoteId, 'Needs the works quotation.');
  const call = await apiAs(playwright, info);
  for (const step of ['submit', 'approve', 'send', 'accept']) await call('quotations/' + W.quoteId + '/' + step, {});
  await signIn(page);
  await page.goto('/quotations/' + W.quoteId);
  await page.getByRole('button', { name: 'Convert to booking' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByLabel('Project code').fill('JM-' + run().slice(-6));
  await drawer.getByRole('button', { name: 'Create booking' }).click();
  await expect(page.getByRole('dialog', { name: /Booking .+ created/ })).toBeVisible();
  await page.getByRole('button', { name: 'Go to the booking' }).click();
  await expect(page).toHaveURL(/\/bookings\//);
  W.bookingId = page.url().split('/').pop()!;
  const booking = await call<{ project: Row }>('bookings/' + W.bookingId);
  W.projectId = booking.project.id;
  await page.getByRole('link', { name: 'Job: lines and measurements' }).click();
  await expect(page).toHaveURL('/jobs/' + W.bookingId);
  const lines = page.getByRole('list', { name: 'Lines of the job' });
  await expect(lines).toContainText(`${PAINT} · 0 of 899 sq ft · Hall walls, Bedroom 1 walls, Hall door`);
  await expect(page.locator('main')).not.toContainText('₹');
  await shot(page, 'job-screen-office');
  // A supervisor on the site and a manager to check the sheets.
  W.supervisor.phone = phone();
  const sup = await call<Row>('users', { name: 'Fictional Site Supervisor', phone: W.supervisor.phone, password: W.supervisor.password, role: 'supervisor' });
  await call('users/' + sup.id + '/projects', { projectIds: [W.projectId] }, 'PUT');
  W.manager.phone = phone();
  await call<Row>('users', { name: 'Fictional Manager', phone: W.manager.phone, password: W.manager.password, role: 'manager' });
});

test('the supervisor measures at 390 px, from the Job screen', async ({ browser }, info) => {
  test.skip(!W.bookingId, 'Needs the booking.');
  const { ctx, page } = await phonePage(browser, info, W.supervisor);
  await page.goto('/jobs');
  await page.getByRole('link', { name: /Mrs A\. Sharma/ }).click();
  await expect(page.getByRole('list', { name: 'Lines of the job' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'job-screen-supervisor');
  await page.getByRole('link', { name: 'Measure' }).click();
  await expect(page.getByRole('heading', { name: 'Measure the work' })).toBeVisible();
  // The quoted rows come in as the first sheet's rows; the tiles are measured on site.
  await expect(page.getByLabel('Line 1 measured total')).toHaveText('899 sq ft');
  const tiles = page.getByRole('region', { name: 'Line 2 · ' + TILES });
  await tiles.getByRole('button', { name: 'Add a row to line 2' }).click();
  await page.getByLabel('Line 2 row 1 place').fill('Hall floor');
  await page.getByLabel('Line 2 row 1 length').fill('20');
  await page.getByLabel('Line 2 row 1 breadth').fill('15');
  await expect(page.getByLabel('Line 2 measured total')).toHaveText('300 sq ft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'measurement-form');
  await page.locator('input[type=file][accept="image/*"]').setInputFiles(PNG);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page).toHaveURL(/\/job-measurements\/[0-9a-f-]{36}$/);
  W.firstSheet = page.url().split('/').pop()!;
  await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
  await phoneShot(page, 'measurement-submitted');
  // A second sheet takes the painting past the quoted 899 sq ft: the form says to ask for an extra.
  await page.goto('/jobs/' + W.bookingId + '/measure');
  const paint = page.getByRole('region', { name: 'Line 1 · ' + PAINT });
  await paint.getByRole('button', { name: 'Add a row to line 1' }).click();
  await page.getByLabel('Line 1 row 1 place').fill('Balcony wall');
  await page.getByLabel('Line 1 row 1 length').fill('10');
  await page.getByLabel('Line 1 row 1 height').fill('10');
  await page.locator('input[type=file][accept="image/*"]').setInputFiles(PNG);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/job-measurements\/[0-9a-f-]{36}$/);
  W.overSheet = page.url().split('/').pop()!;
  await expect(page.getByRole('heading', { name: 'Draft client measurement' })).toBeVisible();
  await phoneShot(page, 'measurement-draft');
  await page.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
  await ctx.close();
});

test('the manager verifies; past the agreed quantity needs the reason', async ({ page }) => {
  test.skip(!W.firstSheet || !W.overSheet, 'Needs the two sheets.');
  await signIn(page, W.manager);
  await page.goto('/job-measurements/' + W.firstSheet);
  await page.getByRole('button', { name: 'Verify and lock' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Verify and lock' }).click();
  await expect(page.getByRole('heading', { name: /Measurement JM\// })).toBeVisible();
  await expect(page.getByText('Not signed by client')).toBeVisible();
  await shot(page, 'measurement-verified');
  await page.goto('/job-measurements/' + W.overSheet);
  await expect(page.getByText('Measured past the agreed quantity')).toBeVisible();
  await page.getByRole('button', { name: 'Verify and lock' }).click();
  const dialog = page.getByRole('dialog', { name: 'Verify past the agreed quantity?' });
  await expect(dialog).toContainText(`${PAINT}: 999 of 899 sq ft`);
  await dialog.getByLabel('Why is the excess accepted?').fill('Balcony wall added on site at the client\'s request; extra to follow.');
  await shot(page, 'over-quoted-reason');
  await dialog.getByRole('button', { name: 'Verify and lock' }).click();
  await expect(page.getByRole('heading', { name: /Measurement JM\// })).toBeVisible();
});

test('the measurement sheet PDF, with and without rates', async ({ page }) => {
  test.skip(!W.firstSheet, 'Needs the verified sheet.');
  await signIn(page, W.manager);
  await page.goto('/job-measurements/' + W.firstSheet);
  const dir = process.env.E2E_SHOTS;
  for (const withRates of [false, true]) {
    if (withRates) await page.getByLabel('Show rates').check();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Measurement sheet (PDF)' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^Measurement-JM-.+\.pdf$/);
    const { readFileSync } = await import('node:fs');
    const bytes = readFileSync((await file.path())!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    if (dir) writeFileSync(join(dir, withRates ? 'measurement-sheet-with-rates.pdf' : 'measurement-sheet.pdf'), bytes);
  }
});

test('the supervisor files the client\'s signed copy, and a daily report row from the job\'s lines', async ({ browser }, info) => {
  test.skip(!W.firstSheet, 'Needs the verified sheet.');
  const { ctx, page } = await phonePage(browser, info, W.supervisor);
  await page.goto('/job-measurements/' + W.firstSheet);
  await expect(page.getByText('Not signed by client')).toBeVisible();
  await expect(page.getByLabel('Show rates')).toHaveCount(0);
  await page.getByRole('button', { name: 'File the signed copy' }).click();
  const dialog = page.getByRole('dialog', { name: "File the client's signed copy" });
  await dialog.getByLabel('Photo of the signed sheet').setInputFiles(PNG);
  await dialog.getByRole('button', { name: 'File signed copy' }).click();
  await expect(page.getByText('Signed by client', { exact: true })).toBeVisible();
  await phoneShot(page, 'signed-sheet');
  await page.goto('/jobs/' + W.bookingId);
  await expect(page.getByRole('list', { name: 'Measurement sheets' })).toContainText('Signed by client');
  await phoneShot(page, 'job-screen-after-measurement');
  // The day's report: a row picked from the job's lines takes its name and unit.
  await page.goto('/dpr/new?projectId=' + W.projectId);
  await page.getByRole('button', { name: 'Add work done' }).click();
  await page.getByLabel("Pick from the job's lines").selectOption({ label: `Line 2 · Flooring and tiling: ${TILES} (sq ft)` });
  await expect(page.getByLabel('What was done')).toHaveValue(`Flooring and tiling: ${TILES}`);
  await expect(page.getByLabel('Unit')).toHaveValue('sq ft');
  await page.getByLabel('Quantity').fill('80');
  await expect(page.getByText('A rough figure for the Job screen. Only a measurement is billed.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'dpr-row-from-job');
  await ctx.close();
});
