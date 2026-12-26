import { expect, test, type Locator, type Page } from '@playwright/test';

// These flows create disposable records. Run only against the isolated local ERP.
const base = process.env.E2E_BASE_URL ?? '';
test.skip(!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(base), 'Field workflows require the local disposable ERP.');
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 15_000 });
// A saved local run can be reused to diagnose one workflow with --grep.
const run = process.env.E2E_FIELD_RUN ?? Date.now().toString(36).toUpperCase();
const project = { code: `FLD-${run}`, name: `Field Site ${run}` };
const labour = `Field Mason ${run}`;
let page: Page;

async function choose(label: string, text: string, scope: Page | Locator = page) {
  const select = scope.getByRole('combobox', { name: label, exact: true });
  const option = select.locator('option', { hasText: text }).first();
  await expect(option).toBeAttached();
  await select.selectOption((await option.getAttribute('value'))!);
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ permissions: ['geolocation'], geolocation: { latitude: 23.2599, longitude: 77.4126 } });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
});
test.afterAll(async () => { await page?.close(); });

test('create site and labour, protect unsaved attendance through navigation, then save a task and overtime', async () => {
  await page.goto('/masters');
  await page.getByRole('button', { name: 'Add project' }).first().click();
  const form = page.getByRole('dialog', { name: 'New project' });
  await form.getByLabel('Project code').fill(project.code);
  await form.getByLabel('Project name').fill(project.name);
  await form.getByLabel('Site address').fill('Field test site, Bhopal');
  await form.getByLabel('State code', { exact: true }).fill('23');
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden();
  await page.getByRole('tab', { name: 'Parties', exact: true }).click();
  await page.getByRole('tab', { name: 'Labour', exact: true }).click();
  await page.getByRole('button', { name: 'Add labour' }).click();
  const party = page.getByRole('dialog', { name: 'New labour' });
  await party.getByLabel('Name', { exact: true }).fill(labour);
  await party.getByLabel('Trade', { exact: true }).fill('Mason');
  await party.getByLabel('Daily rate').fill('800');
  await party.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(party).toBeHidden();

  await page.goto('/labour');
  await choose('Project', project.code);
  await page.getByRole('button', { name: `${labour} present`, exact: true }).click();
  await page.getByRole('button', { name: `${labour} more overtime` }).click();
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('link', { name: 'Tasks', exact: true }).click();
  await expect(page).toHaveURL(/\/labour$/);
  await expect(page.getByRole('button', { name: `${labour} present` })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel(`${labour} overtime hours`)).toHaveText('OT 0.5 h');
  await page.getByRole('button', { name: /Save attendance/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Attendance saved' })).toBeVisible();

  await page.getByRole('link', { name: 'Tasks', exact: true }).click();
  await choose('Site', project.code);
  await page.getByRole('button', { name: 'New task' }).click();
  const task = page.getByRole('dialog', { name: 'New task' });
  await task.getByLabel('Name', { exact: true }).fill(`Slab work ${run}`);
  await task.getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(task).toBeHidden();
  await page.getByRole('link', { name: 'Attendance', exact: true }).click();
  await choose(`${labour} task`, `Slab work ${run}`);
  await page.getByRole('button', { name: /Save attendance/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Attendance saved' })).toBeVisible();
  await page.screenshot({ path: '.superpowers/field-attendance.png', fullPage: true });
});

const item = { code: `CEM-${run}`, name: `Field Cement ${run}` };
const photo = { name: 'site-evidence.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };

test('procurement creates an item and submits and approves a site indent', async () => {
  await page.goto('/items');
  await page.getByRole('button', { name: 'New item', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'New item', exact: true });
  await form.getByLabel('Name', { exact: true }).fill(item.name);
  await form.getByLabel('Code', { exact: true }).fill(item.code);
  await form.getByLabel('Unit', { exact: true }).fill('bag');
  await form.getByLabel('HSN/SAC', { exact: true }).fill('2523');
  await form.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(page).toHaveURL(/\/items\/[\da-f-]+$/);
  await expect(page.getByRole('heading', { name: item.name })).toBeVisible();
  await page.goto('/indents/new');
  await choose('Site', project.code);
  await choose('Item 1', item.name);
  await page.getByLabel('Item 1 quantity', { exact: true }).fill('25');
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page).toHaveURL(/\/indents\/[\da-f-]+$/);
  await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Create purchase order', exact: true })).toBeVisible();
  await page.screenshot({ path: '.superpowers/field-indent.png', fullPage: true });
});

test('quality checklist is used for a photographed inspection and signed off', async () => {
  const name = `Field slab ${run}`;
  await page.goto('/quality/checklists/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Code', { exact: true }).fill(`QA-${run}`);
  await page.getByLabel('Check 1', { exact: true }).fill('Reinforcement spacing and cover verified');
  await page.getByRole('button', { name: 'Add checklist', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.goto('/quality');
  await page.getByRole('button', { name: 'New inspection', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'New inspection' });
  await choose('Site', project.code, form);
  await choose('Checklist', name, form);
  await form.getByLabel('Where', { exact: true }).fill('Ground floor slab');
  await form.getByRole('button', { name: 'Start checklist', exact: true }).click();
  await expect(page).toHaveURL(/\/quality\/[\da-f-]+$/);
  await page.getByRole('radiogroup', { name: 'Check 1', exact: true }).getByRole('radio', { name: 'Pass', exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(photo);
  await expect(page.getByRole('img', { name: photo.name })).toBeVisible();
  await page.getByRole('button', { name: 'Send for sign-off', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign off', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign off', exact: true }).click();
  const signoff = page.getByRole('dialog');
  await signoff.getByRole('button', { name: 'Sign off', exact: true }).click();
  await expect(page.getByText('Posted', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: '.superpowers/field-inspection.png', fullPage: true });
});

test('daily report captures work and a site photograph and submits for review', async () => {
  await page.goto('/dpr/new');
  await choose('Site', project.code);
  await page.getByRole('button', { name: 'Add work done', exact: true }).click();
  await page.getByLabel('What was done', { exact: true }).fill('Ground floor slab reinforcement checked and tied');
  await page.locator('input[type="file"]').setInputFiles(photo);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page).toHaveURL(/\/dpr\/[\da-f-]+$/);
  await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Ground floor slab reinforcement checked and tied', { exact: true })).toBeVisible();
  await page.screenshot({ path: '.superpowers/field-daily-report.png', fullPage: true });
});

test('labour contractor rate card becomes an approved construction work order', async () => {
  const contractorName = `Civil Works ${run}`;
  const rateTitle = `Civil rates ${run}`;
  await page.goto('/contractors');
  await page.getByRole('button', { name: 'New contractor', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: 'New contractor', exact: true });
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill(contractorName);
  await form.getByLabel('Main trade', { exact: true }).fill('Masonry');
  await form.getByRole('button', { name: 'Add contractor', exact: true }).click();
  await expect(page.getByRole('heading', { name: contractorName, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New rate card', exact: true }).click();
  const rates = page.getByRole('dialog', { name: 'New rate card' });
  await rates.getByLabel('Title', { exact: true }).fill(rateTitle);
  await rates.getByLabel('Item 1 description', { exact: true }).fill('Brickwork 230 mm');
  await rates.getByLabel('Item 1 unit', { exact: true }).fill('sqft');
  await rates.getByLabel('Item 1 rate', { exact: true }).fill('75');
  await rates.getByRole('button', { name: 'Save rate card', exact: true }).click();
  await expect(rates).toBeHidden();
  await page.goto('/work-orders/new');
  await choose('Contractor', contractorName);
  await choose('Site', project.code);
  await choose('Rate card', rateTitle);
  await page.getByLabel('Title', { exact: true }).fill(`Masonry package ${run}`);
  await choose('Line 1 item', 'Brickwork 230 mm');
  await page.getByLabel('Line 1 quantity', { exact: true }).fill('1000');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page).toHaveURL(/\/work-orders\/[\da-f-]+$/);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.getByRole('button', { name: 'Approve and issue', exact: true }).click();
  await expect(page.getByText('Issued', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: '.superpowers/field-work-order.png', fullPage: true });
});

test('issued purchase order records a photographed delivery into valued site stock', async () => {
  const vendorName = `Field Supplies ${run}-${Date.now().toString(36)}`;
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor', exact: true }).click();
  const vendor = page.getByRole('dialog', { name: 'Add vendor', exact: true });
  await vendor.getByLabel('Name', { exact: true }).fill(vendorName);
  // Pass 11, Group 4: the party form picks the state from a list.
  await vendor.getByRole('combobox', { name: 'State', exact: true }).selectOption('23');
  await vendor.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(vendor).toBeHidden();
  // The new supplier can sort beyond the first page on a reused test database.
  await page.getByRole('searchbox', { name: 'Search vendors', exact: true }).fill(vendorName);
  await page.getByRole('row').filter({ hasText: vendorName }).click();
  await page.getByRole('button', { name: 'Record visit', exact: true }).click();
  const visit = page.getByRole('dialog', { name: 'Record a visit', exact: true });
  await visit.locator('input[type="file"]').setInputFiles(photo);
  await visit.getByRole('button', { name: "Use this phone's location", exact: true }).click();
  await expect(visit.getByText('Location captured', { exact: true })).toBeVisible();
  await visit.getByRole('button', { name: 'Mark verified', exact: true }).click();
  await expect(visit).toBeHidden();
  await page.getByRole('button', { name: 'Add item rate', exact: true }).click();
  const rate = page.getByRole('dialog', { name: 'Add item rate', exact: true });
  await choose('Item', item.name, rate);
  await rate.getByLabel('Rate per bag').fill('400');
  await rate.getByRole('button', { name: 'Add rate', exact: true }).click();
  await expect(rate).toBeHidden();
  await page.goto('/purchase-orders/new');
  await choose('Vendor', vendorName);
  await choose('Deliver to site', project.code);
  await choose('Line 1 item', item.name);
  await page.getByLabel('Line 1 quantity', { exact: true }).fill('25');
  await page.getByLabel('Line 1 rate', { exact: true }).fill('400');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page).toHaveURL(/\/purchase-orders\/[\da-f-]+$/);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.getByRole('button', { name: 'Approve and issue', exact: true }).click();
  await page.getByRole('link', { name: 'Record delivery', exact: true }).click();
  await page.getByLabel(`${item.name} received now`, { exact: true }).fill('25');
  await page.getByLabel('Challan no.', { exact: true }).fill(`CH-${run}`);
  await page.locator('input[type="file"]').setInputFiles(photo);
  await page.getByRole('button', { name: 'Record delivery', exact: true }).click();
  await expect(page).toHaveURL(/\/deliveries\/[\da-f-]+$/);
  await expect(page.getByRole('heading', { name: /^Delivery GRN\// })).toBeVisible();
  await page.goto('/stock');
  await choose('Site', project.code);
  await page.getByRole('searchbox', { name: 'Search stock', exact: true }).fill(item.name);
  const row = page.getByRole('row').filter({ hasText: item.name });
  await expect(row).toContainText('25 bag');
  await expect(row).toContainText('₹10,000.00');
  await page.screenshot({ path: '.superpowers/field-stock.png', fullPage: true });
});
