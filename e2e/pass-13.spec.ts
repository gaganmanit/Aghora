import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 13, Group 1 ("the site and the phone") browser checks on fictional records in an isolated
 * local ERP: two site spends saved with no signal and sent from the outbox once it is back, a spend
 * paid from the supervisor's own UPI and the office paying it back, a delivery line of cement with its
 * brand, batch and test certificate, a reorder level for one site, a hired machine's meter reading
 * at 390 px, the curing page with a missed day, and a labourer's wage slip in Hindi.
 *
 * With E2E_SHOTS set to a folder, each phone step is saved there at 390 and 1280 px.
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 1280, height: 900 } });
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 13 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string) => Promise<T>;
type PW = { request: { newContext: (o: object) => Promise<APIRequestContext> } };
type Who = { phone: string; password: string };

const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
const phone = () => '95' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const OWNER = { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123' };
const PNG = {
  name: 'fictional-site.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const daysBefore = (n: number) => new Date(Date.parse(istToday() + 'T00:00:00Z') - n * 86_400_000).toISOString().slice(0, 10);

/** An API session as `who`, with JSON calls and file uploads. */
async function session(playwright: PW, info: TestInfo, who: Who) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', { data: { ...who, device: 'Pass 13 Group 1 checks' } });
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

async function signIn(page: Page, who: Who = OWNER) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(who.phone);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function phonePage(browser: Browser, info: TestInfo, who: Who) {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page, who);
  return { ctx, page };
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
async function phoneShot(page: Page, name: string, networkIdle = true) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  if (networkIdle) await page.waitForLoadState('networkidle');
  await page.screenshot({ path: join(dir, `390-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(dir, `1280-${name}.png`), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
}

const fitsPhone = async (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

function expectNoRepeat(texts: string[]) {
  const long = texts.map((t) => t.trim().replace(/\s+/g, ' ')).filter((t) => t.length >= 20);
  expect(long.length).toBe(new Set(long).size);
}

const S = {
  run: run(),
  projectId: '',
  code: '',
  supervisor: { id: '', phone: '', password: 'super-pass-123' },
  accountant: { id: '', phone: '', password: 'accounts-pass-123' },
  cementId: '',
  cementName: '',
};

test('setup: a site with a supervisor and an accountant', async ({ playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  S.code = 'P13-' + S.run.slice(-6);
  const project = await owner.call<Row>('projects', { code: S.code, name: `Fictional Joshi house ${S.run}`, type: 'turnkey', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' });
  S.projectId = project.id;
  for (const who of ['supervisor', 'accountant'] as const) {
    S[who].phone = phone();
    const u = await owner.call<Row>('users', { name: `Fictional ${who} ${S.run}`, phone: S[who].phone, password: S[who].password, role: who });
    S[who].id = u.id;
  }
  await owner.call('users/' + S.supervisor.id + '/projects', { projectIds: [S.projectId] }, 'PUT');
});

test('1.1: two spends saved with no signal wait in the outbox at 390 px, and go once the signal is back', async ({ browser, playwright }, info) => {
  const { ctx, page } = await phonePage(browser, info, S.supervisor);
  await page.goto('/site-cash/new?projectId=' + S.projectId);
  await expect(page.getByRole('heading', { name: 'Pay from site cash' })).toBeVisible();
  await expect(page.getByLabel(/^What for/).locator('option')).not.toHaveCount(1);
  await page.waitForLoadState('networkidle');
  await ctx.setOffline(true);
  for (const [amount, note] of [['320', 'Binding wire (fictional)'], ['180', 'Tea for the gang (fictional)']] as const) {
    await page.getByLabel(/^What for/).selectOption({ index: 1 });
    await page.getByLabel(/^Amount/).fill(amount);
    await page.getByLabel(/^Note/).fill(note);
    await page.getByLabel(/Take a photo/).setInputFiles(PNG);
    await page.getByRole('button', { name: 'Send for approval' }).click();
    await expect(page.getByText('Saved on this phone. It will send when there is signal.')).toBeVisible();
    await expect(page.getByLabel(/^Amount/)).toHaveValue('');
  }
  const bar = page.getByRole('region', { name: 'Waiting to send' });
  await bar.getByRole('button', { name: '2 entries waiting to send' }).click();
  await expect(bar.getByText(/^Spend ₹320/)).toBeVisible();
  await expect(bar.getByText(/^Spend ₹180/)).toBeVisible();
  await fitsPhone(page);
  expectNoRepeat(await page.locator('[role=alert], [role=status]').allTextContents());
  await phoneShot(page, 'outbox-two-entries', false);

  // The signal is back: the phone sends both by itself, and the bar goes.
  await ctx.setOffline(false);
  await expect(bar).toHaveCount(0, { timeout: 30_000 });
  const owner = await session(playwright, info, OWNER);
  const list = await owner.call<Array<Row & { amountPaise: number; status: string; projectId: string }>>('site-cash?projectId=' + S.projectId);
  const mine = list.filter((e) => e.projectId === S.projectId);
  expect(mine.map((e) => e.amountPaise).sort()).toEqual([18_000, 32_000]);
  expect(mine.every((e) => e.status === 'submitted')).toBe(true);
  await ctx.close();
});

test('1.2: a spend paid from the supervisor\'s own UPI is owed to him; the office drafts the repayment', async ({ browser, page, playwright }, info) => {
  const { ctx, page: site } = await phonePage(browser, info, S.supervisor);
  await site.goto('/site-cash/new?projectId=' + S.projectId);
  await site.getByRole('radiogroup', { name: 'Paid from' }).getByText('My own UPI').click();
  await site.getByLabel(/^UPI reference/).fill('612345678901');
  await site.getByLabel(/^What for/).selectOption({ index: 1 });
  await site.getByLabel(/^Amount/).fill('450');
  await site.getByLabel(/Take a photo/).setInputFiles(PNG);
  await expect(site.getByText('Screenshot of the UPI payment')).toBeVisible();
  await fitsPhone(site);
  await phoneShot(site, 'own-upi-spend');
  await site.getByRole('button', { name: 'Send for approval' }).click();
  await expect(site).toHaveURL(/\/site-cash\/[0-9a-f-]{36}$/);
  const id = new URL(site.url()).pathname.split('/').at(-1)!;

  // Checked by the owner, approved by the accountant.
  await (await session(playwright, info, OWNER)).call('site-cash/' + id + '/verify', {});
  await (await session(playwright, info, S.accountant)).call('site-cash/' + id + '/approve', {});
  await site.goto('/site-cash/own-spends');
  await expect(site.getByRole('heading', { name: 'Paid from my own UPI' })).toBeVisible();
  await expect(site.getByText('Owed to you')).toBeVisible();
  await expect(site.getByText('₹450').first()).toBeVisible();
  await expect(site.getByText(/UTR 612345678901/)).toBeVisible();
  await fitsPhone(site);
  expectNoRepeat(await site.locator('[role=alert], [role=status]').allTextContents());
  await phoneShot(site, 'owed-to-you');
  await ctx.close();

  await signIn(page, S.accountant);
  await page.goto('/site-cash/own-spends');
  await page.getByLabel('Person').selectOption(S.supervisor.id);
  await expect(page.getByRole('checkbox', { name: /^Repay ₹450/ })).toBeChecked();
  await page.getByRole('button', { name: 'Draft repayment of ₹450' }).click();
  await expect(page.getByText('Repayment drafted', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the voucher to attach the payment slip and send it for approval' })).toBeVisible();
  await shot(page, 'own-upi-repayment');
});

test('1.6 and 1.3: cement received with its brand, batch and certificate; a reorder level for this site', async ({ browser, page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  const today = istToday();
  S.cementName = `Fictional PPC cement ${S.run}`;
  const cement = await owner.call<Row>('items', { code: 'CEM-' + S.run.slice(-6), name: S.cementName, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 2800, needsCertificate: true });
  S.cementId = cement.id;
  const vendor = await owner.call<Row>('parties', { type: 'vendor', name: `Fictional cement dealer ${S.run}`, stateCode: '23' });
  const visit = await owner.call<Row>('vendors/' + vendor.id + '/verifications', { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional visit' });
  await owner.photo('vendor_verification', visit.id);
  await owner.call('vendor-verifications/' + visit.id + '/record', {});
  await owner.call('vendor-items', { vendorId: vendor.id, itemId: cement.id, ratePaise: 38_000, gstBps: 2800, preferredRank: 1, validFrom: today });
  const po = await owner.call<Row>('purchase-orders', { vendorId: vendor.id, projectId: S.projectId, poDate: today, lines: [{ itemId: cement.id, qty: '50', ratePaise: 38_000, gstBps: 2800 }] });
  for (const action of ['submit', 'verify', 'approve']) await owner.call('purchase-orders/' + po.id + '/' + action, {});

  const { ctx, page: site } = await phonePage(browser, info, S.supervisor);
  await site.goto('/deliveries/new?poId=' + po.id);
  await site.getByLabel(S.cementName + ' received now', { exact: true }).fill('50');
  await site.getByLabel('Challan no.', { exact: true }).fill('CH-' + S.run.slice(-6));
  await site.getByLabel(/Take a photo/).setInputFiles(PNG);
  // Recording without the certificate or a reason is refused on the line.
  await site.getByRole('button', { name: 'Record delivery', exact: true }).click();
  const quality = site.getByRole('group', { name: 'Brand and test certificate' });
  await expect(quality.getByRole('alert')).toBeVisible();
  await quality.getByLabel('Brand').fill('Fictional Cement Co');
  await quality.getByLabel('Grade').fill('PPC');
  await quality.getByLabel('Batch or week').fill('WK-49');
  await site.getByLabel('Certificate photo: ' + S.cementName).setInputFiles({ ...PNG, name: 'test-certificate.png' });
  await expect(quality.getByRole('alert')).toHaveCount(0);
  await fitsPhone(site);
  await phoneShot(site, 'delivery-line-certificate');
  await site.getByRole('button', { name: 'Record delivery', exact: true }).click();
  await expect(site).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/);
  await expect(site.getByText('Fictional Cement Co · PPC · batch WK-49 · certificate on file').first()).toBeVisible();
  await phoneShot(site, 'delivery-with-certificate');
  await ctx.close();

  // 1.3: this site reorders cement at 80 bags; the item's own level stays for the others.
  await owner.call('projects/' + S.projectId + '/stock-levels/' + cement.id, { reorderLevel: '80' }, 'PUT');
  await signIn(page);
  await page.goto('/stock');
  const siteSelect = page.getByRole('combobox', { name: 'Site' });
  if (await siteSelect.count()) await siteSelect.first().selectOption(S.projectId);
  const row = page.getByRole('row').filter({ hasText: S.cementName });
  await expect(row).toContainText('80');
  await shot(page, 'site-reorder-level');
});

test('1.4: a JCB hired by the hour; the supervisor records the meter at 390 px', async ({ browser, page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  const vendor = await owner.call<Row>('parties', { type: 'vendor', name: `Fictional JCB hire ${S.run}`, stateCode: '23' });
  const description = `JCB 3DX ${S.run} (fictional)`;
  await owner.call('equipment-hires', { projectId: S.projectId, partyId: vendor.id, description, ratePaise: 110_000, ratePer: 'hour', onHire: daysBefore(2) });
  const { ctx, page: site } = await phonePage(browser, info, S.supervisor);
  await site.goto('/assets/hired');
  await site.getByRole('button', { name: 'Meter: ' + description }).first().click();
  const dialog = site.getByRole('dialog', { name: 'Meter and trips' });
  await dialog.getByLabel('Meter at start').fill('1520.0');
  await dialog.getByLabel('Meter at end').fill('1526.5');
  await expect(dialog.getByText('6.5 hours worked')).toBeVisible();
  await dialog.getByLabel(/Take a photo/).setInputFiles(PNG);
  await dialog.getByLabel(/Take another photo/).setInputFiles({ ...PNG, name: 'meter-end.png' });
  await fitsPhone(site);
  await phoneShot(site, 'meter-reading');
  await dialog.getByRole('button', { name: 'Save reading' }).click();
  await expect(dialog.getByText('2 of 2 photos')).toBeVisible();
  await expect(dialog.getByText('Readings · 6.5 hours')).toBeVisible();
  await ctx.close();

  await signIn(page);
  await page.goto('/assets/hired');
  const row = page.getByRole('row').filter({ hasText: description });
  await expect(row).toContainText('6.5 h');
  await shot(page, 'hire-hours-used');
});

test('1.5: the curing page shows a missed day; the supervisor ticks today at 390 px', async ({ browser, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  await owner.call('settings/quality.curing_days', { value: { opc: 7, ppc: 10, psc: 10, other: 7 } }, 'PUT');
  await owner.call('settings/quality.props_out_days', { value: { slab: 14, beam: 14, column: 2, other: 7 } }, 'PUT');
  await owner.call('cube-samples', { projectId: S.projectId, castOn: daysBefore(4), element: 'First floor roof slab', grade: 'M20', volumeCum: '12', samples: 2, cementKind: 'ppc' });
  const { ctx, page: site } = await phonePage(browser, info, S.supervisor);
  await site.goto('/quality/curing');
  const site_ = site.getByRole('combobox', { name: 'Site' });
  if (await site_.count()) await site_.first().selectOption(S.projectId);
  const days = site.getByRole('list', { name: 'Curing days: First floor roof slab' });
  await expect(days).toBeVisible();
  await expect(site.getByText(/days? missed/).first()).toBeVisible();
  await days.getByRole('button', { name: /: not yet recorded$/ }).first().click();
  await expect(days.getByRole('button', { name: /: cured$/ })).toHaveCount(1);
  await fitsPhone(site);
  expectNoRepeat(await site.locator('[role=alert], [role=status]').allTextContents());
  await phoneShot(site, 'curing-missed-day');
  await ctx.close();
});

test('1.7: a labourer set to Hindi gets the slip in Hindi; the switch sends one in English', async ({ page, playwright }, info) => {
  const owner = await session(playwright, info, OWNER);
  const name = `Fictional Ramprasad ${S.run}`;
  const labourer = await owner.call<Row>('parties', { type: 'labour', name, trade: 'Mason', dailyRatePaise: 80_000, phone: phone(), language: 'hi' });
  for (const day of [daysBefore(1), istToday()]) {
    await owner.call('projects/' + S.projectId + '/attendance/' + day, { entries: [{ partyId: labourer.id, status: 'P', otHours: '0.0' }] }, 'PUT');
  }
  const sheet = await owner.call<Row>('wage-sheets', { projectId: S.projectId, from: daysBefore(1), to: istToday() });
  await signIn(page);
  await page.goto('/labour/wage-sheets/' + sheet.id + '/print');
  await expect(page.getByRole('table', { name: 'Wage register' })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { opened: string[] }).opened = [];
    window.open = (u?: string | URL) => {
      (window as unknown as { opened: string[] }).opened.push(String(u));
      return null;
    };
  });
  const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened.map((u) => decodeURIComponent(u)));
  await page.getByRole('button', { name: `Send slip to ${name} on WhatsApp` }).click();
  await expect.poll(async () => (await opened()).length).toBe(1);
  expect((await opened())[0]).toContain('मज़दूरी');
  expect((await opened())[0]).toContain('₹1,600');
  const switcher = page.getByRole('radiogroup', { name: 'Language of this message' });
  await switcher.getByRole('radio', { name: 'English' }).click();
  await page.getByRole('button', { name: `Send slip to ${name} on WhatsApp` }).click();
  await expect.poll(async () => (await opened()).length).toBe(2);
  expect((await opened())[1]).toContain('Wages ');
  expect((await opened())[1]).toContain('₹1,600');
  // One message only: the switch is back on the labourer's own language.
  await expect(switcher.getByRole('radio', { name: 'Their language' })).toHaveAttribute('aria-checked', 'true');
  await switcher.getByRole('radio', { name: 'हिंदी' }).click();
  await shot(page, 'hindi-wage-slip-switch');
});
