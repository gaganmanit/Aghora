import { expect, test, type Locator, type Page } from '@playwright/test';

// Creates its own disposable stock through the purchase API. Mutations are restricted to localhost.
const base = process.env.E2E_BASE_URL ?? '';
test.skip(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(base), 'Requires the isolated local ERP.');
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 15_000 });
let page: Page;
interface Balance { projectId: string; projectCode: string; itemId: string; itemName: string; itemCode: string; qty: string; avgCostPaise: number; valuePaise: number }
let source: Balance;
const run = Date.now().toString(36).toUpperCase();
const destination = { code: `FX-${run}`, name: `Transfer receiving site ${run}` };
async function choose(label: string, text: string, scope: Page | Locator = page) {
  const select = scope.getByRole('combobox', { name: label, exact: true });
  const option = select.locator('option', { hasText: text }).first();
  await expect(option).toBeAttached();
  await select.selectOption((await option.getAttribute('value'))!);
}
async function get<T>(path: string): Promise<T> {
  return page.evaluate(async p => {
    const session = JSON.parse(localStorage.getItem('aghora.session')!);
    const response = await fetch(p, { headers: { authorization: `Bearer ${session.accessToken}` } });
    if (!response.ok) throw new Error(`Fixture read failed ${response.status}`);
    return response.json();
  }, path);
}
async function post<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  return page.evaluate(async ({ p, input }) => {
    const session = JSON.parse(localStorage.getItem('aghora.session')!);
    const response = await fetch(p, { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const result = await response.json();
    if (!response.ok) throw new Error(`Fixture setup ${p} failed ${response.status}: ${result.message}`);
    return result;
  }, { p: path, input: body });
}
async function uploadPhoto(docType: string, docId: string) {
  await page.evaluate(async ({ type, id }) => {
    const session = JSON.parse(localStorage.getItem('aghora.session')!);
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const form = new FormData();
    form.append('docType', type);
    form.append('docId', id);
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'local-fixture.png');
    const response = await fetch('/api/files', { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}` }, body: form });
    if (!response.ok) throw new Error(`Fixture photo failed ${response.status}`);
  }, { type: docType, id: docId });
}
async function verifyStock(projectCode: string, qty: string, value: string) {
  await page.goto('/stock');
  await choose('Site', projectCode);
  await page.getByRole('searchbox', { name: 'Search stock', exact: true }).fill(source.itemName);
  const row = page.getByRole('row').filter({ hasText: source.itemName });
  await expect(row).toContainText(`${qty} bag`);
  await expect(row).toContainText(value);
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const project = await post<{ id: string }>('/api/projects', { code: `FXS-${run}`, name: `Follow-up source ${run}`, type: 'turnkey', siteAddress: 'Disposable source site, Bhopal', stateCode: '23' });
  const item = await post<{ id: string }>('/api/items', { code: `FXC-${run}`, name: `Follow-up cement ${run}`, category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 0 });
  const vendor = await post<{ id: string }>('/api/parties', { type: 'vendor', name: `Follow-up supplier ${run}`, stateCode: '23' });
  const visit = await post<{ id: string }>(`/api/vendors/${vendor.id}/verifications`, { outcome: 'verified', lat: 23.2599, lng: 77.4126, note: 'Disposable local fixture verification' });
  await uploadPhoto('vendor_verification', visit.id);
  await post(`/api/vendor-verifications/${visit.id}/record`, {});
  await post('/api/vendor-items', { vendorId: vendor.id, itemId: item.id, ratePaise: 40000, gstBps: 0, preferredRank: 1, validFrom: today });
  const order = await post<{ id: string; lines: { id: string }[] }>('/api/purchase-orders', { vendorId: vendor.id, projectId: project.id, poDate: today, lines: [{ itemId: item.id, qty: '25', ratePaise: 40000, gstBps: 0 }] });
  for (const action of ['submit', 'verify', 'approve']) await post(`/api/purchase-orders/${order.id}/${action}`, {});
  const issued = await get<{ lines: { id: string }[] }>(`/api/purchase-orders/${order.id}`);
  const delivery = await post<{ id: string }>('/api/grns', { purchaseOrderId: order.id, grnDate: today, challanNo: `FX-${run}`, lines: [{ poLineId: issued.lines[0]!.id, receivedQty: '25', rejectedQty: '0' }] });
  await uploadPhoto('grn', delivery.id);
  await post(`/api/grns/${delivery.id}/submit`, {});
  source = (await get<Balance[]>('/api/stock/balances')).find(b => b.projectId === project.id && b.itemId === item.id)!;
  expect(Number(source.qty)).toBe(25);
  expect(source.avgCostPaise).toBe(40000);
});
test.afterAll(async () => { await page?.close(); });

test('physical count beyond tolerance posts its approved shortage and revalues site stock', async () => {
  await verifyStock(source.projectCode, '25', '₹10,000.00');
  await page.goto('/stock-control/audits');
  await page.getByRole('button', { name: 'Start a count', exact: true }).first().click();
  const start = page.getByRole('dialog', { name: 'Start a stock count', exact: true });
  await choose('Site', source.projectCode, start);
  await start.getByRole('button', { name: 'Start count sheet', exact: true }).click();
  await expect(page).toHaveURL(/\/stock-control\/audits\/[\da-f-]+$/);
  await page.getByLabel(`${source.itemName} counted`, { exact: true }).fill('23');
  await page.getByLabel(`${source.itemName} remark`, { exact: true }).fill('Joint physical count confirmed two bags missing in the local test.');
  await page.getByRole('button', { name: 'Submit count', exact: true }).click();
  await page.getByRole('button', { name: 'Approve and adjust stock', exact: true }).click();
  const approval = page.getByRole('dialog', { name: 'Approve the count?', exact: true });
  await approval.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(approval.getByText('Enter a reason', { exact: true })).toBeVisible();
  const beforeApproval = (await get<Balance[]>('/api/stock/balances')).find(b => b.projectId === source.projectId && b.itemId === source.itemId)!;
  expect(Number(beforeApproval.qty)).toBe(25);
  await approval.getByLabel('Why do you accept these differences?', { exact: true }).fill('Recount completed jointly. Accept the two-bag shortage.');
  await approval.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(approval).toBeHidden();
  await expect(page.getByText('Posted', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('₹800.00', { exact: true }).first()).toBeVisible();
  const audit = await get<{ status: string; shortagePaise: number; journalEntryId: string | null }>(`/api/stock-audits/${page.url().split('/').at(-1)}`);
  expect(audit.status).toBe('posted');
  expect(audit.shortagePaise).toBe(80000);
  expect(audit.journalEntryId).toMatch(/^[\da-f-]{36}$/);
  await page.screenshot({ path: '/tmp/aghora-field-followup-audit.png', fullPage: true });
  await verifyStock(source.projectCode, '23', '₹9,200.00');
});

test('approved inter-site transfer preserves quantity and cost at both sites', async () => {
  await page.goto('/masters');
  await page.getByRole('button', { name: 'Add project', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'New project', exact: true });
  await form.getByLabel('Project code', { exact: true }).fill(destination.code);
  await form.getByLabel('Project name', { exact: true }).fill(destination.name);
  await form.getByLabel('Site address', { exact: true }).fill('Disposable receiving site, Bhopal');
  await form.getByLabel('State code', { exact: true }).fill('23');
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden();
  await page.goto('/stock-control/transfers/new');
  await choose('From site', source.projectCode);
  await choose('To site', destination.code);
  await choose('Item 1', source.itemName);
  await page.getByLabel('Quantity (bag)', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Send for approval', exact: true }).click();
  await expect(page).toHaveURL(/\/stock-control\/transfers\/[\da-f-]+$/);
  const beforeApproval = (await get<Balance[]>('/api/stock/balances')).find(b => b.projectId === source.projectId && b.itemId === source.itemId)!;
  expect(Number(beforeApproval.qty)).toBe(23);
  await page.getByRole('button', { name: 'Approve and move stock', exact: true }).click();
  await expect(page.getByText('Received', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('₹2,000.00', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: '/tmp/aghora-field-followup-transfer.png', fullPage: true });
  await verifyStock(source.projectCode, '18', '₹7,200.00');
  await verifyStock(destination.code, '5', '₹2,000.00');
  const balances = (await get<Balance[]>('/api/stock/balances')).filter(b => b.itemId === source.itemId && (b.projectId === source.projectId || b.projectCode === destination.code));
  expect(balances).toHaveLength(2);
  expect(balances.reduce((total, b) => total + Number(b.qty), 0)).toBe(23);
  expect(balances.reduce((total, b) => total + b.valuePaise, 0)).toBe(920000);
});
