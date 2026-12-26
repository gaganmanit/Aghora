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

/**
 * The draft opening, dated so the shared database takes it: the books must start on or before the
 * first entry already posted (422 OPENING_AFTER_ENTRIES names that day). Today when nothing is
 * posted; otherwise the day the refusal names. Nothing here posts.
 */
async function startOpening(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', {
    data: { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Pass 11 browser checks' },
  });
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken } });
  await anon.dispose();
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const first = await api.post('/api/opening-balances', { data: { asOf: today, requestId: randomUUID() } });
  if (first.status() !== 201) {
    const refused = await first.json();
    expect(refused.code, JSON.stringify(refused)).toBe('OPENING_AFTER_ENTRIES');
    const [, day, mon, year] = /from (\d{1,2}) ([A-Z][a-z]{2}) (\d{4})/.exec(refused.message)!;
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(mon!) + 1;
    const asOf = `${year}-${String(month).padStart(2, '0')}-${day!.padStart(2, '0')}`;
    const second = await api.post('/api/opening-balances', { data: { asOf, requestId: randomUUID() } });
    expect(second.status(), await second.text()).toBe(201);
  }
  await api.dispose();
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
  // Pass 12: the works final account card further down lists quantities in sq ft, so the check
  // is on the quotation's own entry, once it has loaded.
  const quotation = page.getByRole('term').filter({ hasText: /^Quotation$/ }).locator('..');
  await expect(quotation).toContainText('Trade works');
  await expect(quotation).not.toContainText('sq ft');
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

// --- Pass 11, Group 3 ---------------------------------------------------------------------------
// Fictional records on the isolated local ERP: opening stock and the tools the firm owns, a rate card
// copied and made from a work order, work settled before the ERP, a gang added in one go, the headcount
// question, the site float and cash short (the supervisor on a phone), an RA bill's two dates, and the
// "not saved" message with no connection. With E2E_SHOTS set, each step is saved at 1280 and 390 px.

