import { expect, test, type Page, type TestInfo } from '@playwright/test';

// Run only against a disposable local ERP database. Each fixture is unique per run.
const base = process.env.E2E_BASE_URL ?? '';
test.skip(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(base), 'Finance workflows require the local disposable ERP.');
const run = Date.now().toString(36).toUpperCase();
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
test.use({ actionTimeout: 15_000 });

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

async function api(page: Page, path: string, data?: unknown, method: 'POST' | 'PUT' = 'POST') {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const response = data === undefined
    ? await page.request.get(path, { headers: { authorization: `Bearer ${token}` } })
    : await page.request.fetch(path, { method, data, headers: { authorization: `Bearer ${token}` } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function selectContaining(page: Page, label: string, text: string) {
  const select = page.getByRole('combobox', { name: label, exact: true });
  const option = select.locator('option:not([value=""])').filter({ hasText: text }).first();
  await expect(option).toBeAttached();
  const value = await option.getAttribute('value');
  await select.selectOption(value!);
}

async function approveOwn(page: Page) {
  for (const action of ['Submit', 'Verify', 'Approve']) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await expect(page.getByRole('button', { name: action, exact: true })).toBeHidden();
  }
}

async function capture(page: Page, info: TestInfo, name: string) {
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true });
  while (await dismiss.count()) await dismiss.first().click();
  await page.screenshot({ path: info.outputPath(name), fullPage: true });
}

