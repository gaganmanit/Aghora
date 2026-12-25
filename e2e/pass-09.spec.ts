import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 9 browser checks on fictional records in an isolated local ERP, after the review fixes:
 * the handover gate with a demand still in approval (C-1, with the manager's 409), a manager's
 * booking link refused for another unit (re-review N-1), Pay advance per work order (I-1), a
 * labourer added at site whose wage sheet waits for the office's rate, a delivery without an
 * order turned into an order, a multi-item issue slip and a return, the Collections dashboard,
 * and a cash receipt of ₹2 lakh refused without the owner's reason.
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 9 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string, expected?: number) => Promise<T>;
const png = {
  name: 'fictional-slip.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
const rupees = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const letters = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
/** A fictional PAN of a person: five letters (the fourth P), four digits, a letter. */
const fictionalPan = () => letters(3) + 'P' + letters(1) + String(1000 + Math.floor(Math.random() * 9000)) + letters(1);

/** The owner's API, signed in through the same origin as the browser. */
async function ownerApi(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', {
    data: { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Pass 9 browser checks' },
  });
  expect(login.status()).toBe(200);
  const token = (await login.json()).accessToken as string;
  await anon.dispose();
  const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: 'Bearer ' + token } });
  const call: Call = async (path, data, method = data === undefined ? 'GET' : 'POST', expected) => {
    const r = await api.fetch('/api/' + path, { method, data, maxRedirects: 0 });
    const want = expected ?? (method === 'POST' && r.status() === 201 ? 201 : 200);
    expect(r.status(), method + ' ' + path + ': ' + (await r.text())).toBe(want);
    return r.json();
  };
  const attach = async (docType: string, docId: string) => {
    const r = await api.post('/api/files', { multipart: { docType, docId, file: png } });
    expect(r.status(), await r.text()).toBe(201);
  };
  const accounts = await call<{ id: string; code: string; parentId: string | null; isCashBank: boolean }[]>('accounts');
  const account = (code: string) => accounts.find((a) => a.code === code)!.id;
  /** A bank account (under 1120): cash limits do not apply to it. */
  const bank = async () => {
    const group = account('1120');
    const existing = accounts.find((a) => a.parentId === group && a.isCashBank);
    if (existing) return existing.id;
    return (await call('accounts', { code: '11' + String(2000 + Math.floor(Math.random() * 7000)), name: 'Fictional bank current', parentId: group, isCashBank: true })).id;
  };
  return { api, call, attach, account, bank };
}