const G3 = { site: '', siteLabel: '', supervisorPhone: '', supervisorPassword: 'super-pass-123' };
const PNG = {
  name: 'fictional-site.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const isoToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** The owner's token, for multipart uploads the JSON helper does not send. */
async function ownerToken(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const anon = await playwright.request.newContext({ baseURL: info.project.use.baseURL });
  const login = await anon.post('/api/auth/login', { data: { phone: '9800000001', password: 'owner-pass-123', device: 'Pass 11 Group 3 uploads' } });
  const token = (await login.json()).accessToken as string;
  await anon.dispose();
  return token;
}

/** A site for Group 3 (made once), with a supervisor on it. */
async function g3Site(call: Call) {
  if (G3.site) return G3.site;
  const r = run();
  const p = await call<Row & { code: string; name: string }>('projects', { code: 'G3-' + r.slice(-5), name: 'Fictional Kolar Villa', type: 'turnkey', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' });
  G3.site = p.id;
  G3.siteLabel = `${p.code} · ${p.name}`;
  G3.supervisorPhone = phone();
  const sup = await call<Row>('users', { name: 'Fictional Site Supervisor', phone: G3.supervisorPhone, password: G3.supervisorPassword, role: 'supervisor' });
  await call('users/' + sup.id + '/projects', { projectIds: [p.id] }, 'PUT');
  return p.id;
}

test('Group 3: opening stock on a site, from the grid and from a list, and the tools the firm owns', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  const r = run().slice(-5);
  const cement = await call<Row>('items', { code: 'G3CEM' + r, name: 'Fictional cement OPC 53 ' + r, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 2800 });
  await call('items', { code: 'G3TMT' + r, name: 'Fictional TMT bar 12 mm ' + r, category: 'material', uom: 'kg', hsnSac: '7214', gstBps: 1800 });
  const current = await call<{ opening: Row | null }>('opening-balances/current');
  if (!current.opening) await startOpening(playwright, info);
  await signIn(page);
  await page.goto('/opening-balances');
  await page.getByRole('tab', { name: /Opening stock/ }).click();
  const section = page.getByRole('region', { name: 'Opening stock' });
  await section.getByRole('button', { name: 'Add item' }).click();
  const n = await section.getByText(/^Row \d+$/).count();
  await section.getByLabel(`Site, row ${n}`).selectOption({ value: site });
  await section.getByLabel(`Item, row ${n}`).selectOption({ value: cement.id });
  await section.getByLabel(`Quantity, row ${n}`).fill('120');
  await section.getByLabel(`Rate for one unit, row ${n}`).fill('350');
  await section.getByRole('button', { name: 'Save opening stock' }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  await shot(page, 'opening-stock');
  await page.getByRole('button', { name: 'Add stock from a list' }).click();
  const dialog = page.getByRole('dialog', { name: 'Opening stock from a list' });
  await dialog.getByLabel('Site').selectOption({ value: site });
  await dialog.getByLabel('Paste the list').fill(`item_code,qty,rate\nG3TMT${r},850,62\nNO-SUCH-ITEM,10,5`);
  await dialog.getByRole('button', { name: 'Check the list' }).click();
  await expect(dialog.getByRole('table', { name: 'Rows of the list' })).toBeVisible();
  await shot(page, 'opening-stock-csv-preview');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('tab', { name: /Tools and machines/ }).click();
  const tools = page.getByRole('region', { name: 'Tools and machines' });
  await tools.getByRole('button', { name: 'Add tool or machine' }).click();
  await expect(tools.getByText(/^Row 1$/)).toBeVisible();
  await tools.getByLabel('Name, row 1').fill('Fictional concrete mixer, half bag');
  await tools.getByLabel('Cost, row 1').fill('85000');
  await shot(page, 'opening-assets');
});

test('Group 3: a gang added in one go, each with a daily rate', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  await g3Site(call);
  const r = run().slice(-4);
  await signIn(page);
  await page.goto('/labour/gang');
  const list = page.getByRole('list', { name: 'Labourers in the gang' });
  const gang = [
    ['Ramesh Kushwaha ' + r, 'skilled', '700'],
    ['Suresh Ahirwar ' + r, 'semi_skilled', '550'],
    ['Mahesh Yadav ' + r, 'unskilled', '450'],
    ['Dinesh Lodhi ' + r, 'unskilled', '450'],
    ['Naresh Patel ' + r, 'unskilled', '450'],
  ] as const;
  for (const [i, [name, skill, rate]] of gang.entries()) {
    await list.getByLabel(`Name, row ${i + 1}`).fill(name);
    await list.getByLabel(`Skill, row ${i + 1}`).selectOption(skill);
    await list.getByLabel(`Daily rate (₹), row ${i + 1}`).fill(rate);
  }
  await shot(page, 'gang-grid');
  await page.getByRole('button', { name: 'Save 5 labourers' }).click();
  await expect(page.getByRole('status', { name: 'Gang saved' })).toContainText('5 labourers added.');
  await shot(page, 'gang-saved');
  // The labourers have rates, so none waits under Rates to set.
  const parties = await call<Array<{ name: string; dailyRatePaise: number | null }>>('parties?type=labour');
  expect(parties.filter((p) => p.name.endsWith(' ' + r)).map((p) => p.dailyRatePaise).sort()).toEqual([45_000, 45_000, 45_000, 55_000, 70_000]);
});

test('Group 3: ten workers on a site ask about registration; the owner records the answer', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  const r = run().slice(-4);
  const rows = Array.from({ length: 10 }, (_, i) => ({ name: `Fictional worker ${i + 1} ${r}`, skill: 'unskilled', dailyRatePaise: 45_000 }));
  await call('labourers/gang', { requestId: randomUUID(), rows });
  const labour = await call<Array<Row & { name: string }>>('parties?type=labour');
  const ten = labour.filter((p) => p.name.endsWith(' ' + r));
  expect(ten).toHaveLength(10);
  await call(`projects/${site}/attendance/${isoToday()}`, { entries: ten.map((p) => ({ partyId: p.id, status: 'P' })) }, 'PUT');
  await call('escalations/evaluate', {});
  await signIn(page);
  await page.goto('/escalations');
  await expect(page.getByText(/10 workers on .*Ask your labour consultant about registration\./).first()).toBeVisible();
  await shot(page, 'headcount-ticket');
  await page.goto('/labour/headcount/' + site);
  await expect(page.getByText(/10 workers on .*, the first day this site reached 10\./)).toBeVisible();
  await page.getByLabel(/What the consultant said/).fill('Fictional consultant: register the site within 60 days; papers sent on 26 Dec.');
  await shot(page, 'headcount-answer');
  await page.getByRole('button', { name: 'Record the answer' }).click();
  await expect(page.getByText(/^Answered on /)).toBeVisible();
  await shot(page, 'headcount-answered');
});

test('Group 3: the site float from the office, and cash short on the supervisor\'s phone', async ({ page, browser, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  // The supervisor, on a phone at 390 px, pays ₹500 from a site that has no cash yet.
  const phoneCtx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const sup = await phoneCtx.newPage();
  await sup.goto('/login');
  await sup.getByLabel('Phone number').fill(G3.supervisorPhone);
  await sup.getByLabel('Password', { exact: true }).fill(G3.supervisorPassword);
  await sup.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(sup).not.toHaveURL(/\/login/);
  await sup.goto('/site-cash');
  await expect(sup.getByText('No cash given to this site yet.')).toBeVisible();
  await sup.goto('/site-cash/new?projectId=' + site);
  await sup.getByLabel('Amount').fill('500');
  await expect(sup.getByRole('status').filter({ hasText: 'Cash short ₹500. The office gives a float.' })).toBeVisible();
  const dir = process.env.E2E_SHOTS;
  if (dir) await sup.screenshot({ path: join(dir, '390-supervisor-cash-short.png'), fullPage: true });
  // The office: the site has no cash yet; Give site float opens filled in.
  await signIn(page);
  await page.goto('/site-cash');
  await page.getByLabel('Site').selectOption({ value: site });
  await expect(page.getByText('No cash given to this site yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Give site float' }).click();
  const dialog = page.getByRole('dialog', { name: 'Give site float' });
  await expect(dialog.getByLabel(/^Amount/)).toHaveValue('10000.00');
  await shot(page, 'site-float-dialog');
  await dialog.getByRole('button', { name: 'Draft the float voucher' }).click();
  await expect(dialog.getByText('Voucher drafted')).toBeVisible();
  await phoneCtx.close();
});

test('Group 3: "not saved" on the daily report when the phone has no connection', async ({ browser }, info) => {
  const phoneCtx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const sup = await phoneCtx.newPage();
  await sup.goto('/login');
  await sup.getByLabel('Phone number').fill(G3.supervisorPhone);
  await sup.getByLabel('Password', { exact: true }).fill(G3.supervisorPassword);
  await sup.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(sup).not.toHaveURL(/\/login/);
  await sup.goto('/dpr/new?projectId=' + G3.site);
  await sup.getByRole('button', { name: 'Add work done' }).click();
  await sup.getByLabel('What was done').fill('Fictional plastering, first floor bedroom');
  await phoneCtx.setOffline(true);
  await sup.getByRole('button', { name: 'Save draft' }).click();
  await expect(sup.getByText('Not saved: the phone has no connection. Your entry is still on this screen. Press Save again when there is signal.')).toHaveCount(1);
  await expect(sup.getByLabel('What was done')).toHaveValue('Fictional plastering, first floor bedroom');
  const dir = process.env.E2E_SHOTS;
  if (dir) await sup.screenshot({ path: join(dir, '390-not-saved-no-connection.png'), fullPage: true });
  await phoneCtx.setOffline(false);
  await phoneCtx.close();
});

/** A multipart upload as the owner (files and Documents take the file after the other fields). */
async function g3Upload(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo, path: string, multipart: Record<string, string | typeof PNG>) {
  const token = await ownerToken(playwright, info);
  const api = await playwright.request.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const res = await api.post(path, { multipart, maxRedirects: 0 });
  expect(res.status(), path + ': ' + (await res.text())).toBe(201);
  const body = (await res.json()) as Row;
  await api.dispose();
  return body;
}

/** An issued work order on the Group 3 site: a fictional contractor, a one-line rate card and 100 sqm of brickwork. */
async function g3Order(call: Call, site: string, woDate: string, label: string) {
  const r = run().slice(-5);
  const contractor = await call<Row>('contractors', { name: `Fictional ${label} contractor ${r}`, stateCode: '23', profile: { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null } });
  const card = await call<Row & { items: Row[] }>('rate-cards', {
    contractorId: contractor.id, title: `Fictional ${label} rates ${r}`, validFrom: woDate,
    items: [{ description: 'Brickwork 9 inch in CM 1:6', uom: 'sqm', measureType: 'area', ratePaise: 45_000, gstBps: 1800 }],
  });
  const draft = await call<Row>('work-orders', {
    contractorId: contractor.id, projectId: site, rateCardId: card.id, contractModel: 'sqft_rate',
    title: `Fictional ${label} ${r}`, woDate, retentionBps: 0, items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
  });
  for (const step of ['submit', 'verify', 'approve']) await call(`work-orders/${draft.id}/${step}`, {});
  const order = await call<Row & { items: Row[] }>('work-orders/' + draft.id);
  return { contractor, card, order };
}

test('Group 3: a rate card copied from another contractor, and one made from the work order form', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  const { card } = await g3Order(call, site, isoToday(), 'masonry');
  const r = run().slice(-5);
  const second = await call<Row>('contractors', { name: 'Fictional second masonry contractor ' + r, stateCode: '23', profile: { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null } });
  const third = await call<Row>('contractors', { name: 'Fictional plaster contractor ' + r, stateCode: '23', profile: { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null } });
  await signIn(page);
  await page.goto('/contractors/' + second.id);
  await page.getByRole('button', { name: 'New rate card' }).click();
  const drawer = page.getByRole('dialog', { name: 'New rate card' });
  await drawer.getByRole('tab', { name: 'Copy from another contractor' }).click();
  await drawer.getByLabel('Card to copy').selectOption({ value: card.id });
  await shot(page, 'rate-card-copy');
  await drawer.getByRole('button', { name: 'Copy the card' }).click();
  await expect(page.getByText('Rate card copied: 1 line').first()).toBeVisible();
  const cards = await call<Array<Row & { contractorId: string; items: Array<{ ratePaise: number }> }>>('rate-cards');
  expect(cards.filter((c) => c.contractorId === second.id).map((c) => c.items.map((i) => i.ratePaise))).toEqual([[45_000]]);
  // A contractor with no card: the work order form says so and opens the same drawer.
  await page.goto('/work-orders/new?contractorId=' + third.id);
  await expect(page.getByText('This contractor has no rate card yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Make one now' }).click();
  await expect(page.getByRole('dialog', { name: 'New rate card' })).toBeVisible();
  await shot(page, 'rate-card-from-work-order');
});

test('Group 3: work settled with the contractor before the ERP, against the signed statement', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  const { order } = await g3Order(call, site, isoToday(), 'before-ERP');
  const statement = await g3Upload(playwright, info, '/api/dms/documents', {
    meta: JSON.stringify({ title: 'Fictional signed statement, brickwork to date', category: 'project', projectId: site, allowedRoles: [] }),
    file: PNG,
  });
  await signIn(page);
  await page.goto('/work-orders/' + order.id);
  await page.getByRole('region', { name: 'Work settled before the ERP' }).getByRole('button', { name: 'Enter work before the ERP' }).click();
  const dialog = page.getByRole('dialog', { name: 'Work settled before the ERP' });
  await dialog.getByLabel('Brickwork 9 inch in CM 1:6: quantity done').fill('40');
  await dialog.getByLabel('Brickwork 9 inch in CM 1:6: paid for it').fill('18000');
  await dialog.getByLabel('Brickwork 9 inch in CM 1:6: TDS deducted then').fill('180');
  await dialog.getByLabel('Signed statement in Documents').selectOption({ value: statement.id });
  await shot(page, 'before-erp-dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Work settled before the ERP' })).toContainText('40');
  await shot(page, 'before-erp-saved');
});

