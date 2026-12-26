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

// --- Pass 12, Group 3: the works job on site ----------------------------------------------------------
//
// A painting and tiling job for Mr K. Verma: the office adds an extra by quantity (60 sq ft of tiles)
// with a reduction (50 sq ft less painting) and its WhatsApp text; the client agrees; the extra line is
// measured and billed on a running bill, and an excess on the painting line becomes "Add extra for the
// excess", billed once on its own line. A land owner's unit on a RERA project is quoted and booked,
// and the plan-change question refuses Yes without its papers. A labourer works half a day on each of
// two jobs; "Set work for all" fills the job's trades. The material list drafts an indent; the
// supervisor issues putty for painting, records a cash buy with what was bought, and the client's
// tiles at 390 px. The site picks the job's checklists, and the job is handed over with a completion
// note that says "No defect repair period".

const T = {
  run: run(),
  accountant: { phone: '', password: 'accounts-pass-123' },
  manager: { phone: '', password: 'manager-pass-123' },
  supervisor: { phone: '', password: 'super-pass-123', id: '' },
  paintRateId: '',
  tilesRateId: '',
  bookingId: '',
  projectId: '',
  clientId: '',
  otherProjectId: '',
  landownerBookingId: '',
  lines: [] as Array<{ id: string; lineNo: number; description: string }>,
};

/** A file filed in Documents (a client's reply, a consent), as `who`. */
async function filed(playwright: PW, info: TestInfo, who: Who, meta: Record<string, unknown>) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const token = (await (await anon.post('/api/auth/login', { data: { ...who, device: 'Pass 12 Group 3 checks' } })).json()).accessToken as string;
  await anon.dispose();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const r = await api.post('/api/dms/documents', { multipart: { meta: JSON.stringify(meta), file: PNG } });
  expect(r.status(), await r.text()).toBe(201);
  const id = (await r.json()).id as string;
  await api.dispose();
  return id;
}

/** A works quotation for `name` through its approvals, converted by the owner with T's supervisor, and its agreement executed. */
async function g3Booked(playwright: PW, info: TestInfo, name: string, lines: unknown[], code: string) {
  const owner = await session(playwright, info, OWNER);
  const acc = await session(playwright, info, T.accountant);
  const lead = await acc.call<Row>('leads', { name, phone: phone(), source: 'referral', location: 'Hoshangabad Road, Bhopal' });
  const q = await acc.call<Row>('quotations', { leadId: lead.id, kind: 'works', quoteDate: istToday(), validUntil: daysBefore(-30), siteLocation: 'Hoshangabad Road, Bhopal', lines, stages: [{ name: 'On completion', bps: 10000 }] });
  await acc.call('quotations/' + q.id + '/submit', {});
  await owner.call('quotations/' + q.id + '/approve', {});
  await acc.call('quotations/' + q.id + '/send', {});
  await acc.call('quotations/' + q.id + '/accept', {});
  const b = await owner.call<Row & { projectId: string; clientPartyId: string }>('leads/' + lead.id + '/convert', {
    quotationId: q.id,
    client: { name, phone: phone(), address: 'Hoshangabad Road, Bhopal', stateCode: '23' },
    project: { code, name: name.split(' ').at(-2) + ': painting, flooring', siteAddress: 'Hoshangabad Road, Bhopal', stateCode: '23' },
    bookingDate: istToday(),
    supervisorUserId: T.supervisor.id,
  });
  await executed(playwright, info, b.id);
  return b;
}

