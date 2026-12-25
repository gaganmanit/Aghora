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

// --- Pass 12, Group 2: running and final bills by measurement --------------------------------------
//
// A works job for Mrs A. Sharma (painting and tiles, 20% at the start of work): the convert drawer
// proposes TK-SHARMA-2 and the trade name; the stage triggers and the billing; measured lines raise
// running bill 1 (the advance recovered, with the reason for an unsigned sheet); more measured raises
// running bill 2 for the new quantity only, its invoice summing tax by SAC; the rest measured, the
// final account by trade shows the balance due and signing raises the final bill; its print. A second
// job billed by stages shows a credit due, and a third, measured weeks ago, raises the two reminders.

const G = {
  run: run(),
  accountant: { phone: '', password: 'accounts-pass-123' },
  manager: { phone: '', password: 'manager-pass-123' },
  supervisor: { phone: '', password: 'super-pass-123', id: '' },
  bookingId: '',
  lines: [] as Array<{ id: string; lineNo: number }>,
};
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const daysBefore = (n: number) => new Date(Date.parse(istToday() + 'T00:00:00Z') - n * 86_400_000).toISOString().slice(0, 10);
type Who = { phone: string; password: string };

/** An API session as `who`, with JSON calls and file uploads. */
async function session(playwright: PW, info: TestInfo, who: Who) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', { data: { ...who, device: 'Pass 12 Group 2 checks' } });
  expect(login.status()).toBe(200);
  const token = (await login.json()).accessToken as string;
  await anon.dispose();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const call: Call = async (path, data, method = data === undefined ? 'GET' : 'POST') => {
    const r = await api.fetch('/api/' + path, { method, data, maxRedirects: 0 });
    expect(r.status(), method + ' ' + path + ': ' + (await r.text())).toBeLessThan(300);
    return r.json();
  };
  const photo = async (docType: string, docId: string) => {
    const r = await api.post('/api/files', { multipart: { docType, docId, file: PNG } });
    expect(r.status(), await r.text()).toBe(201);
  };
  return { call, photo };
}