test('Group 3: an RA bill dated in a locked month posts on the first open day', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const site = await g3Site(call);
  const billDate = '2026-11-20';
  const { order } = await g3Order(call, site, '2026-11-02', 'RA two dates');
  const sheet = await call<Row>('measurements', {
    workOrderId: order.id, mbDate: '2026-11-18',
    lines: [{ woItemId: order.items[0]!.id, location: 'Ground floor', description: 'Fictional brickwork, rear wall', length: '10', height: '3' }],
  });
  await g3Upload(playwright, info, '/api/files', { docType: 'measurement', docId: sheet.id, file: PNG });
  await call(`measurements/${sheet.id}/submit`, {});
  await call(`measurements/${sheet.id}/approve`, {});
  const locks = await call<Array<{ month: string; lockedAt: string | null }>>('periods');
  if (!locks.some((p) => p.month === '2026-11' && p.lockedAt)) await call('periods/2026-11/lock', {});
  await signIn(page);
  await page.goto('/ra-bills/new?workOrderId=' + order.id);
  await page.getByLabel('Bill date').fill(billDate);
  await expect(page.getByLabel('Posting date')).toHaveValue('2026-12-01');
  await expect(page.getByText(/November 2026 is locked\. CA to confirm which month the input tax and TDS fall in\./)).toBeVisible();
  await shot(page, 'ra-bill-two-dates');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText(/Bill date .* · posted /).first()).toBeVisible();
  await shot(page, 'ra-bill-two-dates-saved');
});