/** A small complete PDF (a cross-reference table at the offset it names), standing for the signed copy. */
function signedPdf(tag: string) {
  const objects = [`<< /Type /Catalog /Pages 2 0 R /Lang (${tag}) >>`, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>'];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** The owner records the copy signed by both parties: the works booking is executed. */
async function executed(playwright: PW, info: TestInfo, bookingId: string) {
  const owner = await session(playwright, info, OWNER);
  const b = await owner.call<{ quotationId: string; agreementValuePaise: number }>('bookings/' + bookingId);
  const q = await owner.call<{ version: number }>('quotations/' + b.quotationId);
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const token = (await (await anon.post('/api/auth/login', { data: { ...OWNER, device: 'Pass 12 Group 3 checks' } })).json()).accessToken as string;
  await anon.dispose();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const r = await api.post('/api/bookings/' + bookingId + '/signed-agreement', {
    multipart: {
      clientSigner: 'The client (fictional)', aghoraSigner: 'Fictional partner', clientSignedOn: istToday(), aghoraSignedOn: istToday(),
      clientConfirmed: 'true', aghoraConfirmed: 'true', quotationId: b.quotationId, quotationVersion: String(q.version), agreementRevision: '0',
      taxablePaise: String(b.agreementValuePaise),
      file: { name: 'signed-copy.pdf', mimeType: 'application/pdf', buffer: signedPdf(bookingId) },
    },
  });
  expect(r.status(), await r.text()).toBe(200);
  await api.dispose();
}

/** A sheet by T's supervisor with a photo, submitted, and verified by T's manager (with a reason when past the agreed quantity). */
async function g3Measure(playwright: PW, info: TestInfo, bookingId: string, rows: unknown[], comment?: string) {
  const sup = await session(playwright, info, T.supervisor);
  const mgr = await session(playwright, info, T.manager);
  const m = await sup.call<Row>('job-measurements', { bookingId, measuredOn: istToday(), rows, requestId: randomUUID() });
  await sup.photo('job_measurement', m.id);
  await sup.call('job-measurements/' + m.id + '/submit', {});
  await mgr.call('job-measurements/' + m.id + '/approve', comment ? { comment } : {});
  return m;
}

async function g3Agree(playwright: PW, info: TestInfo, extraId: string) {
  const documentId = await filed(playwright, info, T.manager, { title: 'Client reply YES (fictional)', category: 'client', partyId: T.clientId });
  await (await session(playwright, info, T.manager)).call('booking-extras/' + extraId + '/agree', { note: 'Client replied YES on WhatsApp (fictional)', documentId });
}

test('Group 3: an extra by quantity with a reduction; its WhatsApp text', async ({ page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  await owner.call('settings/company.gstin', { value: '23AAAFA1234B1Z9' }, 'PUT');
  await owner.call('settings/company.address', { value: '1 Fictional Office Road, Bhopal 462016' }, 'PUT');
  for (const who of ['accountant', 'manager', 'supervisor'] as const) {
    T[who].phone = phone();
    const u = await owner.call<Row>('users', { name: `Fictional ${who} ${T.run}`, phone: T[who].phone, password: T[who].password, role: who });
    if (who === 'supervisor') T.supervisor.id = u.id;
  }
  const rates = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  if (!rates.some((r) => r.description === PAINT)) await owner.call('trade-rates/starter', {});
  const list = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  const paint = list.find((x) => x.description === PAINT)!;
  const tiles = list.find((x) => x.description === TILES)!;
  await owner.call('trade-rates/' + paint.id, { costRatePaise: 1_800, sellRatePaise: 2_800, sac: '9954', gstBps: 1800, expectedUpdatedAt: paint.updatedAt }, 'PATCH');
  await owner.call('trade-rates/' + tiles.id, { costRatePaise: 2_500, sellRatePaise: 3_500, sac: '9954', gstBps: 1800, expectedUpdatedAt: tiles.updatedAt }, 'PATCH');
  T.paintRateId = paint.id;
  T.tilesRateId = tiles.id;
  const b = await g3Booked(playwright, info, `Mr K. Verma ${T.run} (fictional)`, [
    { tradeRateId: paint.id, trade: 'painting', description: PAINT, unit: 'sqft', qty: '1000', ratePaise: 2_800 },
    { tradeRateId: tiles.id, trade: 'flooring_tiling', description: TILES, unit: 'sqft', qty: '600', ratePaise: 3_500 },
  ], 'VRM-' + T.run.slice(-5));
  T.bookingId = b.id;
  T.projectId = b.projectId;
  T.clientId = b.clientPartyId;
  T.lines = await owner.call('bookings/' + b.id + '/job-lines');

  await signIn(page, T.accountant);
  await page.goto('/bookings/' + T.bookingId);
  await page.getByRole('region', { name: 'Client extras' }).getByRole('button', { name: 'Add extra' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an extra' });
  await dialog.getByLabel('What is the extra work?').first().fill('Store room flooring, less painting there');
  await expect(dialog.getByRole('radio', { name: 'By quantity' })).toHaveAttribute('aria-checked', 'true');
  if ((await dialog.getByRole('listitem', { name: 'Extra line 1' }).count()) === 0) await dialog.getByRole('button', { name: 'Add from the rate list' }).click();
  const first = dialog.getByRole('listitem', { name: 'Extra line 1' });
  await first.getByLabel('Line from the rate list').selectOption(T.tilesRateId);
  await first.getByLabel('Quantity').fill('60');
  await dialog.getByRole('button', { name: 'Lower a job line' }).click();
  const second = dialog.getByRole('listitem', { name: 'Extra line 2' });
  await second.getByLabel('Job line to lower').selectOption(T.lines[0]!.id);
  await second.getByLabel('Description').fill('Less painting in the store room');
  await second.getByLabel('How much less').fill('50');
  await expect(dialog.getByText('Extra before GST: ₹700')).toBeVisible();
  await shot(page, 'extra-by-quantity-dialog');
  await dialog.getByRole('button', { name: 'Add extra' }).click();
  const card = page.getByRole('region', { name: 'Client extras' });
  await expect(card.getByRole('list', { name: 'Extra lines' })).toBeVisible();
  await shot(page, 'extra-by-quantity-office');
  // The WhatsApp text: unit, quantity and rate, and no cost.
  const href = await card.getByRole('link', { name: 'Send to client on WhatsApp' }).getAttribute('href');
  const text = decodeURIComponent(new URL(href!).searchParams.get('text') ?? '');
  expect(text).toContain(`1. ${TILES}: 60 sq ft at ₹35`);
  expect(text).not.toMatch(/cost rate|margin|₹25\b/i);
  expect(text).toContain('2. Less painting in the store room: 50 sq ft at ₹28 = −₹1,400');
  if (process.env.E2E_SHOTS) writeFileSync(join(process.env.E2E_SHOTS, 'extra-whatsapp-text.txt'), text + '\n');
  expectNoRepeat(await page.locator('[role=alert], [role=status]').allTextContents());
});

/** The same message is not shown twice on a screen (expectEachMessageOnce, in the browser). */
function expectNoRepeat(texts: string[]) {
  const long = texts.map((t) => t.trim().replace(/\s+/g, ' ')).filter((t) => t.length >= 20);
  expect(long.length).toBe(new Set(long).size);
}

test('Group 3: the client agrees; the extra line is measured and billed, and the excess on painting becomes its own extra, billed once', async ({ page, playwright }, info) => {
  test.skip(!T.bookingId, 'Needs the booking.');
  const acc = await session(playwright, info, T.accountant);
  const extras = await acc.call<Array<Row & { status: string }>>('bookings/' + T.bookingId + '/extras');
  const extra = (Array.isArray(extras) ? extras : (extras as unknown as { extras: Array<Row & { status: string }> }).extras).find((e) => e.status === 'proposed')!;
  await g3Agree(playwright, info, extra.id);
  T.lines = await acc.call('bookings/' + T.bookingId + '/job-lines');
  const [paint, tiles, added] = T.lines;
  expect(added).toBeTruthy();
  // Painting agreed 950 after the reduction; 960 measured (10 over, with the verifier's reason).
  await g3Measure(playwright, info, T.bookingId, [
    { jobLineId: paint!.id, place: 'Whole house walls', length: '96', height: '10' },
    { jobLineId: tiles!.id, place: 'Hall and rooms', length: '30', breadth: '20' },
    { jobLineId: added!.id, place: 'Store room', length: '10', breadth: '6' },
  ], 'Measured with the client; the excess goes on an extra');
  await signIn(page, T.accountant);
  await page.goto('/bookings/' + T.bookingId);
  await page.getByRole('link', { name: 'Raise running bill' }).click();
  await expect(page.getByRole('heading', { name: 'Running bill 1' })).toBeVisible();
  const billLines = page.getByRole('list', { name: 'Lines of this bill' });
  await expect(billLines).toContainText('950 sq ft');
  await expect(billLines).toContainText('60 sq ft');
  await shot(page, 'running-bill-with-extra-and-excess');
  await page.getByRole('button', { name: 'Add extra for the excess' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Excess quantity')).toHaveValue('10');
  await shot(page, 'add-extra-for-the-excess');
  await dialog.getByRole('button', { name: 'Add extra' }).click();
  await expect(dialog).toHaveCount(0);
  const why = page.getByLabel('Why bill before the client signs?');
  if (await why.count()) await why.fill('Client away this week; signs the sheet on the next visit.');
  await page.getByRole('button', { name: 'Raise bill' }).click();
  await expect(page).toHaveURL('/bookings/' + T.bookingId);
  const b1 = (await acc.call<{ worksBills: Array<{ billNo: number; id: string }> }>('bookings/' + T.bookingId)).worksBills.find((x) => x.billNo === 1)!;
  expect(b1).toBeTruthy();
  // The excess extra agreed, then measured on its own new line: bill 2 holds only those 10 sq ft.
  const all = await acc.call<Array<Row & { status: string }> | { extras: Array<Row & { status: string }> }>('bookings/' + T.bookingId + '/extras');
  const excess = (Array.isArray(all) ? all : all.extras).find((e) => e.status === 'proposed')!;
  await g3Agree(playwright, info, excess.id);
  T.lines = await acc.call('bookings/' + T.bookingId + '/job-lines');
  const excessLine = T.lines.at(-1)!;
  expect(excessLine.lineNo).toBe(4);
  await g3Measure(playwright, info, T.bookingId, [{ jobLineId: excessLine.id, place: 'Whole house walls', length: '1', height: '10' }]);
  const bill2 = await acc.call<{ lines: Array<{ jobLineId: string; qty: string }> }>('bookings/' + T.bookingId + '/running-bills', { billDate: istToday(), requestId: randomUUID(), unsignedReason: 'Client away this week; signs on the next visit.' });
  expect(bill2.lines).toEqual([expect.objectContaining({ jobLineId: excessLine.id, qty: '10.000' })]);
});

test('Group 3: a land owner\'s unit on a RERA project is quoted and booked; the plan-change question refuses Yes without its papers', async ({ page, playwright }, info) => {
  test.skip(!T.paintRateId, 'Needs the rate list.');
  const owner = await session(playwright, info, OWNER);
  const code = 'JV-' + T.run.slice(-5);
  const project = await owner.call<Row>('projects', { code, name: `Fictional JV apartments ${T.run}`, type: 'development', siteAddress: 'Ayodhya Bypass, Bhopal', stateCode: '23' });
  await owner.call('projects/' + project.id + '/rera', { reraNo: 'P-BPL-26-' + T.run.slice(-4), reraAccountId: null }, 'PUT');
  const unit = await owner.call<Row>('units', { projectId: project.id, unitNo: '201', unitType: '2BHK', areaSqft: '1000', ratePaise: 6_000_000 });
  await owner.call('units/' + unit.id, { share: 'landowner', landownerNote: 'Land owner share (fictional)' }, 'PATCH');
  const acc = await session(playwright, info, T.accountant);
  const lead = await acc.call<Row>('leads', { name: `Mr R. Gupta ${T.run} (fictional)`, phone: phone(), source: 'referral', location: 'Ayodhya Bypass, Bhopal' });
  await signIn(page, T.accountant);
  await page.goto('/quotations/new?kind=works&leadId=' + lead.id);
  await page.getByLabel("For a land owner's unit").selectOption(unit.id);
  await expect(page.getByText(/Work for the land owner in unit 201/)).toBeVisible();
  await page.getByRole('button', { name: 'Add from the rate list' }).click();
  const picker = page.getByRole('dialog', { name: 'Add from the rate list' });
  await picker.getByLabel('Search the rate list').fill(TILES);
  await picker.getByRole('button', { name: 'Add ' + TILES, exact: true }).click();
  await picker.getByRole('button', { name: 'Done' }).click();
  await page.getByLabel('Line 1 quantity').fill('400');
  await shot(page, 'landowner-quotation');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/);
  const quoteId = page.url().split('/').pop()!;
  await acc.call('quotations/' + quoteId + '/submit', {});
  await owner.call('quotations/' + quoteId + '/approve', {});
  await acc.call('quotations/' + quoteId + '/send', {});
  await acc.call('quotations/' + quoteId + '/accept', {});
  const b = await owner.call<Row & { projectId: string; clientPartyId: string }>('leads/' + lead.id + '/convert', { quotationId: quoteId, client: { name: `Mr R. Gupta ${T.run} (fictional)`, phone: phone(), address: 'Ayodhya Bypass, Bhopal', stateCode: '23' }, bookingDate: istToday() });
  expect(b.projectId).toBe(project.id);
  T.landownerBookingId = b.id;
  await executed(playwright, info, b.id);
  await page.goto('/bookings/' + b.id);
  // Booked into the JV project: no new project is made.
  await expect(page.getByText(code).first()).toBeVisible();
  await shot(page, 'landowner-booking');
  // An extra on a RERA project asks whether it changes the sanctioned plan.
  await acc.call<Row>('bookings/' + b.id + '/extras', { description: 'Skirting in the land owner\'s flat', lines: [{ tradeRateId: T.tilesRateId, description: TILES, qty: '30' }] });
  // The manager, in the same browser: the accountant signs out first.
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  await signIn(page, T.manager);
  await page.goto('/bookings/' + b.id);
  await page.getByRole('region', { name: 'Client extras' }).getByRole('button', { name: 'Client agreed' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('How did the client agree?').fill('Replied YES on WhatsApp (fictional)');
  await dialog.getByLabel("Screenshot of the client's reply").setInputFiles(PNG);
  await dialog.getByRole('radiogroup', { name: 'Does this change the sanctioned plan or specification?' }).getByRole('radio', { name: 'Yes' }).click();
  await dialog.getByRole('button', { name: 'Record agreement' }).click();
  await expect(dialog.getByRole('alert')).toContainText(/consent/i);
  await shot(page, 'plan-change-refused-without-papers');
  expectNoRepeat(await page.locator('[role=alert], [role=status]').allTextContents());
});

test('Group 3: half a day on each of two jobs, both screens; Set work for all at 390 px', async ({ browser, playwright }, info) => {
  test.skip(!T.projectId, 'Needs the job.');
  const owner = await session(playwright, info, OWNER);
  const other = await owner.call<Row>('projects', { code: 'OTH-' + T.run.slice(-5), name: `Fictional bungalow ${T.run}`, type: 'turnkey', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' });
  T.otherProjectId = other.id;
  await owner.call('users/' + T.supervisor.id + '/projects', { projectIds: [T.projectId, other.id] }, 'PUT');
  const sup = await session(playwright, info, T.supervisor);
  const added = await sup.call<{ labourer?: Row } & Row>('projects/' + T.projectId + '/labourers', { name: `Raju ${T.run} (fictional)`, skill: 'unskilled', requestId: randomUUID() });
  const rajuId = (added.labourer ?? added).id;
  await sup.call('projects/' + T.projectId + '/labourers', { name: `Mohan ${T.run} (fictional)`, skill: 'skilled', requestId: randomUUID() });
  const date = istToday();
  await sup.call('projects/' + other.id + '/attendance/' + date, { entries: [{ partyId: rajuId, status: 'H', otHours: '0' }] }, 'PUT');
  const { ctx, page } = await phonePage(browser, info, T.supervisor);
  await page.goto('/labour?projectId=' + T.projectId + '&date=' + date);
  await page.getByRole('button', { name: `Raju ${T.run} (fictional) half day` }).click();
  // Set work for all: the job's trades are its tasks.
  await page.getByRole('combobox', { name: 'Set work for all' }).selectOption({ label: 'Painting' });
  await page.getByRole('button', { name: `Mohan ${T.run} (fictional) present` }).click();
  await expect(page.getByRole('combobox', { name: `Mohan ${T.run} (fictional) task` })).toHaveValue(/.+/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'set-work-for-all');
  await page.getByRole('button', { name: /Save attendance/ }).click();
  const list = page.getByRole('list', { name: 'Half days on two jobs' });
  await expect(list).toContainText(`Raju ${T.run} (fictional): Half here and half on OTH-`);
  await phoneShot(page, 'half-day-on-two-jobs-here');
  await page.goto('/labour?projectId=' + other.id + '&date=' + date);
  await expect(page.getByText(/half on VRM-/).first()).toBeVisible();
  await phoneShot(page, 'half-day-on-two-jobs-other');
  expectNoRepeat(await page.locator('[role=alert], [role=status]').allTextContents());
  await ctx.close();
});

test('Group 3: the material list and its draft indent', async ({ page, playwright }, info) => {
  test.skip(!T.landownerBookingId, "Needs the land owner's job (its 400 sq ft of tiles is still open).");
  const owner = await session(playwright, info, OWNER);
  // Putty for painting (used again by the stock issue) and adhesive for tiling.
  const putty = await owner.call<Row>('items', { code: 'PUT-' + T.run.slice(-5), name: `Wall putty ${T.run}`, category: 'material', uom: 'kg', hsnSac: '3214', gstBps: 1800 });
  const puttyNorm = await owner.call<Row>('norms', { name: `Putty per sq ft ${T.run}`, activityUom: 'sqft', itemId: putty.id, qtyPerUnit: '0.05', tolerancePct: 10 });
  await owner.call('trade-rates/' + T.paintRateId + '/norms', { normIds: [puttyNorm.id] }, 'PUT');
  (T as unknown as { puttyId: string }).puttyId = putty.id;
  const adhesive = await owner.call<Row>('items', { code: 'ADH-' + T.run.slice(-5), name: `Tile adhesive ${T.run}`, category: 'material', uom: 'kg', hsnSac: '3214', gstBps: 1800 });
  const adhesiveNorm = await owner.call<Row>('norms', { name: `Adhesive per sq ft ${T.run}`, activityUom: 'sqft', itemId: adhesive.id, qtyPerUnit: '0.3', tolerancePct: 10 });
  await owner.call('trade-rates/' + T.tilesRateId + '/norms', { normIds: [adhesiveNorm.id] }, 'PUT');
  await signIn(page, T.manager);
  await page.goto('/bookings/' + T.landownerBookingId);
  await page.getByRole('link', { name: 'Material list' }).click();
  await expect(page.getByRole('list', { name: 'Material to order' })).toContainText(`Tile adhesive ${T.run}`);
  await expect(page.getByRole('list', { name: 'Material to order' })).toContainText('120 kg');
  await shot(page, 'material-list');
  await page.getByRole('button', { name: 'Draft indent' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Draft indent' });
  await dialog.getByLabel('Needed on site by').fill(daysBefore(-7));
  await shot(page, 'material-list-draft-indent');
  await dialog.getByRole('button', { name: 'Make the draft' }).click();
  await expect(page).toHaveURL(/\/indents\/[0-9a-f-]{36}$/);
  await expect(page.getByText(`Tile adhesive ${T.run}`).first()).toBeVisible();
  await shot(page, 'material-list-indent-drafted');
  // The Verma job is all measured: its list says nothing is left to order.
  await page.goto('/bookings/' + T.bookingId + '/material-list');
  await expect(page.getByText('The lines with norms are all measured, so nothing is left to order.')).toBeVisible();
});

test('Group 3: the supervisor issues putty for painting, buys in cash with what was bought, and records the client\'s tiles, at 390 px', async ({ browser, playwright }, info) => {
  test.skip(!T.bookingId, 'Needs the job.');
  const puttyId = (T as unknown as { puttyId?: string }).puttyId;
  test.skip(!puttyId, 'Needs the putty norm.');
  // Putty received on the job: an order and its delivery.
  const owner = await session(playwright, info, OWNER);
  const vendor = await owner.call<Row>('parties', { type: 'vendor', name: `Fictional paint store ${T.run}`, stateCode: '23' });
  const visit = await owner.call<Row>('vendors/' + vendor.id + '/verifications', { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional visit' });
  await owner.photo('vendor_verification', visit.id);
  await owner.call('vendor-verifications/' + visit.id + '/record', {});
  await owner.call('vendor-items', { vendorId: vendor.id, itemId: puttyId, ratePaise: 2_000, gstBps: 1800, preferredRank: 1, validFrom: istToday() });
  const po = await owner.call<Row & { lines: Row[] }>('purchase-orders', { vendorId: vendor.id, projectId: T.projectId, poDate: istToday(), lines: [{ itemId: puttyId, qty: '100', ratePaise: 2_000, gstBps: 1800 }] });
  for (const action of ['submit', 'verify', 'approve']) await owner.call('purchase-orders/' + po.id + '/' + action, {});
  const issued = await owner.call<{ lines: Row[] }>('purchase-orders/' + po.id);
  const grn = await owner.call<Row>('grns', { purchaseOrderId: po.id, grnDate: istToday(), lines: [{ poLineId: issued.lines[0]!.id, receivedQty: '100', rejectedQty: '0' }] });
  await owner.photo('grn', grn.id);
  await owner.call('grns/' + grn.id + '/submit', {});

  const { ctx, page } = await phonePage(browser, info, T.supervisor);
  await page.goto('/stock');
  const site = page.getByRole('combobox', { name: 'Site' });
  if (await site.count()) await site.selectOption(T.projectId);
  await page.getByRole('button', { name: 'Issue to work' }).first().click();
  const issue = page.getByRole('dialog', { name: 'Issue to work' });
  await issue.getByLabel('Site').selectOption(T.projectId);
  await issue.getByLabel('Item').selectOption(puttyId);
  await expect(issue.getByLabel('For which trade?')).toHaveValue('painting');
  await issue.getByLabel(/^Quantity used/).fill('12');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'issue-with-its-trade');
  await issue.getByRole('button', { name: 'Issue' }).click();
  await expect(issue).toHaveCount(0);

  await page.goto('/site-cash/new?projectId=' + T.projectId);
  const what = page.getByLabel(/^What for/);
  await what.selectOption({ index: 1 });
  await page.getByLabel(/^Amount/).fill('450');
  await page.getByLabel(/Take a photo/).setInputFiles(PNG);
  await page.getByLabel(/^Item/).selectOption(puttyId);
  await page.getByLabel(/^Quantity \(kg\)/).fill('20');
  await page.getByLabel('For which trade?').selectOption('painting');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'spend-with-what-was-bought');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page).toHaveURL(/\/site-cash\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Bought', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(`20 kg Wall putty ${T.run}`)).toBeVisible();
  await phoneShot(page, 'spend-bought-detail');

  await page.goto('/jobs/' + T.bookingId + '/client-material');
  const move = page.locator('main');
  await move.getByRole('button', { name: 'Record', exact: true }).click();
  await move.getByRole('radiogroup', { name: 'What happened' }).getByText('Received', { exact: true }).click();
  await move.getByLabel('Material').fill('Client tiles 600 x 600 (fictional)');
  await move.getByLabel('Unit').fill('boxes');
  await move.getByLabel('Quantity').fill('40');
  await move.locator('input[type=file]').first().setInputFiles(PNG);
  await move.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('list', { name: "Client's material" })).toContainText('40 boxes with us');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phoneShot(page, 'client-material');
  expectNoRepeat(await page.locator('[role=alert], [role=status]').allTextContents());
  await ctx.close();
});

test('Group 3: the site picks the job\'s checklists; the job is handed over with "No defect repair period"', async ({ page }) => {
  test.skip(!T.bookingId, 'Needs the job.');
  await signIn(page, T.manager);
  await page.goto('/quality');
  await page.getByRole('combobox', { name: 'Site' }).first().selectOption(T.projectId);
  await expect(page.getByText("This job's trades: Flooring and tiling, Painting")).toBeVisible();
  await shot(page, 'suggested-checklists');
  await page.getByRole('button', { name: "Use the job's checklists" }).click();
  await expect(page.getByText('Not started').first()).toBeVisible();

  await page.goto('/bookings/' + T.bookingId);
  await page.getByRole('link', { name: 'Hand over the job' }).click();
  await expect(page.getByRole('heading', { name: 'Hand over the job' })).toBeVisible();
  await expect(page.getByLabel('Unit')).toHaveCount(0);
  await expect(page.getByLabel(/Defect repair period/)).toHaveValue('0');
  await page.getByLabel(/Received by/).fill(`Mr K. Verma ${T.run} (fictional)`);
  await page.getByRole('button', { name: 'Tick all' }).click();
  await shot(page, 'works-completion-note-form');
  await page.getByRole('button', { name: 'Save completion note' }).click();
  await expect(page).toHaveURL(/\/handover\/[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: 'Completion note' }).click();
  await expect(page.getByRole('heading', { name: 'Job completion note' })).toBeVisible();
  await expect(page.getByText('No defect repair period.')).toBeVisible();
  // Painting prints its agreed 950 sq ft; the 10 over is on its own extra line, printed once.
  const work = page.locator('article table').first();
  await expect(work.getByRole('row').nth(1)).toContainText('950 sq ft');
  await expect(work.getByRole('row').nth(4)).toContainText('10 sq ft');
  await expect(page.getByText('Client tiles 600 x 600 (fictional)')).toBeVisible();
  await expect(page.locator('article')).not.toContainText('₹');
  await shot(page, 'works-completion-note');
});

// --- Pass 12, Group 4: the works job's money -----------------------------------------------------------
//
// Two painting contractors who take the trade (one also tiling) with rates beside our cost; a work order
// made from a job's quoted lines, his rate above our cost with the reason; the client's measurement
// copied into his book; the RA bill with the 194C note (limits in Settings, CA to confirm); one payment
// ticking three bills on two jobs; the budget from the job with a line left out; the job's money by
// trade line; the list of works jobs; design 12 for owner, manager, accountant and supervisor (no
// money), picked in Settings. The opening advance applied to an order posts the company's opening, so
// it runs only with E2E_P12_OPENING=post-opening on a database of its own.

const G4 = {
  run: run(),
  accountant: { phone: '', password: 'accounts-pass-123' },
  manager: { phone: '', password: 'manager-pass-123' },
  supervisor: { phone: '', password: 'super-pass-123', id: '' },
  painter: '',
  tiler: '',
  painterName: '',
  item: '',
  jobA: { id: '', projectId: '', projectCode: '', lines: [] as Array<{ id: string; lineNo: number }> },
  jobB: { id: '', projectId: '', lines: [] as Array<{ id: string; lineNo: number }> },
  woA: '',
};
const pan = () => 'AAAP' + 'ABCDEFGHJK'[Math.floor(Math.random() * 10)] + String(Math.floor(Math.random() * 9000) + 1000) + 'F';

/** A works quotation booked by the owner with G4's supervisor on the site. */
async function g4Booked(playwright: PW, info: TestInfo, name: string, lines: unknown[], code: string) {
  const owner = await session(playwright, info, OWNER);
  const acc = await session(playwright, info, G4.accountant);
  const lead = await acc.call<Row>('leads', { name, phone: phone(), source: 'referral', location: 'Bawadiya Kalan, Bhopal' });
  const q = await acc.call<Row>('quotations', { leadId: lead.id, kind: 'works', quoteDate: istToday(), validUntil: daysBefore(-30), siteLocation: 'Bawadiya Kalan, Bhopal', lines, stages: [{ name: 'On completion', bps: 10000 }] });
  await acc.call('quotations/' + q.id + '/submit', {});
  await owner.call('quotations/' + q.id + '/approve', {});
  await acc.call('quotations/' + q.id + '/send', {});
  await acc.call('quotations/' + q.id + '/accept', {});
  const b = await owner.call<Row & { projectId: string }>('leads/' + lead.id + '/convert', {
    quotationId: q.id,
    client: { name, phone: phone(), address: 'Bawadiya Kalan, Bhopal', stateCode: '23' },
    project: { code, name: name.split(' ').slice(0, 3).join(' ') + ': painting', siteAddress: 'Bawadiya Kalan, Bhopal', stateCode: '23' },
    bookingDate: istToday(),
    supervisorUserId: G4.supervisor.id,
  });
  const lines2 = await owner.call<Array<{ id: string; lineNo: number }>>('bookings/' + b.id + '/job-lines');
  return { id: b.id, projectId: b.projectId, projectCode: code, lines: lines2 };
}

/** A client sheet on the job by G4's supervisor, verified by G4's manager. */
async function g4Measure(playwright: PW, info: TestInfo, bookingId: string, rows: unknown[]) {
  const sup = await session(playwright, info, G4.supervisor);
  const mgr = await session(playwright, info, G4.manager);
  const m = await sup.call<Row>('job-measurements', { bookingId, measuredOn: istToday(), rows, requestId: randomUUID() });
  await sup.photo('job_measurement', m.id);
  await sup.call('job-measurements/' + m.id + '/submit', {});
  await mgr.call('job-measurements/' + m.id + '/approve', {});
  return m;
}

/** His book copied from the client's sheet, with a photo, submitted and approved; then an RA bill on it, left as a draft or posted. */
async function g4BookAndBill(playwright: PW, info: TestInfo, woId: string, jobMeasurementId: string | null, postBill = true) {
  const owner = await session(playwright, info, OWNER);
  const mgr = await session(playwright, info, G4.manager);
  const acc = await session(playwright, info, G4.accountant);
  if (jobMeasurementId) {
    const copied = await mgr.call<{ measurement: Row }>('work-orders/' + woId + '/copy-job-measurement', { jobMeasurementId });
    await mgr.photo('measurement', copied.measurement.id);
    await mgr.call('measurements/' + copied.measurement.id + '/submit', {});
    await owner.call('measurements/' + copied.measurement.id + '/approve', {});
  }
  const ra = await acc.call<Row>('ra-bills', { workOrderId: woId, billDate: istToday(), deductions: [] });
  if (!postBill) return ra;
  await acc.call('ra-bills/' + ra.id + '/submit', {});
  await mgr.call('ra-bills/' + ra.id + '/verify', {});
  await owner.call('ra-bills/' + ra.id + '/approve', {});
  return ra;
}

test('Group 4: contractors filtered by Painting, with their rates beside our cost', async ({ page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  await owner.call('settings/company.gstin', { value: '23AAAFA1234B1Z9' }, 'PUT');
  await owner.call('settings/company.address', { value: '1 Fictional Office Road, Bhopal 462016' }, 'PUT');
  for (const who of ['accountant', 'manager', 'supervisor'] as const) {
    G4[who].phone = phone();
    const u = await owner.call<Row>('users', { name: `Fictional ${who} G4 ${G4.run}`, phone: G4[who].phone, password: G4[who].password, role: who });
    if (who === 'supervisor') G4.supervisor.id = u.id;
  }
  const rates = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  if (!rates.some((r) => r.description === PAINT)) await owner.call('trade-rates/starter', {});
  const list = await owner.call<Array<Row & { description: string; updatedAt: string }>>('trade-rates');
  const paint = list.find((x) => x.description === PAINT)!;
  const tiles = list.find((x) => x.description === TILES)!;
  await owner.call('trade-rates/' + paint.id, { costRatePaise: 1_800, sellRatePaise: 2_800, sac: '9954', gstBps: 1800, expectedUpdatedAt: paint.updatedAt }, 'PATCH');
  await owner.call('trade-rates/' + tiles.id, { costRatePaise: 2_500, sellRatePaise: 3_500, sac: '9954', gstBps: 1800, expectedUpdatedAt: tiles.updatedAt }, 'PATCH');
  const acc = await session(playwright, info, G4.accountant);
  G4.painterName = `Sunil Painting Labour ${G4.run} (fictional)`;
  G4.painter = (await acc.call<Row>('contractors', { name: G4.painterName, pan: pan(), profile: { model: 'labour_only', tradeKeys: ['painting'] } })).id;
  G4.tiler = (await acc.call<Row>('contractors', { name: `Raju Tiles and Paint ${G4.run} (fictional)`, pan: pan(), profile: { model: 'labour_only', tradeKeys: ['flooring_tiling', 'painting'] } })).id;
  const card = await acc.call<Row & { items: Row[] }>('rate-cards', {
    contractorId: G4.painter, title: 'Painting rates (fictional)', validFrom: daysBefore(30),
    items: [{ description: 'Emulsion two coats on putty', uom: 'sqft', measureType: 'area', ratePaise: 2_000, gstBps: 0, trade: 'painting' }],
  });
  G4.item = card.items[0]!.id;
  await acc.call('rate-cards', {
    contractorId: G4.tiler, title: 'Tiling and painting rates (fictional)', validFrom: daysBefore(30),
    items: [
      { description: 'Tile laying 600 x 600', uom: 'sqft', measureType: 'area', ratePaise: 2_200, gstBps: 0, trade: 'flooring_tiling' },
      { description: 'Emulsion, labour only', uom: 'sqft', measureType: 'area', ratePaise: 1_600, gstBps: 0, trade: 'painting' },
    ],
  });
  // The 194C limits, filled as if the CA had confirmed them: a small bill reads "Below the 194C limits".
  await owner.call('settings/tds.194c_single_limit_paise', { value: 3_000_000 }, 'PUT');
  await owner.call('settings/tds.194c_year_limit_paise', { value: 10_000_000 }, 'PUT');
  G4.jobA = await g4Booked(playwright, info, `Mrs P. Dubey ${G4.run} (fictional)`, [
    { tradeRateId: paint.id, trade: 'painting', description: PAINT, unit: 'sqft', qty: '1000', ratePaise: 2_800 },
    { tradeRateId: tiles.id, trade: 'flooring_tiling', description: TILES, unit: 'sqft', qty: '600', ratePaise: 3_500 },
    { trade: 'flooring_tiling', description: 'Tile skirting 4 inch', unit: 'rft', qty: '100', ratePaise: 6_000 },
  ], 'G4A-' + G4.run.slice(-5));
  G4.jobB = await g4Booked(playwright, info, `Mr S. Tiwari ${G4.run} (fictional)`, [
    { tradeRateId: paint.id, trade: 'painting', description: PAINT, unit: 'sqft', qty: '500', ratePaise: 2_800 },
  ], 'G4B-' + G4.run.slice(-5));

  await signIn(page);
  await page.goto('/contractors');
  await page.getByRole('combobox', { name: 'Trade' }).selectOption('painting');
  await expect(page.getByText(G4.painterName).first()).toBeVisible();
  await expect(page.getByText(`Raju Tiles and Paint ${G4.run} (fictional)`).first()).toBeVisible();
  await expect(page.locator('main')).toContainText('₹18');
  await shot(page, 'contractors-by-trade');
});

test("Group 4: a work order from the job's quoted lines for a labour contractor, his rate above our cost with the reason", async ({ page, playwright }, info) => {
  test.skip(!G4.jobA.id, 'Needs the job.');
  await signIn(page, G4.manager);
  await page.goto('/jobs/' + G4.jobA.id + '/work-order');
  await expect(page.getByRole('heading', { name: 'Work order for this job' })).toBeVisible();
  // Ticking the painting line lists those who take painting first.
  await page.getByRole('checkbox', { name: `Line 1: ${PAINT}` }).check();
  await expect(page.getByText('Our cost ₹18.00 per sq ft')).toBeVisible();
  await page.getByRole('combobox', { name: 'Contractor' }).selectOption({ label: `${G4.painterName} · takes this trade` });
  await page.getByRole('combobox', { name: 'His item for line 1' }).selectOption(G4.item);
  await page.getByLabel('Quantity for line 1').fill('1000');
  await expect(page.getByText('Above our cost')).toBeVisible();
  await page.getByLabel('Why above our cost, line 1').fill('Only painter free this month; finishes before Holi (fictional)');
  await shot(page, 'wo-from-job-above-cost');
  await page.getByRole('button', { name: 'Make the work order' }).click();
  await expect(page).toHaveURL(/\/work-orders\/[0-9a-f-]{36}$/);
  G4.woA = page.url().split('/').pop()!;
  const mgr = await session(playwright, info, G4.manager);
  const owner = await session(playwright, info, OWNER);
  await mgr.call('work-orders/' + G4.woA + '/submit', {});
  await owner.call('work-orders/' + G4.woA + '/verify', {});
  await owner.call('work-orders/' + G4.woA + '/approve', {});
});

test("Group 4: the client's measurement copied into his book, and the RA bill with the 194C note", async ({ page, playwright }, info) => {
  test.skip(!G4.woA, 'Needs the work order.');
  await g4Measure(playwright, info, G4.jobA.id, [wallRow(G4.jobA.lines[0]!.id, 40, 'Hall and passage walls')]);
  await signIn(page, G4.manager);
  await page.goto('/work-orders/' + G4.woA);
  const card = page.getByText('Copy client measurement', { exact: true });
  await expect(card).toBeVisible();
  await shot(page, 'copy-client-measurement');
  await page.getByRole('button', { name: /^Copy/ }).first().click();
  await expect(page).toHaveURL(/\/measurements\/[0-9a-f-]{36}$/);
  await expect(page.locator('main')).toContainText('400');
  await shot(page, 'his-book-from-the-client-sheet');
  const mbId = page.url().split('/').pop()!;
  const mgr = await session(playwright, info, G4.manager);
  const owner = await session(playwright, info, OWNER);
  await mgr.photo('measurement', mbId);
  await mgr.call('measurements/' + mbId + '/submit', {});
  await owner.call('measurements/' + mbId + '/approve', {});
  const ra = await g4BookAndBill(playwright, info, G4.woA, null, false);
  await page.goto('/ra-bills/' + ra.id);
  await expect(page.getByText('Below the 194C limits in Settings: TDS may not be due on this bill.')).toBeVisible();
  await shot(page, 'ra-bill-194c-note');
  const acc = await session(playwright, info, G4.accountant);
  await acc.call('ra-bills/' + ra.id + '/submit', {});
  await mgr.call('ra-bills/' + ra.id + '/verify', {});
  await owner.call('ra-bills/' + ra.id + '/approve', {});
});

test("Group 4: one payment ticks three of his bills on two jobs", async ({ page, playwright }, info) => {
  test.skip(!G4.woA, 'Needs the work order.');
  // A second bill on job A, and an order and a bill on job B.
  const second = await g4Measure(playwright, info, G4.jobA.id, [wallRow(G4.jobA.lines[0]!.id, 30, 'Bedroom walls')]);
  await g4BookAndBill(playwright, info, G4.woA, second.id);
  const mgr = await session(playwright, info, G4.manager);
  const owner = await session(playwright, info, OWNER);
  const woB = await mgr.call<Row>('bookings/' + G4.jobB.id + '/work-order', {
    contractorId: G4.painter, contractModel: 'labour_only', title: 'Painting (fictional)', woDate: istToday(), retentionBps: 0,
    lines: [{ jobLineId: G4.jobB.lines[0]!.id, rateItemId: G4.item, qty: '500', overCostReason: 'Same painter as the next street (fictional)' }],
  });
  await mgr.call('work-orders/' + woB.id + '/submit', {});
  await owner.call('work-orders/' + woB.id + '/verify', {});
  await owner.call('work-orders/' + woB.id + '/approve', {});
  const b1 = await g4Measure(playwright, info, G4.jobB.id, [wallRow(G4.jobB.lines[0]!.id, 25, 'Front room walls')]);
  await g4BookAndBill(playwright, info, woB.id, b1.id);

  await signIn(page, G4.accountant);
  await page.goto('/contractors/' + G4.painter);
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Pay ${G4.painterName}` });
  const bills = dialog.getByRole('list', { name: 'Open bills' });
  await expect(bills.getByRole('checkbox')).toHaveCount(3);
  for (const box of await bills.getByRole('checkbox').all()) await box.check();
  await dialog.getByRole('combobox', { name: 'Pay from' }).selectOption({ index: 1 });
  await expect(dialog.getByText('3 bills ticked')).toBeVisible();
  await shot(page, 'pay-three-bills');
  await dialog.getByRole('button', { name: 'Make payment voucher' }).click();
  await expect(page).toHaveURL(/\/vouchers\/[0-9a-f-]{36}$/);
  await expect(page.locator('main')).toContainText(G4.painterName);
  await shot(page, 'payment-voucher-for-three-bills');
});

test('Group 4: the budget from the job, with the line that has no cost rate left out', async ({ page, playwright }, info) => {
  test.skip(!G4.jobA.id, 'Needs the job.');
  const owner = await session(playwright, info, OWNER);
  const split = await owner.call<{ value: unknown }>('settings/budget.split_bps');
  // The budget split in Settings, only when the company has none yet (fictional shares).
  if (!split.value) await owner.call('settings/budget.split_bps', { value: { material: 5500, labour: 1500, subcontract: 2500, other: 500 } }, 'PUT');
  await signIn(page);
  await page.goto('/analytics');
  const row = page.getByRole('listitem').filter({ has: page.getByText(G4.jobA.projectCode + ' · ') }).filter({ has: page.getByRole('button', { name: /Set budget|Edit budget/ }) });
  await row.getByRole('button', { name: /Set budget|Edit budget/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Fill budget from the quotation|Replace with the quotation's cost/ }).click();
  await expect(dialog.getByText(/Not in the budget: line 3, Tile skirting 4 inch \(no cost rate\)/)).toBeVisible();
  await shot(page, 'budget-from-the-job');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
});

test("Group 4: the job's money: profit by trade line, matching the books", async ({ page }) => {
  test.skip(!G4.jobA.id, 'Needs the job.');
  await signIn(page);
  await page.goto('/jobs/' + G4.jobA.id + '/money');
  await expect(page.getByRole('table', { name: 'Painting' })).toBeVisible();
  await expect(page.getByLabel('Cost of Painting')).toContainText('₹14,000');
  await expect(page.getByText(/Matches the books:/).first()).toBeVisible();
  await expect(page.getByRole('table', { name: 'Flooring and tiling' })).toContainText('Cannot check');
  await shot(page, 'job-money-by-trade');
});

test('Group 4: Works jobs in Sales lists the jobs by status', async ({ page }) => {
  test.skip(!G4.jobA.id, 'Needs the job.');
  await signIn(page, G4.accountant);
  await page.goto('/works-jobs');
  await expect(page.getByRole('heading', { name: 'Works jobs' })).toBeVisible();
  const jobs = page.getByRole('list', { name: 'Trade works jobs' });
  await expect(jobs).toContainText(`Mrs P. Dubey ${G4.run} (fictional)`);
  await expect(jobs).toContainText('Running');
  await shot(page, 'works-jobs-list');
});

test('Group 4: design 12 for owner, manager and accountant, and for the supervisor with no money; picked in Settings', async ({ page, browser, playwright }, info) => {
  test.skip(!G4.jobA.id, 'Needs the job.');
  await signIn(page);
  await page.goto('/settings');
  const card = page.getByRole('listitem', { name: 'Works jobs design' });
  await expect(card.getByText('Pass 12')).toBeVisible();
  await card.getByRole('button', { name: 'Use this design' }).click();
  await expect(card.getByRole('button', { name: 'In use' })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Works jobs' })).toBeVisible();
  const row = page.getByRole('row', { name: new RegExp(`Mrs P\\. Dubey ${G4.run}`) });
  // Job A's skirting line has no cost rate, so its margin cannot be estimated; job B's can.
  await expect(row).toContainText('Cannot check');
  await expect(row.getByRole('link', { name: 'Next: Bill' })).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(`Mr S\\. Tiwari ${G4.run}`) })).toContainText('estimate');
  await shot(page, 'design-12-owner');
  try {
    for (const [who, name] of [[G4.manager, 'manager'], [G4.accountant, 'accountant']] as const) {
      const ctx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
      const office = await ctx.newPage();
      await signIn(office, who);
      await office.goto('/?design=works-jobs');
      await expect(office.getByRole('heading', { name: 'Works jobs' })).toBeVisible();
      await expect(office.getByRole('row', { name: new RegExp(`Mrs P\\. Dubey ${G4.run}`) })).toBeVisible();
      if (name === 'accountant') await expect(office.getByRole('columnheader', { name: 'Margin' })).toHaveCount(0);
      else await expect(office.getByRole('columnheader', { name: 'Margin' })).toBeVisible();
      await shot(office, 'design-12-' + name);
      await ctx.close();
    }
    const { ctx, page: phonePg } = await phonePage(browser, info, G4.supervisor);
    await phonePg.goto('/?design=works-jobs');
    await expect(phonePg.getByRole('heading', { name: 'My jobs' })).toBeVisible();
    const mine = phonePg.getByRole('listitem', { name: new RegExp(`Mrs P\\. Dubey ${G4.run}`) });
    await expect(mine).toContainText(`${PAINT} 700 of 1,000 sq ft`);
    for (const b of ['Measure', 'Attendance', 'Report']) await expect(mine.getByRole('link', { name: b, exact: true })).toBeVisible();
    await expect(phonePg.locator('main')).not.toContainText('₹');
    await phoneShot(phonePg, 'design-12-supervisor');
    await ctx.close();
  } finally {
    // The owner goes back to the company default, so later checks find the dashboard they expect.
    await (await session(playwright, info, OWNER)).call('dashboard/design', { designId: null }, 'PUT');
  }
});

test('Group 4: an opening contractor advance applied to a work order (posts the opening; own database only)', async ({ page, playwright }, info) => {
  test.skip(process.env.E2E_P12_OPENING !== 'post-opening', 'Posts the company opening: run with E2E_P12_OPENING=post-opening on a database of its own.');
  test.skip(!G4.woA, 'Needs the work order.');
  const owner = await session(playwright, info, OWNER);
  const acc = await session(playwright, info, G4.accountant);
  const mgr = await session(playwright, info, G4.manager);
  // A second painter paid ₹10,000 before the ERP; the opening carries it, balanced by an old supplier bill.
  const name = `Mohan Painting Labour ${G4.run} (fictional)`;
  const mohan = (await acc.call<Row>('contractors', { name, pan: pan(), profile: { model: 'labour_only', tradeKeys: ['painting'] } })).id;
  const card = await acc.call<Row & { items: Row[] }>('rate-cards', { contractorId: mohan, title: 'Painting rates (fictional)', validFrom: daysBefore(30), items: [{ description: 'Emulsion, labour only', uom: 'sqft', measureType: 'area', ratePaise: 1_500, gstBps: 0, trade: 'painting' }] });
  const vendor = await owner.call<Row>('parties', { type: 'vendor', name: `Old paint shop ${G4.run} (fictional)` });
  let current = await acc.call<{ opening: (Row & { updatedAt: string; asOf: string }) | null }>('opening-balances/current');
  expect(current.opening, 'A database of its own: no opening yet').toBeNull();
  await acc.call('opening-balances', { asOf: istToday(), requestId: randomUUID() });
  current = await acc.call('opening-balances/current');
  await acc.call('opening-balances/' + current.opening!.id + '/sections/party_dues', {
    rows: [
      { partyId: mohan, projectId: G4.jobB.projectId, debitPaise: 1_000_000, ref: { kind: 'advance_paid' } },
      { partyId: vendor.id, creditPaise: 1_000_000, docNo: 'OLD-' + G4.run.slice(-4), docDate: current.opening!.asOf, ref: { kind: 'bill' } },
    ],
    expectedRevision: current.opening!.updatedAt,
  }, 'PUT');
  await acc.call('opening-balances/' + current.opening!.id + '/submit', {});
  await mgr.call('opening-balances/' + current.opening!.id + '/verify', {});
  await owner.call('opening-balances/' + current.opening!.id + '/approve', {});
  const wo = await mgr.call<Row>('bookings/' + G4.jobB.id + '/work-order', {
    contractorId: mohan, contractModel: 'labour_only', title: 'Touch-up painting (fictional)', woDate: istToday(), retentionBps: 0,
    lines: [{ jobLineId: G4.jobB.lines[0]!.id, rateItemId: card.items[0]!.id, qty: '100' }],
  });
  await mgr.call('work-orders/' + wo.id + '/submit', {});
  await owner.call('work-orders/' + wo.id + '/verify', {});
  await owner.call('work-orders/' + wo.id + '/approve', {});
  await signIn(page, G4.accountant);
  await page.goto('/work-orders/' + wo.id);
  await expect(page.getByText(`${name} has ₹10,000.00 of advance from before the ERP. Apply to this order?`)).toBeVisible();
  await page.getByRole('button', { name: 'Apply to this order' }).click();
  await expect(page.getByRole('list', { name: 'Applied to this order' })).toContainText('₹10,000.00 applied');
  await shot(page, 'opening-advance-applied');
});