/** A fictional user of `role`, on `projectIds`, and a browser signed in as them. */
async function staff(browser: Browser, info: TestInfo, call: Call, role: string, name: string, projectIds: string[] = []) {
  const phone = '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const password = 'fictional-pass9-' + role;
  const u = await call<Row>('users', { phone, password, name, role });
  if (projectIds.length) await call('users/' + u.id + '/projects', { projectIds }, 'PUT');
  const context = await browser.newContext({ baseURL: info.project.use.baseURL, serviceWorkers: 'block', viewport: role === 'supervisor' ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
  const page = await context.newPage();
  await signIn(page, phone, password);
  return { id: u.id, page, close: () => context.close() };
}

async function signIn(page: Page, phone: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function ownerPage(page: Page) {
  await signIn(page, process.env.E2E_OWNER_PHONE ?? '9800000001', process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
}

/** A request made by the user signed in on `page`. */
const asUser = (page: Page, path: string, method = 'GET', body?: unknown) =>
  page.evaluate(
    async ({ p, m, b }) => {
      const token = JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string;
      const r = await fetch('/api/' + p, { method: m, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { p: path, m: method, b: body },
  );

const approveAll = async (call: Call, path: string) => {
  for (const step of ['submit', 'verify', 'approve']) await call(path + '/' + step, {});
};

/** A verified fictional supplier with agreed rates for `items`. */
async function supplier(call: Call, attach: (t: string, id: string) => Promise<void>, id: string, items: string[], today: string) {
  const vendor = await call('parties', { type: 'vendor', name: 'Fictional supplier ' + id, stateCode: '23' });
  const visit = await call('vendors/' + vendor.id + '/verifications', { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Fictional verification' });
  await attach('vendor_verification', visit.id);
  await call('vendor-verifications/' + visit.id + '/record', {});
  for (const itemId of items) await call('vendor-items', { vendorId: vendor.id, itemId, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today });
  return vendor;
}

test('C-1: a handover waits while the last demand is still in approval', async ({ browser, page, playwright }, info) => {
  const { call, api, attach, bank } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'HO-' + id, name: 'Fictional towers ' + id, type: 'development', siteAddress: 'Bhopal', stateCode: '23' });
    // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
    await call('projects/' + project.id + '/rera', { reraNo: 'P-BPL-' + id, reraAccountId: null }, 'PUT');
    await call('units/bulk', { projectId: project.id, units: [{ unitNo: 'H-101', unitType: '2BHK', areaSqft: '1000', ratePaise: 400000 }] });
    const [unit] = await call<Row[]>('units?projectId=' + project.id);
    const booking = await call<Row>('bookings', {
      unitId: unit!.id, client: { name: 'Fictional buyer ' + id }, bookingDate: today, agreementValuePaise: 400_000_000, gstBps: 0,
      stages: [{ name: 'Structure', bps: 9000 }, { name: 'On handover', bps: 1000 }],
    });
    await call('bookings/' + booking.id + '/agreement', { agreementDate: today });
    const { stages } = await call<{ stages: { id: string; name: string }[] }>('bookings/' + booking.id);
    const stage = (name: string) => stages.find((s) => s.name === name)!.id;
    // Structure demanded, approved and received in full.
    const first = await call<{ invoiceId: string }>('bookings/' + booking.id + '/stages/' + stage('Structure') + '/demand', { invoiceDate: today, earlyReason: 'Fictional stage done' });
    await approveAll(call, 'sales-invoices/' + first.invoiceId);
    const receipt = await call<{ voucherId: string }>('bookings/' + booking.id + '/receipts', { kind: 'payment', date: today, cashBankAccountId: await bank(), amountPaise: 360_000_000 });
    await attach('voucher', receipt.voucherId);
    await approveAll(call, 'vouchers/' + receipt.voucherId);
    // Handover day: the last demand is raised and still a draft.
    await call('bookings/' + booking.id + '/stages/' + stage('On handover') + '/demand', { invoiceDate: today, earlyReason: 'Fictional handover today' });

    const handover = await call('handovers', { projectId: project.id, unit: 'H-101', handoverDate: today, receivedBy: 'Mr A. Verma (fictional)', dlpMonths: 60, checklist: [] });
    await call('handovers/' + handover.id + '/submit', {});
    const detail = await call<{ clientBalance: Record<string, number> }>('handovers/' + handover.id);
    expect(detail.clientBalance).toMatchObject({ duePaise: 0, notDemandedPaise: 40_000_000, inApprovalPaise: 40_000_000 });
    // Even the owner must tick "Hand over with ₹4,00,000 due" and write a note first.
    expect(await call<{ code: string; message: string }>('handovers/' + handover.id + '/approve', {}, 'POST', 422)).toMatchObject({ code: 'HANDOVER_DUES_ACK', message: expect.stringContaining('₹4,00,000 due') });
    // Re-review: a manager is refused outright (409); only the owner issues with money due.
    const manager = await staff(browser, info, call, 'manager', 'Fictional manager ' + id);
    open.push(manager.close);
    const refused = await asUser(manager.page, 'handovers/' + handover.id + '/approve', 'POST', {});
    expect(refused).toMatchObject({ status: 409, body: { code: 'HANDOVER_DUES_OWNER' } });
    await manager.page.goto('/handover/' + handover.id);
    await expect(manager.page.getByText('The owner issues a handover with money due.')).toBeVisible();
    await expect(manager.page.getByRole('button', { name: 'Issue certificate' })).toHaveCount(0);

    await ownerPage(page);
    await page.goto('/handover/' + handover.id);
    await expect(page.getByText('Of which demand raised, waiting for approval')).toBeVisible();
    await expect(page.getByText(rupees(40_000_000) + ' is still to come from the client').or(page.getByText('₹4,00,000 is still to come from the client'))).toBeVisible();
    await expect(page.getByRole('button', { name: 'Issue certificate' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('handover-demand-in-approval.png'), animations: 'disabled' });
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('N-1: a manager cannot move a handover to another unit\'s booking', async ({ browser, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'HL-' + id, name: 'Fictional link towers ' + id, type: 'development', siteAddress: 'Bhopal', stateCode: '23' });
    await call('projects/' + project.id + '/rera', { reraNo: 'P-BPL-' + id, reraAccountId: null }, 'PUT');
    await call('units/bulk', { projectId: project.id, units: [{ unitNo: 'H-201', unitType: '2BHK', areaSqft: '1000', ratePaise: 600000 }, { unitNo: 'H-202', unitType: '2BHK', areaSqft: '1000', ratePaise: 600000 }] });
    const units = await call<Array<Row & { unitNo: string }>>('units?projectId=' + project.id);
    const book = async (unitNo: string) => {
      const b = await call<Row>('bookings', {
        unitId: units.find((u) => u.unitNo === unitNo)!.id, client: { name: 'Fictional buyer ' + unitNo + ' ' + id }, bookingDate: today, agreementValuePaise: 60_000_000, gstBps: 0,
        stages: [{ name: 'On possession', bps: 10000 }],
      });
      await call('bookings/' + b.id + '/agreement', { agreementDate: today });
      return b.id;
    };
    const h201 = await book('H-201');
    const h202 = await book('H-202');
    const handover = (unit: string) => call<Row>('handovers', { projectId: project.id, unit, handoverDate: today, receivedBy: 'Mr A. Verma (fictional)', dlpMonths: 60, checklist: [] });
    const exact = await handover('H-201');
    const unclear = await handover('H 201 (2BHK)');
    for (const h of [exact, unclear]) await call('handovers/' + h.id + '/submit', {});

    const manager = await staff(browser, info, call, 'manager', 'Fictional manager ' + id);
    open.push(manager.close);
    // Probe A: an exact match cannot be moved by a manager to the other unit's booking.
    expect(await asUser(manager.page, 'handovers/' + exact.id + '/booking', 'PUT', { bookingId: h202 })).toMatchObject({ status: 403, body: { code: 'HANDOVER_LINK_OWNER' } });
    expect(await asUser(manager.page, 'handovers/' + exact.id + '/approve', 'POST', {})).toMatchObject({ status: 409, body: { code: 'HANDOVER_DUES_OWNER' } });
    // On the unclear handover the manager may pick only the booking of the same unit.
    expect(await asUser(manager.page, 'handovers/' + unclear.id + '/booking', 'PUT', { bookingId: h202 })).toMatchObject({ status: 403, body: { code: 'HANDOVER_LINK_OWNER' } });
    await manager.page.goto('/handover/' + unclear.id);
    const booking = manager.page.getByLabel('Booking');
    await expect(booking.locator('option', { hasText: 'unit H-202' })).toBeDisabled();
    await expect(manager.page.getByText('A booking of another unit is chosen by the owner.')).toBeVisible();
    await manager.page.screenshot({ path: info.outputPath('handover-link-manager.png'), animations: 'disabled' });
    await booking.selectOption(h201);
    await manager.page.getByRole('button', { name: 'Use this booking' }).click();
    // The booking of the same unit is the manager's to choose; with money due, only the owner issues.
    await expect(manager.page.getByText('The owner issues a handover with money due.')).toBeVisible();
    expect(await call('handovers/' + unclear.id)).toMatchObject({ bookingId: h201, clientBalance: { bookingId: h201, notDemandedPaise: 60_000_000 } });
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('I-1: Pay advance is worked out per work order, across two orders of one contractor', async ({ page, playwright }, info) => {
  const { call, api, attach, bank } = await ownerApi(playwright, info);
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'AD-' + id, name: 'Fictional advance site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const contractor = await call('contractors', { name: 'Fictional Verma Builders ' + id, pan: fictionalPan(), profile: { model: 'labour_only' } });
    const order = async (title: string, advancePaise: number) => {
      const card = await call<Row & { items: Row[] }>('rate-cards', {
        contractorId: contractor.id, title: title + ' rates ' + id, validFrom: today,
        items: [{ description: title + ' labour', uom: 'sqm', measureType: 'area', ratePaise: 30_000, gstBps: 0 }],
      });
      const wo = await call('work-orders', {
        contractorId: contractor.id, projectId: project.id, rateCardId: card.id, contractModel: 'labour_only', title: title + ' ' + id, woDate: today,
        retentionBps: 500, advancePaise, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0]!.id, qty: '500' }],
      });
      await approveAll(call, 'work-orders/' + wo.id);
      return wo.id;
    };
    const rcc = await order('Fictional RCC', 3_000_000);
    const plaster = await order('Fictional plaster', 5_000_000);
    const paid = await call<Row>('work-orders/' + rcc + '/pay-advance', { date: today, cashBankAccountId: await bank() });
    await attach('voucher', paid.id);
    await approveAll(call, 'vouchers/' + paid.id);

    await ownerPage(page);
    const dialogFor = async (woId: string) => {
      await page.goto('/work-orders/' + woId);
      await page.getByRole('button', { name: 'Pay advance' }).click();
      const dialog = page.getByRole('dialog', { name: 'Pay the agreed advance' });
      await expect(dialog.getByText('Can be paid now')).toBeVisible();
      return dialog;
    };
    // The plaster order's advance is offered in full: the RCC advance is not counted against it.
    let dialog = await dialogFor(plaster);
    await expect(dialog.locator('dt:text-is("Agreed advance") + dd')).toHaveText(rupees(5_000_000));
    await expect(dialog.locator('dt:text-is("Paid") + dd')).toHaveText('—');
    await expect(dialog.locator('dt:text-is("Can be paid now") + dd')).toHaveText(rupees(5_000_000));
    await page.screenshot({ path: info.outputPath('pay-advance-second-order.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    // The RCC order shows its own advance paid, nothing more to pay.
    dialog = await dialogFor(rcc);
    await expect(dialog.locator('dt:text-is("Paid") + dd')).toHaveText(rupees(3_000_000));
    await expect(dialog.locator('dt:text-is("Can be paid now") + dd')).toHaveText(rupees(0));
    expect(await call('work-orders/' + plaster + '/advance-payable')).toMatchObject({ agreedPaise: 5_000_000, paidPaise: 0, payNowPaise: 5_000_000 });
  } finally {
    await api.dispose();
  }
});

test('a labourer added at site waits for the office rate before the wage sheet is made', async ({ browser, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'LB-' + id, name: 'Fictional labour site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const site = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(site.close);
    const name = 'Fictional Bhagat ' + id;

    // At 390 wide, the supervisor adds the labourer from attendance and marks him present.
    await site.page.goto('/labour');
    await site.page.getByRole('button', { name: 'New labourer' }).first().click();
    const add = site.page.getByRole('dialog', { name: 'New labourer' });
    await add.getByLabel('Name').fill(name);
    await add.getByLabel('Skill').selectOption({ label: 'Unskilled' });
    await add.getByRole('button', { name: 'Add labourer' }).click();
    await expect(add).toHaveCount(0);
    await site.page.getByRole('button', { name: name + ' present' }).click();
    const saved = site.page.waitForResponse((r) => r.url().includes('/attendance/') && r.request().method() === 'PUT');
    await site.page.getByRole('button', { name: 'Save attendance (1)' }).click();
    expect((await saved).status()).toBe(200);
    await site.page.screenshot({ path: info.outputPath('new-labourer-390.png'), animations: 'disabled' });

    // The office cannot make the wage sheet until the rate is set; it is set from the same place.
    const office = await staff(browser, info, call, 'accountant', 'Fictional accountant ' + id);
    open.push(office.close);
    await office.page.goto('/labour/wage-sheets');
    await office.page.getByRole('button', { name: 'New wage sheet' }).click();
    await office.page.getByRole('combobox', { name: 'Project' }).selectOption(project.id);
    await office.page.getByRole('textbox', { name: 'From', exact: true }).fill(today);
    await office.page.getByRole('textbox', { name: 'To', exact: true }).fill(today);
    await office.page.getByRole('button', { name: 'Create wage sheet' }).click();
    const rates = office.page.getByRole('region', { name: 'Rates to set before this wage sheet' });
    await expect(rates.getByText('Set the daily rate for 1 new labourer.')).toBeVisible();
    await rates.getByRole('button', { name: 'Set rate for ' + name }).click();
    const rate = office.page.getByRole('dialog', { name: 'Set the daily rate of ' + name });
    await rate.getByLabel('Daily rate (₹)').fill('700');
    await rate.getByRole('button', { name: 'Save rate' }).click();
    await expect(rate).toHaveCount(0);
    const created = office.page.waitForResponse((r) => r.url().endsWith('/api/wage-sheets') && r.request().method() === 'POST');
    await office.page.getByRole('button', { name: 'Create wage sheet' }).click();
    expect((await created).status()).toBe(201);
    const sheets = await call<{ projectId: string; totalPaise: number }[]>('wage-sheets');
    expect(sheets.some((s) => s.projectId === project.id && s.totalPaise === 70_000)).toBe(true);
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('a supervisor records a delivery with no order, and the office makes the order from it', async ({ browser, page, playwright }, info) => {
  const { call, api, attach } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'DW-' + id, name: 'Fictional delivery site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const item = await call('items', { code: 'SND-' + id, name: 'Fictional river sand ' + id, category: 'material', uom: 'bag', hsnSac: '2505', gstBps: 0 });
    const vendor = await supplier(call, attach, id, [item.id], today);
    const site = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(site.close);

    await site.page.goto('/deliveries/without-order');
    await site.page.getByRole('combobox', { name: 'Site' }).selectOption(project.id);
    await site.page.getByRole('combobox', { name: 'Supplier' }).selectOption(vendor.id);
    await site.page.getByLabel('Challan no.').fill('CH-' + id);
    await site.page.getByRole('combobox', { name: 'Line 1 item' }).selectOption(item.id);
    await site.page.getByLabel('Line 1 quantity received').fill('5');
    await site.page.locator('input[type="file"]').first().setInputFiles(png);
    await site.page.getByRole('button', { name: 'Save delivery' }).click();
    await expect(site.page).toHaveURL(/\/deliveries\/[0-9a-f-]{36}$/);
    const grnId = new URL(site.page.url()).pathname.split('/').pop()!;
    await expect(site.page.getByRole('status', { name: 'Waiting for an order' })).toBeVisible();
    await site.page.screenshot({ path: info.outputPath('delivery-without-order-390.png'), animations: 'disabled' });

    await ownerPage(page);
    await page.goto('/deliveries/' + grnId);
    await page.getByRole('link', { name: 'Make the order from this delivery' }).click();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
    const poId = new URL(page.url()).pathname.split('/').pop()!;
    await approveAll(call, 'purchase-orders/' + poId);
    expect(await call('grns/' + grnId)).toMatchObject({ purchaseOrderId: poId, waitingForOrder: false });
    await page.goto('/deliveries/' + grnId);
    await expect(page.getByRole('status', { name: 'Waiting for an order' })).toHaveCount(0);
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('a multi-item issue slip, then a return to stock', async ({ browser, playwright }, info) => {
  const { call, api, attach } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'IS-' + id, name: 'Fictional issue site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const cement = await call('items', { code: 'CEM-' + id, name: 'Fictional cement ' + id, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0 });
    const sand = await call('items', { code: 'SAN-' + id, name: 'Fictional sand ' + id, category: 'material', uom: 'bag', hsnSac: '2505', gstBps: 0 });
    const vendor = await supplier(call, attach, id, [cement.id, sand.id], today);
    const po = await call('purchase-orders', {
      vendorId: vendor.id, projectId: project.id, poDate: today,
      lines: [{ itemId: cement.id, qty: '10', ratePaise: 40000, gstBps: 0 }, { itemId: sand.id, qty: '10', ratePaise: 40000, gstBps: 0 }],
    });
    await approveAll(call, 'purchase-orders/' + po.id);
    const issued = await call<{ lines: { id: string; itemId: string }[] }>('purchase-orders/' + po.id);
    const grn = await call('grns', {
      purchaseOrderId: po.id, grnDate: today, challanNo: 'IS-' + id,
      lines: issued.lines.map((l) => ({ poLineId: l.id, receivedQty: '10', rejectedQty: '0' })),
    });
    await attach('grn', grn.id);
    await call('grns/' + grn.id + '/submit', {});

    const site = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(site.close);
    await site.page.goto('/stock/issue');
    await site.page.getByRole('combobox', { name: 'Site' }).selectOption(project.id);
    await site.page.getByRole('combobox', { name: 'Line 1 item' }).selectOption(cement.id);
    await site.page.getByLabel('Line 1 quantity').fill('3');
    await site.page.getByRole('button', { name: 'Add item' }).click();
    await site.page.getByRole('combobox', { name: 'Line 2 item' }).selectOption(sand.id);
    await site.page.getByLabel('Line 2 quantity').fill('2');
    await site.page.screenshot({ path: info.outputPath('issue-slip-390.png'), animations: 'disabled' });
    await site.page.getByRole('button', { name: 'Issue material' }).click();
    await expect(site.page.getByText('Issued 2 items on one slip')).toBeVisible();

    const movements = (itemId: string) => call<{ id: string; type: string; qty: string; returnedQty?: string; sourceNo: string | null }[]>('stock/movements?itemId=' + itemId + '&projectId=' + project.id);
    const cementIssue = (await movements(cement.id)).find((m) => m.type === 'ISSUE')!;
    const sandIssue = (await movements(sand.id)).find((m) => m.type === 'ISSUE')!;
    // One slip, both items issued.
    expect([Number(cementIssue.qty), Number(sandIssue.qty)]).toEqual([-3, -2]);

    // The supervisor returns one bag of cement the same day; a retry with the same request is not a second return.
    const body = { qty: '1', reason: 'Fictional bag not used', date: today, requestId: randomUUID(), expectedOperatorId: site.id };
    const returned = await asUser(site.page, 'stock/issues/' + cementIssue.id + '/return', 'POST', body);
    expect(returned.status, JSON.stringify(returned.body)).toBe(201);
    const again = await asUser(site.page, 'stock/issues/' + cementIssue.id + '/return', 'POST', body);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const after = await movements(cement.id);
    expect(after.filter((m) => m.type === 'RETURN')).toHaveLength(1);
    const balances = await call<{ projectId: string; itemId: string; qty: string }[]>('stock/balances?projectId=' + project.id);
    expect(Number(balances.find((b) => b.itemId === cement.id)!.qty)).toBe(8);
    expect(Number(balances.find((b) => b.itemId === sand.id)!.qty)).toBe(8);
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('the Collections dashboard opens for the owner, and a supervisor is refused its figures', async ({ browser, page, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    await ownerPage(page);
    await page.goto('/?design=collections');
    await expect(page.getByRole('heading', { name: 'Collections', level: 1 })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Collections figures' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('collections-owner.png'), animations: 'disabled' });
    expect((await call<Record<string, unknown>>('dashboard/collections'))).toBeTruthy();

    const project = await call('projects', { code: 'CO-' + id, name: 'Fictional collections site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const site = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(site.close);
    expect((await asUser(site.page, 'dashboard/collections')).status).toBe(403);
    await site.page.goto('/?design=collections');
    await expect(site.page.getByRole('list', { name: 'Collections figures' })).toHaveCount(0);
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('a cash receipt of ₹2 lakh is refused for the accountant and approved by the owner with a reason', async ({ browser, page, playwright }, info) => {
  const { call, api, account } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const client = await call('parties', { type: 'client', name: 'Fictional cash buyer ' + id, stateCode: '23' });
    const office = await staff(browser, info, call, 'accountant', 'Fictional accountant ' + id);
    open.push(office.close);
    const made = await asUser(office.page, 'vouchers', 'POST', {
      type: 'receipt', date: today, narration: 'Fictional stage payment in cash',
      lines: [{ accountId: account('1110'), debitPaise: 20_000_000 }, { accountId: account('1130'), partyId: client.id, creditPaise: 20_000_000 }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const voucherId = (made.body as Row).id;
    await office.page.goto('/vouchers/' + voucherId);
    await expect(office.page.getByText(/Cash received from Fictional cash buyer .* ₹2,00,000/)).toBeVisible();
    const r = await api.post('/api/files', { multipart: { docType: 'voucher', docId: voucherId, file: png } });
    expect(r.status(), await r.text()).toBe(201);
    expect((await asUser(office.page, 'vouchers/' + voucherId + '/submit', 'POST', {})).status).toBe(200);
    await call('vouchers/' + voucherId + '/verify', {});
    // The accountant cannot approve it, and the owner cannot either without a reason.
    expect((await asUser(office.page, 'vouchers/' + voucherId + '/approve', 'POST', { cashLimitReason: 'Client paid at site' })).status).toBe(403);
    expect((await call<{ code: string }>('vouchers/' + voucherId + '/approve', {}, 'POST', 422)).code).toBe('CASH_RECEIPT_LIMIT');

    await ownerPage(page);
    await page.goto('/vouchers/' + voucherId);
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Approve with a reason' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Why is this cash accepted?').fill('Client paid at site; CA informed (fictional)');
    await page.screenshot({ path: info.outputPath('cash-receipt-reason.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await call('vouchers/' + voucherId)).toMatchObject({ status: 'posted' });
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});