// ---------------------------------------------------------------------------------------------
// Pass 11, Group 4: users and sign-in, search, help, the audit log, backup status and design 11,
// on fictional records. With E2E_SHOTS set, each step is saved at 1280 and 390 px. With
// E2E_BACKUP_STATUS_FILE naming the API's own status file (BACKUP_STATUS_FILE), the backup card is
// shown in each state.

const G4 = { site: '', siteName: '', supervisorPhone: '', supervisorName: '', supervisorPassword: 'super-pass-123' };

/** A site for Group 4 (made once). */
async function g4Site(call: Call) {
  if (G4.site) return G4.site;
  const r = run();
  const p = await call<Row & { code: string; name: string }>('projects', { code: 'G4-' + r.slice(-5), name: 'Fictional Bawadia Kalan House ' + r.slice(-3), type: 'turnkey', siteAddress: 'Bawadia Kalan, Bhopal', stateCode: '23' });
  G4.site = p.id;
  G4.siteName = p.name;
  return p.id;
}

async function phoneSignIn(page: Page, typed: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(typed);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('Group 4: a new supervisor with his site, signing in on a phone with +91 and without it', async ({ page, browser, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  await g4Site(call);
  const r = run().slice(-4);
  G4.supervisorPhone = phone();
  G4.supervisorName = 'Fictional Supervisor ' + r;
  await signIn(page);
  await page.goto('/users');
  await page.getByRole('button', { name: 'Add user' }).click();
  const drawer = page.getByRole('dialog', { name: 'New user' });
  await drawer.getByLabel('Name').fill(G4.supervisorName);
  await drawer.getByLabel('Role').selectOption('supervisor');
  await drawer.getByLabel('Phone (login)').fill('+91 ' + G4.supervisorPhone.slice(0, 5) + ' ' + G4.supervisorPhone.slice(5));
  await drawer.getByLabel('Password').fill(G4.supervisorPassword);
  await drawer.getByRole('checkbox', { name: new RegExp(G4.siteName) }).check();
  await shot(page, 'new-user-with-site');
  await drawer.getByRole('button', { name: 'Create user' }).click();
  await expect(drawer).toBeHidden();
  const row = page.getByRole('row').filter({ hasText: G4.supervisorName });
  await expect(row.getByText('Never signed in')).toBeVisible();
  await shot(page, 'users-never-signed-in');
  // Saved as ten digits, whatever was typed.
  const users = await call<Array<Row & { phone: string | null; name: string; projectIds: string[] }>>('users');
  const saved = users.find((u) => u.name === G4.supervisorName)!;
  expect(saved.phone).toBe(G4.supervisorPhone);
  expect(saved.projectIds).toEqual([G4.site]);

  // On a phone at 390 px: with +91, then with the ten digits alone.
  const phoneCtx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const sup = await phoneCtx.newPage();
  await sup.goto('/login');
  await sup.getByLabel('Phone number').fill('+91 ' + G4.supervisorPhone);
  await sup.getByLabel('Password', { exact: true }).fill(G4.supervisorPassword);
  const dir = process.env.E2E_SHOTS;
  if (dir) await sup.screenshot({ path: join(dir, '390-sign-in-with-91.png'), fullPage: true });
  await sup.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(sup).not.toHaveURL(/\/login/);
  await sup.getByRole('button', { name: 'Account menu' }).click();
  await sup.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(sup).toHaveURL(/\/login/);
  await phoneSignIn(sup, G4.supervisorPhone, G4.supervisorPassword);
  // Design 11 for the supervisor: his first day, no money and no other people.
  await sup.goto('/?design=getting-started');
  await expect(sup.getByRole('heading', { name: 'Your first day', exact: true })).toBeVisible();
  await expect(sup.getByRole('listitem', { name: 'Your site' })).toContainText('Done');
  await expect(sup.getByText('Allow location at the site')).toBeVisible();
  expect(await sup.locator('main').innerText()).not.toMatch(/₹|budget|backup/i);
  expect(await sup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (dir) await sup.screenshot({ path: join(dir, '390-design-11-supervisor.png'), fullPage: true });
  await phoneCtx.close();
  // The office now sees when he last signed in.
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: G4.supervisorName }).getByText(/^Last signed in /)).toBeVisible();
});

