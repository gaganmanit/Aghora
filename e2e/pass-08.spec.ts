import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page, type TestInfo } from '@playwright/test';

/**
 * Pass 8 browser checks on fictional records in an isolated local ERP: pay a bill from its page,
 * a client extra from "Client agreed" to its demand, site cash from the supervisor to the
 * accountant (review I-1), the Month close lock with a document open, and a drawing revision
 * marked "Seen on site".
 */
test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.beforeEach(({ baseURL }) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Pass 8 checks require an isolated local ERP.');
});

type Row = { id: string };
type Call = <T = Row>(path: string, data?: unknown, method?: string, expected?: number) => Promise<T>;
const png = {
  name: 'fictional-slip.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const pdf = (text: string) => {
  const body = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n% ${text}\n`;
  const xref = body.length;
  return Buffer.from(`${body}xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
};
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const run = () => Date.now().toString(36).toUpperCase() + randomUUID().slice(0, 3).toUpperCase();
/** "₹5,000", as the site screens show whole rupees. */
const whole = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN');
const rupees = (paise: number) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The owner's API, signed in through the same origin as the browser. */
async function ownerApi(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }, info: TestInfo) {
  const baseURL = info.project.use.baseURL;
  const anon = await playwright.request.newContext({ baseURL });
  const login = await anon.post('/api/auth/login', {
    data: { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123', device: 'Pass 8 browser checks' },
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
  const accounts = await call<{ id: string; code: string }[]>('accounts');
  const account = (code: string) => accounts.find((a) => a.code === code)!.id;
  return { api, call, attach, account };
}

/** A fictional user of `role`, on `projectIds`, and a browser signed in as them. */
async function staff(browser: Browser, info: TestInfo, call: Call, role: string, name: string, projectIds: string[] = []) {
  const phone = '97' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const password = 'fictional-pass8-' + role;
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

/** A POST made by the user signed in on `page`. */
const asUser = (page: Page, path: string) =>
  page.evaluate(async (p) => {
    const token = JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string;
    const r = await fetch('/api/' + p, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: '{}' });
    return { status: r.status, body: await r.json() };
  }, path);

const approveAll = async (call: Call, path: string) => {
  for (const step of ['submit', 'verify', 'approve']) await call(path + '/' + step, {});
};

test('a supplier bill is paid from its own page, and shows Paid once the payment is approved', async ({ page, playwright }, info) => {
  const { call, attach, account, api } = await ownerApi(playwright, info);
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'PB-' + id, name: 'Fictional pay site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const vendor = await call('parties', { type: 'vendor', name: 'Fictional supplier ' + id, stateCode: '23' });
    const billNo = 'PB/' + id;
    const bill = await call('purchase-bills', {
      partyId: vendor.id, projectId: project.id, billNo, billDate: today, placeOfSupply: '23',
      lines: [{ description: 'Fictional sand', accountId: account('5100'), qty: '1', unit: 'lot', ratePaise: 3_400_000, gstBps: 0 }],
    });
    await attach('purchase_bill', bill.id);
    await approveAll(call, 'purchase-bills/' + bill.id);

    await ownerPage(page);
    await page.goto('/bills/' + bill.id);
    await expect(page.getByText('Unpaid', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Pay', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Pay bill ' + billNo });
    await expect(dialog.getByText('Can be paid now')).toBeVisible();
    await expect(dialog.getByText(rupees(3_400_000)).first()).toBeVisible();
    const payFrom = dialog.getByLabel('Pay from');
    await payFrom.selectOption((await payFrom.locator('option').filter({ hasText: /^1110 / }).first().getAttribute('value'))!);
    await page.screenshot({ path: info.outputPath('pay-bill-dialog.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Make payment voucher' }).click();
    await expect(page).toHaveURL(/\/vouchers\/[0-9a-f-]{36}$/);
    const voucherId = new URL(page.url()).pathname.split('/').pop()!;
    expect(await call('vouchers/' + voucherId)).toMatchObject({ type: 'payment', status: 'draft', payableKind: 'purchase_bill', payableId: bill.id, amountPaise: 3_400_000 });

    // The draft waits: the bill offers nothing more to pay, and cannot be cancelled under it (M-1, M-2).
    await page.goto('/bills/' + bill.id);
    await expect(page.getByText(rupees(3_400_000) + ' waiting', { exact: false }).or(page.getByText('Unpaid', { exact: true })).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
    expect(await call('purchase-bills/' + bill.id + '/payable')).toMatchObject({ payNowPaise: 0, waitingPaise: 3_400_000 });
    expect((await call<{ code: string }>('purchase-bills/' + bill.id + '/cancel', { comment: 'Fictional check' }, 'POST', 409)).code).toBe('BILL_PAYMENT_WAITING');

    await attach('voucher', voucherId);
    await approveAll(call, 'vouchers/' + voucherId);
    await page.reload();
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('pay-bill-paid.png'), animations: 'disabled' });
  } finally {
    await api.dispose();
  }
});

test('a client extra is demanded only after "Client agreed" with the reply filed', async ({ page, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'EX-' + id, name: 'Fictional towers ' + id, type: 'development', siteAddress: 'Bhopal', stateCode: '23' });
    // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
    await call('projects/' + project.id + '/rera', { reraNo: 'P-BPL-' + id, reraAccountId: null }, 'PUT');
    await call('units/bulk', { projectId: project.id, units: [{ unitNo: 'E-101', unitType: '2BHK', areaSqft: '1000', ratePaise: 400000 }] });
    const [unit] = await call<Row[]>('units?projectId=' + project.id);
    const booking = await call<Row & { bookingNo: string }>('bookings', {
      unitId: unit!.id, client: { name: 'Fictional buyer ' + id }, bookingDate: today, agreementValuePaise: 400_000_000, gstBps: 500,
      stages: [{ name: 'On booking', bps: 1000 }, { name: 'On handover', bps: 9000 }],
    });
    expect(await call('bookings/' + booking.id + '/agreement', { agreementDate: today })).toMatchObject({ stage: 'booked' });

    await ownerPage(page);
    await page.goto('/bookings/' + booking.id);
    const extras = page.getByRole('region', { name: 'Client extras' });
    await extras.getByRole('button', { name: 'Add extra' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add an extra' });
    await dialog.getByLabel('What is the extra work?').fill('Puja room in teak ' + id);
    await dialog.getByLabel('Amount before GST').fill('85000');
    await dialog.getByRole('button', { name: 'Add extra' }).click();
    await expect(extras.getByText('Puja room in teak ' + id)).toBeVisible();
    // Not agreed: no demand can be raised, and the API refuses one too.
    await expect(extras.getByRole('button', { name: 'Raise demand' })).toHaveCount(0);
    await expect(extras.getByRole('link', { name: /Send to client on WhatsApp/ })).toHaveAttribute('href', /^https:\/\/wa\.me\//);
    const detail = await call<{ extras: { id: string; status: string }[] }>('bookings/' + booking.id);
    const extraId = detail.extras[0]!.id;
    expect((await call<{ code: string }>('booking-extras/' + extraId + '/demand', { invoiceDate: today }, 'POST', 409)).code).toBe('EXTRA_NOT_AGREED');

    await extras.getByRole('button', { name: 'Client agreed' }).click();
    dialog = page.getByRole('dialog', { name: 'Did the client agree to extra 1?' });
    const record = dialog.getByRole('button', { name: 'Record agreement' });
    await dialog.getByLabel('How did the client agree?').fill('Replied YES on WhatsApp');
    await expect(record).toBeDisabled();
    await dialog.getByLabel("Screenshot of the client's reply").setInputFiles(png);
    // Pass 12, 3.2: the project has a RERA number, so the agreement also says whether the plan changes.
    await expect(record).toBeDisabled();
    await dialog.getByRole('radiogroup', { name: 'Does this change the sanctioned plan or specification?' }).getByRole('radio', { name: 'No' }).click();
    await record.click();
    await expect(extras.getByRole('button', { name: 'Raise demand' })).toBeVisible();
    await extras.getByRole('button', { name: 'Raise demand' }).click();
    dialog = page.getByRole('dialog', { name: 'Raise the demand for extra 1' });
    await dialog.getByRole('button', { name: 'Create demand' }).click();
    const invoice = extras.getByRole('link', { name: /Draft invoice|^SI/ });
    await expect(invoice).toBeVisible();
    await page.screenshot({ path: info.outputPath('client-extra-demanded.png'), animations: 'disabled' });
    const after = await call<{ extras: { status: string; invoiceId: string; agreedDocumentId: string | null }[] }>('bookings/' + booking.id);
    expect(after.extras[0]).toMatchObject({ status: 'agreed', invoiceId: expect.any(String) });
    const inv = await call<{ status: string; lines: { description: string; taxablePaise: number }[] }>('sales-invoices/' + after.extras[0]!.invoiceId);
    expect(inv).toMatchObject({ status: 'draft', lines: [{ description: 'Extra 1: Puja room in teak ' + id, taxablePaise: 8_500_000 }] });
    await invoice.click();
    await expect(page).toHaveURL(new RegExp('/invoices/' + after.extras[0]!.invoiceId + '$'));
  } finally {
    await api.dispose();
  }
});

test('site cash: a tagged top-up shows at the site, and a spend goes supervisor → manager → accountant (I-1)', async ({ browser, playwright }, info) => {
  const { call, account, api } = await ownerApi(playwright, info);
  const open: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const today = istToday();
    const project = await call('projects', { code: 'SC-' + id, name: 'Fictional site cash ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    // Review I-1: a top-up with no site is refused in plain words.
    const refused = await call<{ code: string; message: string }>('vouchers', {
      type: 'contra', date: today, narration: 'Fictional untagged top-up',
      lines: [{ accountId: account('1160'), debitPaise: 500_000 }, { accountId: account('1110'), creditPaise: 500_000 }],
    }, 'POST', 422);
    expect(refused).toMatchObject({ code: 'SITE_CASH_NEEDS_SITE', message: expect.stringContaining('Choose the site') });

    const office = await staff(browser, info, call, 'accountant', 'Fictional accountant ' + id);
    open.push(office.close);
    // The contra form asks for the site once site cash is chosen.
    await office.page.goto('/vouchers?new=contra');
    const option = async (label: string, code: string) => (await office.page.getByRole('combobox', { name: label }).locator('option').filter({ hasText: new RegExp('^' + code + ' ') }).first().getAttribute('value'))!;
    await office.page.getByRole('combobox', { name: 'From (cash or bank)' }).selectOption(await option('From (cash or bank)', '1110'));
    await office.page.getByRole('combobox', { name: 'To (cash or bank)' }).selectOption(await option('To (cash or bank)', '1160'));
    const site = office.page.getByRole('combobox', { name: 'Site', exact: true });
    await expect(site).toBeVisible();
    await office.page.getByLabel('Amount').fill('5000');
    await office.page.getByLabel('Narration').fill('Fictional top-up for ' + id);
    await office.page.getByRole('button', { name: 'Save draft' }).click();
    await expect(office.page.getByText('Choose the site this cash is for')).toBeVisible();
    await site.selectOption(project.id);
    await office.page.getByRole('button', { name: 'Save draft' }).click();
    await expect(office.page).toHaveURL(/\/vouchers\/[0-9a-f-]{36}$/);
    const contraId = new URL(office.page.url()).pathname.split('/').pop()!;
    expect(await call('vouchers/' + contraId)).toMatchObject({ type: 'contra', lines: expect.arrayContaining([expect.objectContaining({ accountId: account('1160'), projectId: project.id, debitPaise: 500_000 })]) });
    // The maker sends it; the owner checks and approves it.
    expect(await asUser(office.page, 'vouchers/' + contraId + '/submit')).toMatchObject({ status: 200 });
    for (const step of ['verify', 'approve']) await call('vouchers/' + contraId + '/' + step, {});

    const sup = await staff(browser, info, call, 'supervisor', 'Fictional supervisor ' + id, [project.id]);
    open.push(sup.close);
    await sup.page.goto('/site-cash');
    await expect(sup.page.getByText('Cash at site', { exact: true })).toBeVisible();
    await expect(sup.page.getByText(whole(500_000), { exact: true })).toBeVisible();
    await expect(sup.page.getByText('Site cash not assigned to a site', { exact: false })).toHaveCount(0);
    for (const jargon of [/\bDr\b/, /\bCr\b/, /imprest/i]) expect(await sup.page.locator('main').innerText()).not.toMatch(jargon);
    await sup.page.screenshot({ path: info.outputPath('site-cash-supervisor-390.png'), animations: 'disabled' });

    await sup.page.getByRole('link', { name: 'Pay from site cash' }).click();
    await expect(sup.page.getByText('Cash at site: ' + whole(500_000))).toBeVisible();
    const head = sup.page.getByLabel('What for');
    await expect(head.locator('option')).not.toHaveCount(1);
    await head.selectOption({ index: 1 });
    await sup.page.getByLabel('Amount').fill('1200');
    await sup.page.locator('input[type="file"]').first().setInputFiles(png);
    await sup.page.getByRole('button', { name: 'Send for approval' }).click();
    await expect(sup.page).toHaveURL(/\/site-cash\/[0-9a-f-]{36}$/);
    const entryId = new URL(sup.page.url()).pathname.split('/').pop()!;

    const manager = await staff(browser, info, call, 'manager', 'Fictional manager ' + id, [project.id]);
    open.push(manager.close);
    await manager.page.goto('/site-cash/' + entryId);
    await manager.page.getByRole('button', { name: 'Checked', exact: true }).click();
    const confirmCheck = manager.page.getByRole('dialog');
    if (await confirmCheck.isVisible().catch(() => false)) await confirmCheck.getByRole('button', { name: 'Checked', exact: true }).click();
    await expect.poll(async () => (await call<{ status: string }>('site-cash/' + entryId)).status).toBe('verified');

    await office.page.goto('/site-cash/' + entryId);
    await office.page.getByRole('button', { name: 'Approve and post' }).click();
    const confirmPost = office.page.getByRole('dialog');
    if (await confirmPost.isVisible().catch(() => false)) await confirmPost.getByRole('button', { name: 'Approve and post' }).click();
    await expect(office.page.getByText(/^SC\/\d{2}-\d{2}\/\d{5}$/).first()).toBeVisible();

    await sup.page.goto('/site-cash');
    await expect(sup.page.getByText(whole(380_000), { exact: true })).toBeVisible();
    expect(await call<{ cashHeldPaise: number }>('projects/' + project.id + '/site-cash')).toMatchObject({ cashHeldPaise: 380_000 });
    await sup.page.screenshot({ path: info.outputPath('site-cash-after-spend-390.png'), animations: 'disabled' });
  } finally {
    for (const close of open) await close();
    await api.dispose();
  }
});

test('Month close: the accountant cannot lock a month with a document open; the owner can', async ({ browser, page, playwright }, info) => {
  const { call, account, api } = await ownerApi(playwright, info);
  const month = '2021-05';
  const name = 'May 2021';
  const close: Array<() => Promise<void>> = [];
  let draftId: string | null = null;
  try {
    const locked = await call<{ month: string }[]>('periods');
    if (locked.some((p) => p.month === month)) await call('periods/' + month + '/unlock', {});
    const id = run();
    const project = await call('projects', { code: 'MC-' + id, name: 'Fictional close site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const journal = (narration: string) => call('vouchers', {
      type: 'journal', date: month + '-10', narration,
      lines: [{ accountId: account('5100'), projectId: project.id, debitPaise: 100_000 }, { accountId: account('4200'), creditPaise: 100_000 }],
    });
    await approveAll(call, 'vouchers/' + (await journal('Fictional posted entry ' + id)).id);
    draftId = (await journal('Fictional open entry ' + id)).id;

    const acct = await staff(browser, info, call, 'accountant', 'Fictional accountant ' + id);
    close.push(acct.close);
    await acct.page.goto('/?design=month-close&month=' + month);
    await expect(acct.page.getByText(/The owner locks a month with open documents/)).toBeVisible();
    await expect(acct.page.getByRole('button', { name: 'Lock ' + name })).toHaveCount(0);
    await acct.page.screenshot({ path: info.outputPath('month-close-accountant.png'), animations: 'disabled' });
    expect(await asUser(acct.page, 'periods/' + month + '/lock')).toMatchObject({ status: 409, body: { code: 'OPEN_DOCUMENTS_OWNER_LOCKS' } });

    await ownerPage(page);
    await page.goto('/?design=month-close&month=' + month);
    await page.getByRole('button', { name: 'Lock ' + name }).click();
    const dialog = page.getByRole('dialog', { name: 'Lock ' + name + '?' });
    await expect(dialog.getByText('Fictional open entry ' + id, { exact: false })).toBeVisible();
    const lock = dialog.getByRole('button', { name: 'Lock ' + name });
    await expect(lock).toBeDisabled();
    await dialog.getByLabel('As the owner, I lock the month with these documents open').check();
    await page.screenshot({ path: info.outputPath('month-close-owner-confirm.png'), animations: 'disabled' });
    await lock.click();
    await expect(page.getByRole('status').filter({ hasText: /Locked on/ })).toBeVisible();
    expect((await call<{ month: string }[]>('periods')).map((p) => p.month)).toContain(month);
    // The open document can no longer be posted with a date in the locked month.
    await call('vouchers/' + draftId + '/submit', {});
    await call('vouchers/' + draftId + '/verify', {});
    const blocked = await call<{ code: string }>('vouchers/' + draftId + '/approve', {}, 'POST', 422);
    expect(blocked.code).toBe('PERIOD_LOCKED');
  } finally {
    for (const c of close) await c();
    await call('periods/' + month + '/unlock', {}).catch(() => undefined);
    if (draftId) {
      const v = await call<{ status: string }>('vouchers/' + draftId);
      if (v.status !== 'posted') await call('vouchers/' + draftId + '/reject', { comment: 'Fictional check over' }).catch(() => undefined);
      await call('vouchers/' + draftId + '/discard', {}).catch(() => undefined);
    }
    await api.dispose();
  }
});

test('a drawing revision sent to site is marked "Seen on site" by the supervisor', async ({ browser, page, playwright }, info) => {
  const { call, api } = await ownerApi(playwright, info);
  const close: Array<() => Promise<void>> = [];
  try {
    const id = run();
    const project = await call('projects', { code: 'DW-' + id, name: 'Fictional drawing site ' + id, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' });
    const title = 'Fictional ground floor plan ' + id;
    const created = await api.post('/api/dms/documents', {
      multipart: { meta: JSON.stringify({ title, category: 'project', projectId: project.id }), file: { name: 'plan-r1.pdf', mimeType: 'application/pdf', buffer: pdf('R1 ' + id) } },
    });
    expect(created.status(), await created.text()).toBe(201);
    const docId = (await created.json()).id as string;
    const supervisorName = 'Fictional supervisor ' + id;
    const sup = await staff(browser, info, call, 'supervisor', supervisorName, [project.id]);
    close.push(sup.close);

    await ownerPage(page);
    await page.goto('/documents?doc=' + docId);
    const docDialog = page.getByRole('dialog');
    const sendToSite = docDialog.getByLabel('Send new versions to the site');
    await sendToSite.click();
    await expect(sendToSite).toBeChecked();
    await expect(docDialog.getByText(/New versions of this document go to the site/)).toBeVisible();
    await docDialog.getByLabel('New version file').setInputFiles({ name: 'plan-r2.pdf', mimeType: 'application/pdf', buffer: pdf('R2 ' + id) });
    await docDialog.getByLabel('Version note').fill('Staircase moved 300 mm');
    await docDialog.getByRole('button', { name: 'Add version 2' }).click();
    await expect.poll(async () => (await call<{ currentVersion: number }>('dms/documents/' + docId)).currentVersion).toBe(2);

    await sup.page.goto('/documents?doc=' + docId);
    const seen = sup.page.getByRole('button', { name: 'Seen on site: version 2' });
    await expect(seen).toBeVisible();
    await sup.page.screenshot({ path: info.outputPath('drawing-seen-on-site-390.png'), animations: 'disabled' });
    await seen.click();
    await expect(sup.page.getByText('You marked version 2 seen.')).toBeVisible();

    await page.reload();
    const site = page.getByRole('region', { name: 'On site' });
    await expect(site.getByText('Seen version 2 on site')).toBeVisible();
    await expect(site.getByText(supervisorName)).toBeVisible();
    await page.screenshot({ path: info.outputPath('drawing-seen-office.png'), animations: 'disabled' });
  } finally {
    for (const c of close) await c();
    await api.dispose();
  }
});