/** A works quotation for `name`, approved, sent and accepted, converted by the owner with the site's supervisor. */
async function worksBooked(playwright: PW, info: TestInfo, name: string, lines: unknown[], stages: unknown[], code: string, bookingDate = istToday()) {
  const owner = await session(playwright, info, OWNER);
  const acc = await session(playwright, info, G.accountant);
  const lead = await acc.call<Row>('leads', { name, phone: phone(), source: 'referral', location: 'Kolar Road, Bhopal' });
  const q = await acc.call<Row>('quotations', { leadId: lead.id, kind: 'works', quoteDate: istToday(), validUntil: daysBefore(-30), siteLocation: 'Kolar Road, Bhopal', lines, stages });
  await acc.call('quotations/' + q.id + '/submit', {});
  await owner.call('quotations/' + q.id + '/approve', {});
  await acc.call('quotations/' + q.id + '/send', {});
  await acc.call('quotations/' + q.id + '/accept', {});
  const parties = await owner.call<Array<Row & { name: string; type: string }>>('parties');
  const client = parties.find((p) => p.type === 'client' && p.name === name);
  const b = await owner.call<Row & { projectId: string }>('leads/' + lead.id + '/convert', {
    quotationId: q.id,
    client: client ? { partyId: client.id } : { name, phone: phone(), address: 'Kolar Road, Bhopal', stateCode: '23' },
    project: { code, name: name.split(' ').at(-1) + ': painting', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
    bookingDate,
    supervisorUserId: G.supervisor.id,
  });
  return { lead, quote: q, booking: b };
}

/** A sheet recorded by the supervisor with a photo, submitted, and verified by the manager. */
async function measure(playwright: PW, info: TestInfo, bookingId: string, rows: unknown[], measuredOn = istToday()) {
  const sup = await session(playwright, info, G.supervisor);
  const mgr = await session(playwright, info, G.manager);
  const m = await sup.call<Row>('job-measurements', { bookingId, measuredOn, rows, requestId: randomUUID() });
  await sup.photo('job_measurement', m.id);
  await sup.call('job-measurements/' + m.id + '/submit', {});
  await mgr.call('job-measurements/' + m.id + '/approve', {});
  return m;
}

/** An invoice through its approvals: the accountant submits, the manager verifies, the owner approves. */
async function post(playwright: PW, info: TestInfo, invoiceId: string) {
  await (await session(playwright, info, G.accountant)).call('sales-invoices/' + invoiceId + '/submit', {});
  await (await session(playwright, info, G.manager)).call('sales-invoices/' + invoiceId + '/verify', {});
  await (await session(playwright, info, OWNER)).call('sales-invoices/' + invoiceId + '/approve', {});
}

const wallRow = (jobLineId: string, length: number, place: string) => ({ jobLineId, place, length: String(length), height: '10' });
const floorRow = (jobLineId: string, length: number, breadth: number, place: string) => ({ jobLineId, place, length: String(length), breadth: String(breadth) });

test('Group 2: converting proposes TK-SHARMA-2 and the trade name; the owner assigns the supervisor', async ({ page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  await owner.call('settings/company.gstin', { value: '23AAAFA1234B1Z9' }, 'PUT');
  await owner.call('settings/company.address', { value: '1 Fictional Office Road, Bhopal 462016' }, 'PUT');
  for (const who of ['accountant', 'manager', 'supervisor'] as const) {
    G[who].phone = phone();
    const u = await owner.call<Row>('users', { name: `Fictional ${who} ${G.run}`, phone: G[who].phone, password: G[who].password, role: who });
    if (who === 'supervisor') G.supervisor.id = u.id;
  }
  // The rate list's SAC goes onto each bill line: tiles under a second SAC (CA to confirm).
  const rates = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  if (!rates.some((r) => r.description === PAINT)) await owner.call('trade-rates/starter', {});
  const list = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  const paint = list.find((x) => x.description === PAINT)!;
  const tiles = list.find((x) => x.description === TILES)!;
  await owner.call('trade-rates/' + paint.id, { sellRatePaise: 2_800, sac: '9954', gstBps: 1800, expectedUpdatedAt: paint.updatedAt }, 'PATCH');
  await owner.call('trade-rates/' + tiles.id, { sellRatePaise: 3_500, sac: '9987', gstBps: 1800, expectedUpdatedAt: tiles.updatedAt }, 'PATCH');
  // The first Sharma job already has TK-SHARMA.
  const projects = await owner.call<Array<{ code: string }>>('projects');
  if (!projects.some((p) => p.code === 'TK-SHARMA')) await owner.call('projects', { code: 'TK-SHARMA', name: 'Sharma Residence (fictional)', type: 'turnkey', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' });
  const acc = await session(playwright, info, G.accountant);
  const lead = await acc.call<Row>('leads', { name: 'Mrs A. Sharma', phone: phone(), source: 'referral', location: 'Kolar Road, Bhopal' });
  const q = await acc.call<Row>('quotations', {
    leadId: lead.id, kind: 'works', quoteDate: istToday(), validUntil: daysBefore(-30), siteLocation: '14 Kolar Road, Bhopal',
    lines: [
      { tradeRateId: paint.id, trade: 'painting', description: PAINT, unit: 'sqft', qty: '1000', ratePaise: 2_800 },
      { tradeRateId: tiles.id, trade: 'flooring_tiling', description: TILES, unit: 'sqft', qty: '600', ratePaise: 3_500 },
    ],
    stages: [{ name: 'Start of work', bps: 2000 }, { name: 'On completion', bps: 8000 }],
  });
  await acc.call('quotations/' + q.id + '/submit', {});
  await owner.call('quotations/' + q.id + '/approve', {});
  await acc.call('quotations/' + q.id + '/send', {});
  await acc.call('quotations/' + q.id + '/accept', {});
  await signIn(page);
  await page.goto('/quotations/' + q.id);
  await page.getByRole('button', { name: 'Convert to booking' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByLabel('Project code')).toHaveValue(/^TK-SHARMA-\d+$/);
  await expect(drawer.getByLabel('Project name')).toHaveValue('Sharma: painting, flooring');
  await drawer.getByLabel('Assign supervisor').selectOption(G.supervisor.id);
  await shot(page, 'convert-drawer-code-and-trade-name');
  await drawer.getByRole('button', { name: 'Create booking' }).click();
  await expect(page.getByRole('dialog', { name: /Booking .+ created/ })).toBeVisible();
  await page.getByRole('button', { name: 'Go to the booking' }).click();
  await expect(page).toHaveURL(/\/bookings\/[0-9a-f-]{36}$/);
  G.bookingId = page.url().split('/').pop()!;
  G.lines = await owner.call('bookings/' + G.bookingId + '/job-lines');
});

test('Group 2: the stage triggers and the billing; the advance is demanded on the first measurement', async ({ page, playwright }, info) => {
  test.skip(!G.bookingId, 'Needs the booking.');
  await measure(playwright, info, G.bookingId, [wallRow(G.lines[0]!.id, 40, 'Hall walls')]);
  await signIn(page, G.accountant);
  await page.goto('/bookings/' + G.bookingId);
  await expect(page.getByRole('region', { name: 'Billing: by measurement' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Payment stages' })).toContainText('Billed by running bills');
  await shot(page, 'stage-triggers-and-billing');
  const acc = await session(playwright, info, G.accountant);
  const b = await acc.call<{ stages: Array<{ id: string; name: string; invoiceId: string | null }> }>('bookings/' + G.bookingId);
  const start = b.stages.find((s) => s.name === 'Start of work')!;
  await acc.call('bookings/' + G.bookingId + '/stages/' + start.id + '/demand', { invoiceDate: istToday() });
  const after = await acc.call<{ stages: Array<{ id: string; invoiceId: string | null }> }>('bookings/' + G.bookingId);
  await post(playwright, info, after.stages.find((s) => s.id === start.id)!.invoiceId!);
});

test('Group 2: running bill 1 from the measured lines, the advance recovered, the reason for an unsigned sheet', async ({ page, playwright }, info) => {
  test.skip(!G.bookingId, 'Needs the booking.');
  await signIn(page, G.accountant);
  await page.goto('/bookings/' + G.bookingId);
  await page.getByRole('link', { name: 'Raise running bill' }).click();
  await expect(page.getByRole('heading', { name: 'Running bill 1' })).toBeVisible();
  const lines = page.getByRole('list', { name: 'Lines of this bill' });
  await expect(lines.getByRole('listitem').first()).toContainText('400 sq ft');
  await expect(page.getByText('Advance recovered')).toBeVisible();
  await page.getByLabel('Why bill before the client signs?').fill('Client away this week; signs the sheet on the next visit.');
  await shot(page, 'running-bill-1-advance-recovered');
  await page.getByRole('button', { name: 'Raise bill' }).click();
  await expect(page).toHaveURL('/bookings/' + G.bookingId);
  const acc = await session(playwright, info, G.accountant);
  const b = await acc.call<{ worksBills: Array<{ billNo: number; salesInvoiceId: string }> }>('bookings/' + G.bookingId);
  await post(playwright, info, b.worksBills.find((x) => x.billNo === 1)!.salesInvoiceId);
});

test('Group 2: more measured; running bill 2 bills only the new quantity, and its invoice sums tax by SAC', async ({ page, playwright }, info) => {
  test.skip(!G.bookingId, 'Needs running bill 1.');
  await measure(playwright, info, G.bookingId, [wallRow(G.lines[0]!.id, 40, 'Bedrooms'), floorRow(G.lines[1]!.id, 30, 20, 'Hall and bedrooms')]);
  await signIn(page, G.accountant);
  await page.goto('/bookings/' + G.bookingId + '/running-bill');
  await expect(page.getByRole('heading', { name: 'Running bill 2' })).toBeVisible();
  const [paint, tiles] = await page.getByRole('list', { name: 'Lines of this bill' }).getByRole('listitem').all();
  await expect(paint!).toContainText('Billed before');
  await expect(paint!.locator('dt', { hasText: 'Billed before' }).locator('xpath=following-sibling::dd')).toHaveText('400 sq ft');
  await expect(paint!.locator('dt', { hasText: 'This bill' }).locator('xpath=following-sibling::dd')).toHaveText('400 sq ft');
  await expect(tiles!.locator('dt', { hasText: 'This bill' }).locator('xpath=following-sibling::dd')).toHaveText('600 sq ft');
  await page.getByLabel('Why bill before the client signs?').fill('Client away this week; signs the sheet on the next visit.');
  await shot(page, 'running-bill-2-new-quantity-only');
  await page.getByRole('button', { name: 'Raise bill' }).click();
  await expect(page).toHaveURL('/bookings/' + G.bookingId);
  const acc = await session(playwright, info, G.accountant);
  const b = await acc.call<{ worksBills: Array<{ billNo: number; salesInvoiceId: string }> }>('bookings/' + G.bookingId);
  const second = b.worksBills.find((x) => x.billNo === 2)!;
  await post(playwright, info, second.salesInvoiceId);
  await page.goto('/invoices/' + second.salesInvoiceId + '/print');
  const summary = page.getByRole('table', { name: 'Tax summary by SAC and rate' });
  await expect(summary).toContainText('9954');
  await expect(summary).toContainText('9987');
  await shot(page, 'invoice-tax-summary');
});

test('Group 2: the rest measured; the final account by trade shows the balance due, and signing raises the final bill', async ({ page, playwright }, info) => {
  test.skip(!G.bookingId, 'Needs running bill 2.');
  await measure(playwright, info, G.bookingId, [wallRow(G.lines[0]!.id, 20, 'Kitchen and passage')]);
  await signIn(page, G.manager);
  await page.goto('/bookings/' + G.bookingId);
  const card = page.getByRole('region', { name: 'Final account by trade' });
  await expect(card.getByRole('list', { name: 'Painting' })).toBeVisible();
  await expect(card).toContainText('of work is not billed yet, before GST. Signing raises a final bill for it as a draft.');
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'final-account-balance-due');
  await card.getByRole('button', { name: 'Mark signed' }).click();
  const dialog = page.getByRole('dialog', { name: 'Did both sides sign the final account by trade?' });
  await dialog.getByLabel('Scan of the signed final account').setInputFiles(PNG);
  await dialog.getByRole('button', { name: 'Mark signed' }).click();
  await expect(card.getByText(/^Signed on /)).toBeVisible();
  await expect(card).toContainText('Final bill:');
  await shot(page, 'final-account-signed-final-bill');
  await card.getByRole('link', { name: 'Print' }).click();
  await expect(page.getByRole('article', { name: 'Final account by trade' })).toBeVisible();
  await expect(page.getByTestId('signature-line')).toHaveCount(2);
  await shot(page, 'final-account-print');
});

test('Group 2: a job billed by stages and measured short shows a credit due; signing drafts the credit note', async ({ page, playwright }, info) => {
  test.skip(!G.supervisor.id, 'Needs the people.');
  const { booking } = await worksBooked(playwright, info, 'Mr R. Verma', [{ trade: 'painting', description: 'Exterior paint, 2 coats', unit: 'sqft', qty: '500', ratePaise: 3_000 }], [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }], 'TK-VERMA-' + G.run.slice(-4));
  const mgr = await session(playwright, info, G.manager);
  await mgr.call('bookings/' + booking.id + '/billing-mode', { mode: 'stages' }, 'PUT');
  const acc = await session(playwright, info, G.accountant);
  const stages = (await acc.call<{ stages: Array<{ id: string }> }>('bookings/' + booking.id)).stages;
  for (const s of stages) await acc.call('bookings/' + booking.id + '/stages/' + s.id + '/demand', { invoiceDate: istToday(), earlyReason: 'Client asked for the bills now (fictional)' });
  for (const s of (await acc.call<{ stages: Array<{ invoiceId: string }> }>('bookings/' + booking.id)).stages) await post(playwright, info, s.invoiceId);
  const lines = await mgr.call<Array<{ id: string }>>('bookings/' + booking.id + '/job-lines');
  await measure(playwright, info, booking.id, [wallRow(lines[0]!.id, 45, 'Front and side walls')]);
  await signIn(page, G.manager);
  await page.goto('/bookings/' + booking.id);
  const card = page.getByRole('region', { name: 'Final account by trade' });
  await expect(card).toContainText('was billed above the final measurement, before GST. Signing raises credit notes for it as drafts.');
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'final-account-credit-due');
  await card.getByRole('button', { name: 'Mark signed' }).click();
  const dialog = page.getByRole('dialog', { name: 'Did both sides sign the final account by trade?' });
  await dialog.getByLabel('Scan of the signed final account').setInputFiles(PNG);
  await dialog.getByRole('button', { name: 'Mark signed' }).click();
  await expect(card.getByRole('list', { name: 'Credit notes from this final account' })).toContainText('draft');
  await shot(page, 'final-account-credit-note-drafted');
});

test('Group 2: a job measured weeks ago raises the two reminders, to the manager first', async ({ page, playwright }, info) => {
  test.skip(!G.supervisor.id, 'Needs the people.');
  const { booking } = await worksBooked(playwright, info, 'Mrs K. Joshi', [{ trade: 'painting', description: 'Interior paint, 2 coats', unit: 'sqft', qty: '300', ratePaise: 2_800 }], [{ name: 'On completion', bps: 10000 }], 'TK-JOSHI-' + G.run.slice(-4), daysBefore(20));
  const mgr = await session(playwright, info, G.manager);
  const lines = await mgr.call<Array<{ id: string }>>('bookings/' + booking.id + '/job-lines');
  await measure(playwright, info, booking.id, [wallRow(lines[0]!.id, 30, 'All rooms')], daysBefore(16));
  await mgr.call('escalations/evaluate', {});
  const tickets = await mgr.call<Array<{ title: string }>>('escalations/tickets');
  const mine = tickets.filter((t) => t.title.includes('Mrs K. Joshi'));
  expect(mine.map((t) => t.title.split(':')[0]).sort()).toEqual(['All measured, no final account', 'Measured, not billed']);
  for (const t of mine) expect(t.title).not.toContain('₹');
  await signIn(page, G.manager);
  await page.goto('/escalations');
  await expect(page.getByText(/Measured, not billed: Mrs K\. Joshi/).first()).toBeVisible();
  await expect(page.getByText(/All measured, no final account: Mrs K\. Joshi/).first()).toBeVisible();
  await shot(page, 'reminder-tickets');
});