test('Group 4: edit a user and reset a password', async ({ page }) => {
  await signIn(page);
  await page.goto('/users');
  await page.getByRole('button', { name: `Actions for ${G4.supervisorName}` }).click();
  await page.getByRole('menuitem', { name: 'Reset password' }).click();
  const reset = page.getByRole('dialog', { name: `Reset password for ${G4.supervisorName}` });
  await reset.getByLabel('New password').fill('super-pass-456');
  await reset.getByLabel('Type it again').fill('super-pass-457');
  await reset.getByRole('button', { name: 'Reset password' }).click();
  await expect(reset.getByText('The two passwords are not the same.')).toHaveCount(1);
  await shot(page, 'reset-password');
  await reset.getByLabel('Type it again').fill('super-pass-456');
  await reset.getByRole('button', { name: 'Reset password' }).click();
  await expect(reset).toBeHidden();
  G4.supervisorPassword = 'super-pass-456';
  await page.getByRole('button', { name: `Actions for ${G4.supervisorName}` }).click();
  await page.getByRole('menuitem', { name: 'Edit user' }).click();
  await expect(page.getByRole('dialog', { name: `Edit ${G4.supervisorName}` })).toBeVisible();
  await shot(page, 'edit-user');
});

test('Group 4: one search box, and the folded menu', async ({ page, browser }, info) => {
  await signIn(page);
  await page.goto('/vouchers');
  // Overview and the current page's group are open; the rest fold.
  const menu = page.getByRole('navigation', { name: 'Main' }).first();
  await expect(menu.getByRole('button', { name: 'Purchase' })).toHaveAttribute('aria-expanded', 'false');
  await expect(menu.getByRole('link', { name: 'Vouchers' })).toBeVisible();
  await shot(page, 'folded-menu');
  const box = page.getByRole('combobox', { name: 'Search' });
  await box.fill('bank');
  const results = page.getByRole('listbox', { name: 'Search results' });
  await expect(results.getByRole('group', { name: 'Screens' }).getByRole('option', { name: /Bank reconciliation/ })).toBeVisible();
  await shot(page, 'search-screens');
  await box.fill('Bawadia Kalan');
  await expect(results.getByRole('group', { name: 'Projects' })).toBeVisible();
  await results.getByRole('group', { name: 'Projects' }).getByRole('option').first().click();
  await expect(page).toHaveURL(/\/projects\/.+\/setup/);
  // The phone: a search button in the header.
  const phoneCtx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await phoneCtx.newPage();
  await phoneSignIn(p, '9800000001', 'owner-pass-123');
  await p.getByRole('button', { name: 'Search' }).click();
  const sheet = p.getByRole('dialog', { name: 'Search' });
  await sheet.getByRole('combobox', { name: 'Search' }).fill('bank');
  await expect(sheet.getByRole('option', { name: /Bank reconciliation/ })).toBeVisible();
  const dir = process.env.E2E_SHOTS;
  await p.waitForTimeout(400); // the sheet fades in
  if (dir) await p.screenshot({ path: join(dir, '390-search.png') });
  await phoneCtx.close();
});

