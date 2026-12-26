import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 10 browser checks on fictional records in an isolated local ERP: a late supplier bill posted
 * on the first open day, the GST set-off and payment drafted from a filed GSTR-3B, a client's final
 * account with an agreed credit, a project close refused with items open and then done by the owner
 * with a reason, a supervisor's site cash count with a shortfall at 390 px, design 10 "Handover
 * readiness" for the owner with a supervisor refused, and design 10 picked in Settings.
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 10 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string, expected?: number) => Promise<T>;
const png = {
  name: 'fictional-scan.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
/** "2026-12-20" → "20 Dec 2026", as the screens show a date. */
const shown = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** The month `n` months from `month` (YYYY-MM). */
const addMonths = (month: string, n: number) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const letters = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
/** A fictional PAN of a firm: five letters (the fourth F), four digits, a letter. */
const firmPan = () => letters(3) + 'F' + letters(1) + String(1000 + Math.floor(Math.random() * 9000)) + letters(1);

/** The owner's API, signed in through the same origin as the browser. */
async function ownerApi(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', {
    data: { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Pass 10 browser checks' },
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
  /** A paper filed in Documents, as the client's signed change is. */
  const file = async (meta: Record<string, unknown>) => {
    const r = await api.post('/api/dms/documents', { multipart: { meta: JSON.stringify({ title: 'Fictional signed paper', ...meta }), file: png } });
    expect(r.status(), await r.text()).toBe(201);
    return ((await r.json()) as Row).id;
  };
  const accounts = await call<{ id: string; code: string; parentId: string | null; isCashBank: boolean }[]>('accounts');
  const account = (code: string) => accounts.find((a) => a.code === code)!.id;
  /** A bank account (under 1120). */
  const bank = async () => {
    const group = account('1120');
    const existing = accounts.find((a) => a.parentId === group && a.isCashBank);
    if (existing) return existing.id;
    const made = await call('accounts', { code: '11' + String(2000 + Math.floor(Math.random() * 7000)), name: 'Fictional bank current', parentId: group, isCashBank: true });
    accounts.push({ id: made.id, code: '', parentId: group, isCashBank: true });
    return made.id;
  };
  return { api, call, attach, file, account, bank };
}

/** A fictional user of `role`, on `projectIds`, and a browser signed in as them. */
async function staff(browser: Browser, info: TestInfo, call: Call, role: string, name: string, projectIds: string[] = []) {
  const phone = '95' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const password = 'fictional-pass10-' + role;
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

/** Site cash of `paise` sent to `projectId` (1160 with the site), approved. */
async function topUp(call: Call, account: (code: string) => string, projectId: string, paise: number, date: string) {
  const v = await call('vouchers', {
    type: 'contra', date, narration: 'Fictional top-up to site',
    lines: [{ accountId: account('1160'), projectId, debitPaise: paise }, { accountId: account('1110'), creditPaise: paise }],
  });
  await approveAll(call, 'vouchers/' + v.id);
}

/** A development project with one unit booked by a new fictional client: 90% at structure, 10% on handover. */
async function bookedHouse(call: Call, id: string, today: string, gstBps = 0) {
  const project = await call<Row & { code: string }>('projects', { code: 'PT-' + id, name: 'Fictional towers ' + id, type: 'development', siteAddress: 'Bhopal', stateCode: '23' });
  // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
  await call('projects/' + project.id + '/rera', { reraNo: 'P-BPL-' + id, reraAccountId: null }, 'PUT');
  await call('units/bulk', { projectId: project.id, units: [{ unitNo: 'H-101', unitType: '2BHK', areaSqft: '1000', ratePaise: 400000 }] });
  const [unit] = await call<Row[]>('units?projectId=' + project.id);
  const client = await call<Row>('parties', { type: 'client', name: 'Fictional buyer ' + id, stateCode: '23' });
  const booking = await call<Row & { bookingNo: string }>('bookings', {
    unitId: unit!.id, client: { partyId: client.id }, bookingDate: today, agreementValuePaise: 400_000_000, gstBps,
    stages: [{ name: 'Structure', bps: 9000 }, { name: 'On handover', bps: 1000 }],
  });
  await call('bookings/' + booking.id + '/agreement', { agreementDate: today });
  return { project, client, booking: await call<Row & { bookingNo: string }>('bookings/' + booking.id) };
}

test('a late supplier bill is posted on the first open day, and shows both dates', async ({ page, playwright }, info) => {
  const { call, attach, account, api } = await ownerApi(playwright, info);
  const id = run();
  const today = istToday();
  const lockedMonth = addMonths(today.slice(0, 7), -3);
  const firstOpen = addMonths(lockedMonth, 1) + '-01';
  const billDate = lockedMonth + '-20';
  const lockedBefore = (await call<{ month: string }[]>('periods')).some((p) => p.month === lockedMonth);
  expect((await call<{ month: string }[]>('periods')).some((p) => p.month === firstOpen.slice(0, 7)), 'the month after the locked one is open').toBe(false);
  try {
    if (!lockedBefore) await call('periods/' + lockedMonth + '/lock', {});
    const project = await call('projects', { code: 'LB-' + id, name: 'Fictional late bill site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const vendor = await call('parties', { type: 'vendor', name: 'Fictional supplier ' + id, stateCode: '23', gstin: '23' + firmPan() + '1Z5' });
    const bill = {
      partyId: vendor.id, projectId: project.id, billNo: 'LATE/' + id, billDate, placeOfSupply: '23',
      lines: [{ description: 'Fictional cement', hsnSac: '2523', accountId: account('5100'), qty: '100', unit: 'bag', ratePaise: 50_000, gstBps: 1800, itcEligible: true }],
    };
    // Posting on the bill date is refused early, naming the first open day.
    const refused = await call<{ code: string; message: string }>('purchase-bills', bill, 'POST', 422);
    expect(refused).toMatchObject({ code: 'PERIOD_LOCKED', message: expect.stringContaining(shown(firstOpen)) });
    // Pass 11 review C-1: the answer also says why the day moved (a locked month here, no opening).
    expect(await call<{ date: string }>('periods/first-open?date=' + billDate)).toEqual({ date: firstOpen, reason: 'locked', openingAsOf: null });

    // The form offers the first open day when the bill date's month is locked.
    await ownerPage(page);
    await page.goto('/bills/new');
    await page.getByLabel('Bill date').fill(billDate);
    await expect(page.getByLabel('Posting date')).toHaveValue(firstOpen);
    await expect(page.getByText(`Bill date ${shown(billDate)} · posted ${shown(firstOpen)}`)).toBeVisible();

    type Gst = { books: { input: { totals: { cgst: number; sgst: number; igst: number } } } };
    const inputOf = async (month: string) => (await call<Gst>('gst/summary?period=' + month)).books.input.totals;
    const [lockedBefore3b, openBefore3b] = [await inputOf(lockedMonth), await inputOf(firstOpen.slice(0, 7))];
    const made = await call<Row>('purchase-bills', { ...bill, postingDate: firstOpen });
    await attach('purchase_bill', made.id);
    await approveAll(call, 'purchase-bills/' + made.id);
    const posted = await call<{ docNo: string }>('purchase-bills/' + made.id);
    expect(posted).toMatchObject({ billDate, postingDate: firstOpen, status: 'posted' });
    // Review: the journal is dated the posting date, and the GST working counts the input tax in
    // the posting month (₹4,500 CGST and ₹4,500 SGST), not in the locked bill month.
    const materials = await call<{ rows: { date: string; entryNo: string; debitPaise: number }[] }>(
      'reports/ledger?' + new URLSearchParams({ accountId: account('5100'), projectId: project.id, from: lockedMonth + '-01', to: today }),
    );
    expect(materials.rows).toEqual([expect.objectContaining({ date: firstOpen, entryNo: posted.docNo, debitPaise: 5_000_000 })]);
    expect(await inputOf(lockedMonth)).toEqual(lockedBefore3b);
    expect(await inputOf(firstOpen.slice(0, 7))).toEqual({ cgst: openBefore3b.cgst + 450_000, sgst: openBefore3b.sgst + 450_000, igst: openBefore3b.igst });
    await page.goto('/bills/' + made.id);
    await expect(page.getByText(`Bill date ${shown(billDate)} · posted ${shown(firstOpen)}`).first()).toBeVisible();
    await expect(page.getByText(/CA to confirm which month the input tax and TDS fall in/)).toBeVisible();
    await page.screenshot({ path: info.outputPath('late-bill.png'), animations: 'disabled' });
  } finally {
    if (!lockedBefore) await call('periods/' + lockedMonth + '/unlock', {});
    await api.dispose();
  }
});

test('Set off and pay drafts the GST set-off journal and the payment from a filed GSTR-3B', async ({ page, playwright }, info) => {
  const { call, attach, account, bank, api } = await ownerApi(playwright, info);
  try {
    const id = run();
    const today = istToday();
    // A month the due list shows (the last three) with no set-off yet; two months back first.
    let period = '';
    let before: { gstr3bFiled: boolean; setOff: unknown } | null = null;
    for (const back of [-2, -3, -1]) {
      const p = addMonths(today.slice(0, 7), back);
      const s = await call<{ gstr3bFiled: boolean; setOff: unknown }>('gst/summary?period=' + p);
      if (s.setOff === null) {
        period = p;
        before = s;
        break;
      }
    }
    expect(before, 'a recent month with no set-off yet (use a fresh disposable company)').not.toBeNull();
    const bankId = await bank();
    const project = await call('projects', { code: 'GS-' + id, name: 'Fictional GST site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    // Output tax: a ₹2,00,000 invoice at 18%. Input tax: a ₹50,000 bill at 18%. Both in the month, so cash is left to pay.
    const client = await call('parties', { type: 'client', name: 'Fictional GST client ' + id, stateCode: '23' });
    const invoice = await call('sales-invoices', {
      projectId: project.id, partyId: client.id, invoiceDate: period + '-12', placeOfSupply: '23',
      lines: [{ description: 'Fictional stage bill', sac: '995411', taxablePaise: 20_000_000, gstBps: 1800 }],
    });
    await approveAll(call, 'sales-invoices/' + invoice.id);
    const vendor = await call('parties', { type: 'vendor', name: 'Fictional GST supplier ' + id, stateCode: '23', gstin: '23' + firmPan() + '1Z5' });
    const bill = await call('purchase-bills', {
      partyId: vendor.id, projectId: project.id, billNo: 'GST/' + id, billDate: period + '-10', placeOfSupply: '23',
      lines: [{ description: 'Fictional steel', hsnSac: '7214', accountId: account('5100'), qty: '1', unit: 'lot', ratePaise: 5_000_000, gstBps: 1800, itcEligible: true }],
    });
    await attach('purchase_bill', bill.id);
    await approveAll(call, 'purchase-bills/' + bill.id);
    if (!before!.gstr3bFiled) {
      await call('compliance/filings', { kind: 'gstr3b', period, filedOn: addMonths(period, 1) + '-18', reference: 'AA23' + id.slice(0, 8).padEnd(8, '0') + '45' });
    }

    // Pass 11, 4.10: the due list starts GST months at the registration date, so a fresh company
    // needs one on or before the month used here.
    const settings = await call<Array<{ key: string; value: unknown }>>('settings');
    const registered = settings.find((row) => row.key === 'company.gst_registered_on')?.value as string | null | undefined;
    if (!registered || registered.slice(0, 7) > period) await call('settings/company.gst_registered_on', { value: period + '-01' }, 'PUT');

    await ownerPage(page);
    // The due list links a filed GSTR-3B to Set off and pay (4.12).
    await page.goto('/escalations');
    const link = page.locator(`#due-dates a[href*="period=${period}"]`).filter({ hasText: 'Set off and pay' });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp('/gst\\?period=' + period));
    await page.getByRole('button', { name: 'Set off and pay' }).click();
    const fullMonth = `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
    const dialog = page.getByRole('dialog', { name: 'Set off and pay for ' + fullMonth });
    await expect(dialog.getByText('Copy what the portal did. CA to confirm.', { exact: false })).toBeVisible();
    await expect(dialog.getByText('CGST credit against CGST')).toBeVisible();
    await dialog.getByRole('button', { name: 'Make set-off journal' }).click();
    await expect(dialog.getByRole('link', { name: 'Open the set-off journal' })).toBeVisible();
    await dialog.getByLabel('Paid from').selectOption(bankId);
    await dialog.getByLabel('CPIN').fill('2612' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0'));
    await dialog.getByLabel('CIN').fill('HDFC' + id);
    await dialog.getByLabel('Challan date').fill(today);
    await page.screenshot({ path: info.outputPath('set-off-and-pay.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Make GST payment' }).click();
    await expect(dialog.getByRole('link', { name: 'Open the GST payment' })).toBeVisible();

    type Heads = { cgst: number; sgst: number; igst: number };
    type Summary = {
      books: { output: { totals: Heads }; utilisation: { from: keyof Heads; to: keyof Heads; paise: number }[]; netPayable: Heads };
      setOff: { journalVoucherId: string; journalStatus: string; paymentVoucherId: string; paymentStatus?: string };
    };
    const after = await call<Summary>('gst/summary?period=' + period);
    const books = after.books;
    expect(after.setOff).toMatchObject({ journalStatus: 'draft', paymentVoucherId: expect.any(String) });
    // This test's invoice and bill are in the working: ₹18,000 output and ₹4,500 input on each of CGST and SGST.
    expect(books.output.totals.cgst).toBeGreaterThanOrEqual(1_800_000);
    expect(books.netPayable.cgst).toBeGreaterThan(0);
    // Both wait as drafts for the owner: nothing posts by itself.
    type Voucher = { type: string; status: string; date: string; lines: { accountId: string; debitPaise: number; creditPaise: number }[] };
    const journal = await call<Voucher>('vouchers/' + after.setOff.journalVoucherId);
    const payment = await call<Voucher>('vouchers/' + after.setOff.paymentVoucherId);
    expect(journal).toMatchObject({ type: 'journal', status: 'draft' });
    expect(payment).toMatchObject({ type: 'payment', status: 'draft', date: today });
    // Review: the journal's lines are the 3B working's credit used, head by head (Dr output, Cr input),
    // and the payment's are its cash to pay (Dr output, Cr the bank).
    const OUT = { cgst: '2130', sgst: '2131', igst: '2132' } as const;
    const IN = { cgst: '1170', sgst: '1171', igst: '1172' } as const;
    const net = (v: Voucher, code: string) => v.lines.filter((l) => l.accountId === account(code)).reduce((t, l) => t + (l.debitPaise ?? 0) - (l.creditPaise ?? 0), 0);
    const credit = (v: Voucher, code: string) => v.lines.filter((l) => l.accountId === account(code)).reduce((t, l) => t + (l.creditPaise ?? 0) - (l.debitPaise ?? 0), 0);
    for (const h of ['cgst', 'sgst', 'igst'] as const) {
      const used = books.utilisation.filter((u) => u.to === h).reduce((t, u) => t + u.paise, 0);
      const taken = books.utilisation.filter((u) => u.from === h).reduce((t, u) => t + u.paise, 0);
      expect(net(journal, OUT[h]), 'journal Dr ' + OUT[h]).toBe(used);
      expect(credit(journal, IN[h]), 'journal Cr ' + IN[h]).toBe(taken);
      expect(net(payment, OUT[h]), 'payment Dr ' + OUT[h]).toBe(Math.max(0, books.netPayable[h]));
    }
    expect(net(payment, '2130') + net(payment, '2131') + net(payment, '2132'), 'the bank is credited the cash paid').toBe(payment.lines.filter((l) => l.accountId === bankId).reduce((t, l) => t + (l.creditPaise ?? 0) - (l.debitPaise ?? 0), 0));
    // The owner approves both; the month shows them posted.
    await approveAll(call, 'vouchers/' + after.setOff.journalVoucherId);
    // The payment carries the challan, as any payment voucher carries its receipt.
    await attach('voucher', after.setOff.paymentVoucherId);
    await approveAll(call, 'vouchers/' + after.setOff.paymentVoucherId);
    expect((await call<Summary>('gst/summary?period=' + period)).setOff).toMatchObject({ journalStatus: 'posted' });
    expect(await call('vouchers/' + after.setOff.paymentVoucherId)).toMatchObject({ status: 'posted' });
  } finally {
    await api.dispose();
  }
});

test("a client's final account takes off the agreed credit, and is signed with its scan", async ({ page, playwright }, info) => {
  const { call, file, api } = await ownerApi(playwright, info);
  try {
    const id = run();
    const today = istToday();
    // Review: at 5% GST, so the final account's GST line is exercised.
    const { project, client, booking } = await bookedHouse(call, id, today, 500);
    // A ₹30,000 credit (flush doors for teak), agreed with the client's signed change in Documents.
    const signedChange = await file({ category: 'client', partyId: client.id, title: 'Fictional signed change: flush doors' });
    const credit = await call<Row>('bookings/' + booking.id + '/credits', { description: 'Flush doors instead of teak (fictional)', amountPaise: 3_000_000 });
    await call('booking-credits/' + credit.id + '/agree', { agreedDocumentId: signedChange });

    await ownerPage(page);
    await page.goto('/bookings/' + booking.id);
    const card = page.getByRole('region', { name: 'Final account' }).or(page.locator('[aria-label="Final account"]')).first();
    await expect(card.getByText('Not measured yet')).toBeVisible();
    await card.getByRole('button', { name: 'Measure' }).click();
    const measure = page.getByRole('dialog');
    await expect(measure.getByLabel('Floor 1 area')).toHaveValue(/^1000(\.0+)?$/);
    await measure.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByText('Draft', { exact: true })).toBeVisible();
    await expect(card.getByText('Less: agreed credits')).toBeVisible();
    await expect(card.getByText('₹30,000.00').or(card.getByText('₹30,000')).first()).toBeVisible();
    const fa = await call<{ current: Record<string, number> }>('bookings/' + booking.id + '/final-account');
    // ₹39,70,000 before GST; 5% GST ₹1,98,500; ₹41,68,500 in all.
    expect(fa.current).toMatchObject({ measuredValuePaise: 400_000_000, creditsPaise: 3_000_000, beforeGstPaise: 397_000_000, gstBps: 500, gstPaise: 19_850_000, totalPaise: 416_850_000, receivedPaise: 0, balancePaise: 416_850_000 });
    await expect(card.getByText('GST at 5%: CA to confirm')).toBeVisible();
    await expect(card.getByText('₹1,98,500.00').or(card.getByText('₹1,98,500')).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('final-account-credit.png'), animations: 'disabled', fullPage: true });

    await card.getByRole('button', { name: 'Mark signed' }).click();
    const sign = page.getByRole('dialog', { name: 'Did both sides sign the final account?' });
    await sign.getByLabel('Scan of the signed final account').setInputFiles(png);
    await sign.getByRole('button', { name: 'Mark signed' }).click();
    await expect(card.getByText('Signed on ' + shown(today))).toBeVisible();
    await expect(card.getByText('Balance due by', { exact: false })).toBeVisible();
    const signed = await call<{ saved: { status: string }; snapshot: Record<string, number> }>('bookings/' + booking.id + '/final-account');
    expect(signed.saved.status).toBe('signed');
    expect(signed.snapshot).toMatchObject({ creditsPaise: 3_000_000, gstPaise: 19_850_000, totalPaise: 416_850_000 });
    expect(project.id).toBeTruthy();
  } finally {
    await api.dispose();
  }
});

test('a project with site cash is not closed: the manager is refused, the owner closes it with a reason', async ({ browser, page, playwright }, info) => {
  const { call, account, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const name = 'Fictional closing site ' + id;
    const project = await call('projects', { code: 'PC-' + id, name, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    await topUp(call, account, project.id, 500_000, today);
    expect((await call<{ items: Array<{ key: string; label: string }> }>('projects/' + project.id + '/close-check')).items).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'site_cash', label: 'Site cash' })]));
    // A plain status change is refused; the manager cannot close with items open.
    expect((await call<{ code: string }>('projects/' + project.id, { status: 'closed' }, 'PATCH', 409)).code).toBe('PROJECT_CLOSE_CHECK');
    const manager = await staff(browser, info, call, 'manager', 'Fictional manager ' + id, [project.id]);
    open.push(manager.close);
    expect(await asUser(manager.page, 'projects/' + project.id + '/close', 'POST', { reason: 'Manager tries to close (fictional)' })).toMatchObject({ status: 409, body: { code: 'PROJECT_HAS_OPEN_ITEMS' } });

    await ownerPage(page);
    await page.goto('/masters');
    await page.getByRole('searchbox', { name: 'Search projects' }).or(page.getByLabel('Search projects')).first().fill(id);
    const row = page.getByRole('row').filter({ hasText: name });
    await row.getByRole('button', { name: 'Close', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Close ' + name + '?' });
    await expect(dialog.getByText('Still open at this project')).toBeVisible();
    await expect(dialog.getByRole('link', { name: /Site cash/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close project' }).click();
    await expect(dialog.getByText('Give a reason of 10 to 300 characters for closing with items open.')).toBeVisible();
    expect(await call<{ status: string }>('projects/' + project.id)).toMatchObject({ status: 'active' });
    await dialog.getByLabel('Reason for closing with these open').fill('Cash written off by the CA (fictional)');
    await page.screenshot({ path: info.outputPath('project-close-reason.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Close project' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await call<{ status: string }>('projects/' + project.id)).status).toBe('closed');
    // Pass 12, 4.8: the Projects tab lists live projects; a closed one shows with Show closed.
    await expect(row).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Show closed' }).check();
    await expect(row.getByRole('button', { name: 'Reopen' })).toBeVisible();
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('a supervisor counts the site cash on a phone, and a shortfall needs a reason', async ({ browser, playwright }, info) => {
  const { call, account, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'CC-' + id, name: 'Fictional count site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    await topUp(call, account, project.id, 845_000, today);
    const sup = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(sup.close);
    expect(sup.page.viewportSize()).toMatchObject({ width: 390 });

    await sup.page.goto('/site-cash');
    await expect(sup.page.getByText('Cash at site', { exact: true })).toBeVisible();
    await sup.page.getByRole('button', { name: 'Count cash' }).click();
    const dialog = sup.page.getByRole('dialog', { name: 'Count the cash' });
    await expect(dialog.getByText('Books say ₹8,450', { exact: false })).toBeVisible();
    await dialog.getByLabel('Cash in the box (₹)').fill('8200');
    await expect(dialog.getByText('Short by ₹250', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: 'Save count' }).click();
    await expect(dialog.getByLabel('Why does it differ?')).toHaveAttribute('aria-invalid', 'true');
    expect((await call<{ rows: unknown[] }>('site-cash/counts?projectId=' + project.id)).rows).toHaveLength(0);
    await dialog.getByLabel('Why does it differ?').fill('Tea bill not yet entered (fictional)');
    await sup.page.screenshot({ path: info.outputPath('cash-count-390.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Save count' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sup.page.getByText('Count saved: ₹8,200', { exact: false }).first()).toBeVisible();

    const counts = await call<{ rows: Array<{ bookPaise: number; countedPaise: number; differencePaise: number; reason: string }> }>('site-cash/counts?projectId=' + project.id);
    expect(counts.rows).toEqual([expect.objectContaining({ bookPaise: 845_000, countedPaise: 820_000, differencePaise: -25_000, reason: 'Tea bill not yet entered (fictional)' })]);
    // A count records; it never posts by itself.
    expect(await call<{ cashHeldPaise: number }>('projects/' + project.id + '/site-cash')).toMatchObject({ cashHeldPaise: 845_000 });
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('Handover readiness opens for the owner, and a supervisor is refused its figures', async ({ browser, page, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const { project, booking } = await bookedHouse(call, id, today);
    const read = await call<{ canAct: boolean; projects: Array<{ projectId: string; houses: Array<{ bookingId: string; openChecks: number; gates: Array<{ id: string }> }> }> }>('dashboard/handover-readiness?projectId=' + project.id);
    expect(read.canAct).toBe(true);
    const house = read.projects[0]!.houses[0]!;
    expect(house.bookingId).toBe(booking.id);
    expect(house.gates.map((g) => g.id)).toEqual(['site_work', 'snags', 'client_money', 'papers', 'handover', 'after_handover']);

    await ownerPage(page);
    await page.goto('/?design=handover-readiness&projectId=' + project.id);
    await expect(page.getByRole('heading', { name: 'Handover readiness', level: 1 })).toBeVisible();
    const block = page.getByRole('region', { name: 'H-101 ' + booking.bookingNo }).or(page.locator(`section[aria-label="H-101 ${booking.bookingNo}"]`)).first();
    await expect(block).toBeVisible();
    await expect(block.getByText(/of 6 checks open|All 6 checks done/)).toBeVisible();
    await expect(page.getByRole('list', { name: 'Checks for H-101' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('handover-readiness-owner.png'), animations: 'disabled', fullPage: true });

    const site = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(site.close);
    expect((await asUser(site.page, 'dashboard/handover-readiness')).status).toBe(403);
    expect((await asUser(site.page, 'dashboard/handover-readiness?projectId=' + project.id)).status).toBe(403);
    await site.page.goto('/?design=handover-readiness');
    await expect(site.page.getByRole('list', { name: 'Checks for H-101' })).toHaveCount(0);
    await expect(site.page.getByRole('heading', { name: 'Handover readiness', level: 1 })).toHaveCount(0);
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('design 10 is picked in Settings and becomes the dashboard', async ({ page, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const before = await call<{ userDesign: string | null }>('dashboard/design');
  try {
    await ownerPage(page);
    await page.goto('/settings');
    const card = page.getByRole('listitem', { name: 'Handover readiness design' });
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByText('Pass 10')).toBeVisible();
    // Every earlier design stays selectable beside it.
    for (const name of ['Classic', 'Collections']) await expect(page.getByRole('listitem', { name: name + ' design' })).toBeVisible();
    await card.getByRole('button', { name: 'Use this design' }).click();
    await expect(page.getByText('Your dashboard is now Handover readiness')).toBeVisible();
    await expect(card.getByRole('button', { name: 'In use' })).toBeDisabled();
    expect(await call('dashboard/design')).toMatchObject({ userDesign: 'handover-readiness', effective: 'handover-readiness' });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Handover readiness', level: 1 })).toBeVisible();
  } finally {
    await call('dashboard/design', { designId: before.userDesign }, 'PUT');
    await api.dispose();
  }
});