test('finance invoice, receipt, books, GST and bank statement workflows', async ({ page }, testInfo) => {
  await login(page);
  const project = await api(page, '/api/projects', { code: `FIN-${run}`.slice(0, 20), name: `Finance site ${run}`, type: 'turnkey', stateCode: '23', siteAddress: 'Bhopal' });
  const client = await api(page, '/api/parties', { type: 'client', name: `Finance buyer ${run}`, stateCode: '23', address: 'Arera Colony, Bhopal' });

  await page.goto('/invoices/new');
  await selectContaining(page, 'Client', client.name);
  await selectContaining(page, 'Project', project.code);
  await page.getByLabel('Line 1 description').fill('Stage payment for construction');
  await page.getByLabel('Line 1 taxable value').fill('10000');
  await page.getByLabel('Line 1 GST rate').selectOption('0');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sales invoice (draft)' })).toBeVisible();
  await approveOwn(page);
  const invoiceUrl = page.url();
  await expect(page.getByRole('heading', { name: /^Sales invoice SI\// })).toBeVisible();
  await page.getByRole('link', { name: /Print/ }).click();
  const settings = await api(page, '/api/settings');
  const gstin = settings.find((s: { key: string }) => s.key === 'company.gstin')?.value;
  await expect(page.getByText(gstin ? 'Tax Invoice' : 'Bill of Supply', { exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Invoice' })).toContainText('₹10,000.00');
  await capture(page, testInfo, 'invoice.png');

  await page.goto('/vouchers?new=receipt');
  const receipt = page.getByRole('dialog', { name: 'New receipt voucher' });
  await expect(receipt).toBeVisible();
  await selectContaining(page, 'Received into', 'Cash');
  await selectContaining(page, 'Party', client.name);
  await receipt.getByRole('textbox', { name: 'Amount', exact: true }).fill('10000');
  await page.getByLabel('Narration', { exact: true }).fill(`Customer stage receipt ${run}`);
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Receipt voucher (draft)' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByRole('img', { name: 'receipt.png' })).toBeVisible();
  await approveOwn(page);
  await page.goto('/reports?tab=trial');
  await expect(page.getByRole('status').filter({ hasText: 'Balanced' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Sundry Debtors', exact: true })).toBeVisible();
  await capture(page, testInfo, 'trial-balance.png');
  for (const tab of ['daybook', 'ledger', 'cashbank', 'project', 'gst']) {
    const loaded = page.waitForResponse((r) => r.url().includes('/api/reports/') && r.request().method() === 'GET');
    await page.goto(`/reports?tab=${tab}`);
    await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
    if (tab === 'ledger') await selectContaining(page, 'Account', 'Sundry Debtors');
    if (tab === 'cashbank') await selectContaining(page, 'Account', 'Cash');
    expect((await loaded).ok()).toBeTruthy();
    await expect(page.getByRole('alert')).toHaveCount(0);
  }

  await page.goto('/gst?period=2026-12');
  await page.getByRole('button', { name: 'Import GSTR-2B', exact: true }).first().click();
  const gst = page.getByRole('dialog', { name: 'Import GSTR-2B' });
  const content = JSON.stringify({ data: { gstin: gstin || '23AAAFA1234B1Z9', rtnprd: '122026', docdata: { b2b: [{ ctin: '23ABCDE1234F1Z5', trdnm: `Supplier ${run}`, inv: [{ inum: `GST-${run}`, typ: 'R', dt: '12-12-2026', val: 1180, pos: '23', rev: 'N', itcavl: 'Y', items: [{ num: 1, rt: 18, txval: 1000, cgst: 90, sgst: 90, igst: 0, cess: 0 }] }] }] } } });
  await gst.getByLabel('GSTR-2B file').setInputFiles({ name: 'gstr2b.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await gst.getByRole('button', { name: 'Import and reconcile' }).click();
  await expect(gst).toBeHidden();
  await expect(page.getByText(`GST-${run}`, { exact: true })).toBeVisible();
  const item = page.getByRole('row').filter({ hasText: `GST-${run}` });
  await item.getByRole('button', { name: 'Accept', exact: true }).click();
  const accept = page.getByRole('dialog', { name: 'Accept this difference' });
  await expect(accept.getByRole('button', { name: 'Accept this difference', exact: true })).toBeDisabled();
  await accept.getByRole('textbox', { name: 'Note' }).fill('Imported supplier invoice checked against local test records');
  await accept.getByRole('button', { name: 'Accept this difference', exact: true }).click();
  await expect(accept).toBeHidden();
  await expect(page.getByText(`GST-${run}`, { exact: true })).toBeHidden();
  const outward = page.waitForResponse((r) => r.url().includes('/api/gst/gstr1'));
  await page.getByRole('tab', { name: 'Outward supplies (GSTR-1)' }).click();
  expect((await outward).ok()).toBeTruthy();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const advances = page.waitForResponse((r) => r.url().includes('/api/gst/advances'));
  await page.getByRole('tab', { name: 'Advances', exact: true }).click();
  expect((await advances).ok()).toBeTruthy();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await capture(page, testInfo, 'gst.png');

  const accounts = await api(page, '/api/accounts');
  const bankGroup = accounts.find((a: { code: string }) => a.code === '1120');
  const bankAccount = await api(page, '/api/accounts', { code: String(800000 + Math.floor(Math.random() * 99999)), name: `Finance bank ${run}`, parentId: bankGroup.id, isCashBank: true });
  await page.goto(`/bank-reco?accountId=${bankAccount.id}`);
  await expect(page.getByRole('heading', { name: 'Bank reconciliation', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import statement', exact: true }).click();
  const bank = page.getByRole('dialog', { name: 'Import bank statement' });
  await bank.getByLabel('Statement file').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(`Date,Narration,Withdrawal,Deposit,Balance\n12/12/2026,Finance deposit ${run},,10000,10000\n`) });
  await bank.getByRole('combobox', { name: 'Date', exact: true }).selectOption('Date');
  await bank.getByRole('combobox', { name: 'Narration', exact: true }).selectOption('Narration');
  await bank.getByRole('combobox', { name: 'Deposit (credit)' }).selectOption('Deposit');
  await bank.getByRole('combobox', { name: 'Balance', exact: true }).selectOption('Balance');
  await bank.getByRole('button', { name: /^Import \d+ line/ }).click();
  await expect(bank).toBeHidden();
  await expect(page.getByText(`Finance deposit ${run}`, { exact: true })).toBeVisible();
  await capture(page, testInfo, 'bank.png');
  await page.goto(invoiceUrl);
  await expect(page.getByRole('heading', { name: /^Sales invoice SI\// })).toBeVisible();
});

test('development unit booking, channel partner commission and JV land workflows', async ({ page }, testInfo) => {
  await login(page);
  const project = await api(page, '/api/projects', { code: `DEV-${run}`.slice(0, 20), name: `Development ${run}`, type: 'development', stateCode: '23', siteAddress: 'Bhopal' });
  // Pass 11, 2.5: units on a development project are booked once it has a RERA number.
  await api(page, `/api/projects/${project.id}/rera`, { reraNo: `P-BPL-${run}`, reraAccountId: null }, 'PUT');
  await page.goto('/channel-partners');
  await page.getByRole('button', { name: 'New partner', exact: true }).click();
  const partner = page.getByRole('dialog', { name: 'New channel partner' });
  const partnerName = `Finance partner ${run}`;
  await partner.getByRole('textbox', { name: 'Name', exact: true }).fill(partnerName);
  await partner.getByRole('textbox', { name: 'Phone', exact: true }).fill(`98${Date.now().toString().slice(-8)}`);
  await partner.getByLabel('PAN', { exact: true }).fill('ABCDE1234F');
  await partner.getByRole('button', { name: 'Add partner', exact: true }).click();
  await expect(partner).toBeHidden();
  await expect(page.getByRole('heading', { name: partnerName })).toBeVisible();
  const partnerUrl = page.url();
  await page.locator('input[type=file]').setInputFiles({ name: 'kyc.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByRole('img', { name: 'kyc.png' })).toBeVisible();
  await page.getByRole('button', { name: 'Verify KYC', exact: true }).click();
  await expect(page.getByText('KYC verified', { exact: true }).first()).toBeVisible();
  await page.goto(`/units?projectId=${project.id}`);
  await page.getByRole('button', { name: 'Add unit', exact: true }).click();
  const unit = page.getByRole('dialog', { name: 'Add a unit' });
  await unit.getByRole('textbox', { name: 'Unit number', exact: true }).fill('F-101');
  await unit.getByRole('combobox', { name: 'Type', exact: true }).fill('2BHK');
  await unit.getByRole('textbox', { name: 'Saleable area (sq ft)', exact: true }).fill('1000');
  await unit.getByRole('textbox', { name: 'Rate per sq ft (₹)', exact: true }).fill('4000');
  await unit.getByRole('button', { name: 'Add unit', exact: true }).click();
  await expect(unit).toBeHidden();
  await page.getByRole('button', { name: /F-101/ }).click();
  await page.getByRole('button', { name: 'Book this unit' }).click();
  const book = page.getByRole('dialog', { name: 'Book unit F-101' });
  await book.getByRole('textbox', { name: 'Name as on the agreement', exact: true }).fill(`Unit buyer ${run}`);
  await book.getByRole('combobox', { name: 'Channel partner', exact: true }).selectOption({ label: partnerName });
  await book.getByRole('button', { name: 'Pre-book unit', exact: true }).click();
  await expect(book).toBeHidden();
  await page.getByRole('button', { name: 'Execute agreement', exact: true }).click();
  const agreement = page.getByRole('dialog', { name: 'Execute the agreement?' });
  await agreement.getByRole('button', { name: 'Execute agreement', exact: true }).click();
  await expect(agreement).toBeHidden();
  await capture(page, testInfo, 'booking.png');
  await page.goto(partnerUrl);
  const commissions = page.getByRole('table', { name: 'Commissions' });
  await commissions.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(commissions.getByText('Approved, unpaid', { exact: true })).toBeVisible();
  await commissions.getByRole('button', { name: 'Pay', exact: true }).click();
  const pay = page.getByRole('dialog', { name: /^Pay / });
  await selectContaining(page, 'Pay from', 'Cash');
  await pay.getByRole('button', { name: 'Create payment', exact: true }).click();
  await expect(pay).toBeHidden();
  await expect(commissions.getByRole('link', { name: /Payment voucher/ })).toBeVisible();
  await commissions.getByRole('link', { name: /Payment voucher/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment voucher (draft)' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'commission-payment.png', mimeType: 'image/png', buffer: photo });
  await expect(page.getByRole('img', { name: 'commission-payment.png' })).toBeVisible();
  await approveOwn(page);
  await page.goto(partnerUrl);
  await page.getByRole('tab', { name: /^Paid/ }).click();
  const paid = page.getByRole('table', { name: 'Commissions' }).getByText('Paid', { exact: true });
  await expect(paid).toBeVisible();
  await paid.scrollIntoViewIfNeeded();
  await capture(page, testInfo, 'commission.png');

  await page.goto('/jv');
  await page.getByRole('button', { name: 'New parcel', exact: true }).click();
  const parcel = page.getByRole('dialog', { name: 'New JV parcel' });
  const parcelName = `Finance parcel ${run}`;
  await parcel.getByRole('textbox', { name: 'Parcel name', exact: true }).fill(parcelName);
  await parcel.getByRole('textbox', { name: 'Village', exact: true }).fill('Kolar');
  await parcel.getByRole('textbox', { name: 'District', exact: true }).fill('Bhopal');
  await parcel.getByRole('textbox', { name: 'Khasra numbers', exact: true }).fill('101/2');
  await parcel.getByRole('textbox', { name: 'Area (sq ft)', exact: true }).fill('43560');
  await parcel.getByLabel('Landowner 1', { exact: true }).fill(`Landowner ${run}`);
  await parcel.getByRole('combobox', { name: 'Development project', exact: true }).selectOption(project.id);
  await parcel.getByRole('textbox', { name: 'Refundable deposit agreed', exact: true }).fill('10000');
  await parcel.getByRole('button', { name: 'Suggest a schedule', exact: true }).click();
  await parcel.getByRole('button', { name: 'Create parcel', exact: true }).click();
  await expect(parcel).toBeHidden();
  await expect(page.getByRole('heading', { name: parcelName })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay', exact: true })).toBeDisabled();
  await expect(page.getByText('Waiting on sign-off:', { exact: true })).toBeVisible();
  await capture(page, testInfo, 'jv.png');
});