test('Group 4: a line of help on each screen, and the word list', async ({ page }) => {
  await signIn(page);
  await page.goto('/indents');
  await page.getByRole('button', { name: 'What is this?' }).click();
  await expect(page.getByText('A request from site for material, with the date it is needed. The office turns it into a purchase order.')).toBeVisible();
  await expect(page.getByRole('link', { name: /Next step: Deliveries/ })).toHaveAttribute('href', '/deliveries');
  await shot(page, 'help-line');
  await page.getByRole('link', { name: 'Word list' }).click();
  await expect(page.getByRole('heading', { name: 'Word list' })).toBeVisible();
  await expect(page.getByText('Civil labour contract')).toBeVisible();
  await shot(page, 'word-list');
});

test('Group 4: the audit log shows who changed a vendor, with no secrets', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const r = run().slice(-5);
  const vendor = await call<Row>('parties', { type: 'vendor', name: 'Fictional Audit Traders ' + r, stateCode: '23' });
  await call('parties/' + vendor.id, { name: 'Fictional Audit Traders and Sons ' + r }, 'PATCH');
  await signIn(page);
  await page.goto(`/audit?entity=parties&entityId=${vendor.id}`);
  await expect(page.getByText('The audit trail the books must keep: CA to confirm.')).toBeVisible();
  await expect(page.getByText(`name: Fictional Audit Traders ${r} → Fictional Audit Traders and Sons ${r}`)).toBeVisible();
  await shot(page, 'audit-log');
  await page.goto('/audit?entity=users');
  await expect(page.getByRole('list', { name: 'Changes' })).toBeVisible();
  expect(await page.locator('main').innerText()).not.toMatch(/\$argon|\$2[aby]\$|refresh_hash/i);
});

test('Group 4: backup status in Settings', async ({ page }) => {
  await signIn(page);
  const file = process.env.E2E_BACKUP_STATUS_FILE;
  const states: Array<[string, unknown, RegExp]> = file
    ? [
        ['not-reported', null, /^Not reported$/],
        ['failed', { finishedAt: new Date().toISOString(), ok: false, step: 'database', offsite: 'not_set' }, /^Failed$/],
        ['local-only', { finishedAt: new Date().toISOString(), ok: true, sizeBytes: 524_288, offsite: 'not_set' }, /^On this server only$/],
        ['stale', { finishedAt: new Date(Date.now() - 40 * 3_600_000).toISOString(), ok: true, sizeBytes: 524_288, offsite: 'copied' }, /^Old$/],
        ['ok', { finishedAt: new Date().toISOString(), ok: true, sizeBytes: 524_288, offsite: 'copied' }, /^Good$/],
      ]
    : [['as-reported', undefined, /^(Good|On this server only|Old|Failed|Not reported)$/]];
  const { writeFileSync, rmSync } = await import('node:fs');
  for (const [name, content, word] of states) {
    if (file && content === null) rmSync(file, { force: true });
    else if (file) writeFileSync(file, JSON.stringify(content));
    // A fresh load each time: going to the same address with a hash does not reload the page.
    await page.goto('/');
    await page.goto('/settings#backup');
    const card = page.getByRole('region', { name: 'Backup' });
    await expect(card).toBeVisible();
    await expect(card.getByText(word).first()).toBeVisible();
    expect(await card.innerText()).not.toMatch(/\/data\/|backup-status\.json|age1|BACKUP_/);
    // The card alone: the whole Settings page is too long to read in one picture.
    const dir = process.env.E2E_SHOTS;
    if (dir) {
      for (const [w, h] of [[1280, 900], [390, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        await card.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await card.screenshot({ path: join(dir, `${w}-backup-${name}.png`) });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  }
});

test('Group 4: design 11 for the owner, and picking it in Settings', async ({ page, playwright }, info) => {
  const call = await ownerApi(playwright, info);
  const before = await call<{ userDesign: string | null }>('dashboard/design');
  // While setup is running design 11 is already the owner's home; choose Classic first so it can be picked.
  await call('dashboard/design', { designId: 'classic' }, 'PUT');
  await signIn(page);
  await page.goto('/?design=getting-started');
  await expect(page.getByRole('heading', { name: 'Getting started' })).toBeVisible();
  await expect(page.getByText(/^\d+ of 1[67] done$/)).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'Enter our trade rates' })).toBeVisible();
  await expect(page.getByText('Done means the record exists, not that it is right.')).toBeVisible();
  await shot(page, 'design-11-owner');
  // Settings: design 11 beside the earlier designs.
  await page.goto('/settings');
  const card = page.getByRole('listitem', { name: 'Getting started design' });
  await expect(card.getByText('Pass 11')).toBeVisible();
  for (const name of ['Classic', 'Handover readiness', 'Month close']) await expect(page.getByRole('listitem', { name: `${name} design` })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'settings-design-11');
  await card.getByRole('button', { name: 'Use this design' }).click();
  await expect(card.getByRole('button', { name: 'In use' })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Getting started' })).toBeVisible();
  // Put the owner's own choice back as it was.
  await call('dashboard/design', { designId: before.userDesign }, 'PUT');
});
