import { randomInt } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * Release smoke test, through the real stack (Caddy -> API -> Postgres) and the built PWA:
 * owner signs in and creates a project, a vendor (with GSTIN) and a labourer, marks
 * attendance; the accountant enters a purchase bill with a photo; the manager verifies it;
 * the owner approves it (posting it); the trial balance shows "Balanced".
 *
 * Needs an owner on the stack: E2E_OWNER_PHONE / E2E_OWNER_PASSWORD (defaults match the
 * SEED_OWNER_* values used for the local run in RUNBOOK.md). The manager and accountant are
 * created through the API. Every name is unique per run, so the test can be re-run.
 */

const OWNER = {
  phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
  password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
};
const RUN = Date.now().toString(36).toUpperCase();
const randomPhone = () => `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const MANAGER = { name: `Manager ${RUN}`, phone: randomPhone(), password: 'manager-pass-1', role: 'manager' };
const ACCOUNTANT = { name: `Accountant ${RUN}`, phone: randomPhone(), password: 'accountant-pass-1', role: 'accountant' };

const PROJECT = { code: `SMK-${RUN}`.slice(0, 20), name: `Smoke Site ${RUN}` };
/** A PAN unique to this run: a fixed GSTIN's PAN would match an earlier run's party in a shared database. */
const uniquePan = () => {
  const letter = () => String.fromCharCode(65 + randomInt(26));
  return `${letter()}${letter()}${letter()}C${letter()}${String(randomInt(10_000)).padStart(4, '0')}${letter()}`;
};
const VENDOR = { name: `Smoke Cement ${RUN}`, gstin: `23${uniquePan()}1Z5` };
const LABOURER = { name: `Ramesh ${RUN}`, trade: 'Mason' };
const BILL_NO = `INV-${RUN}`;

/** A real 1x1 PNG: the API checks file contents, not just the name. */
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Content-Security-Policy violations seen in any page: the built app must run under Caddy's CSP. */
const cspViolations: string[] = [];

async function signIn(browser: Browser, phone: string, password: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
  });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return page;
}

/** Picks the first option of a <select> whose text contains `text` (labels carry codes). */
async function selectOptionContaining(page: Page, selectName: string, text: string): Promise<void> {
  const select = page.getByRole('combobox', { name: selectName, exact: true });
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value');
  expect(value, `option "${text}" in ${selectName}`).toBeTruthy();
  await select.selectOption(value!);
}

/** The status badge beside the bill's heading (first of the badges: Pass 8 adds Unpaid or Paid after it). */
const billStatus = (page: Page) =>
  page.getByRole('heading', { name: `Purchase bill ${BILL_NO}` }).locator('xpath=following-sibling::span[1]/*[1]');

test('owner, accountant and manager take a purchase bill from entry to a balanced trial balance', async ({ browser, request }) => {
  // --- users for the other roles, through the API ---------------------------------------------
  const login = await request.post('/api/auth/login', { data: { ...OWNER, device: 'e2e' } });
  expect(login.ok(), `owner ${OWNER.phone} can sign in (is the owner seeded?)`).toBeTruthy();
  const { accessToken } = await login.json();
  for (const u of [MANAGER, ACCOUNTANT]) {
    const res = await request.post('/api/users', { data: u, headers: { authorization: `Bearer ${accessToken}` } });
    expect(res.status(), await res.text()).toBe(201);
  }

  // --- owner: masters ---------------------------------------------------------------------------
  const owner = await signIn(browser, OWNER.phone, OWNER.password);
  await owner.goto('/masters');
  await owner.getByRole('button', { name: 'Add project' }).click();
  const projectForm = owner.getByRole('dialog', { name: 'New project' });
  await projectForm.getByLabel('Project code').fill(PROJECT.code);
  await projectForm.getByLabel('Project name').fill(PROJECT.name);
  await projectForm.getByLabel('Site address').fill('Hoshangabad Road, Bhopal');
  await projectForm.getByLabel('State code').fill('23');
  await projectForm.getByRole('button', { name: 'Create' }).click();
  await expect(projectForm).toBeHidden();
  await expect(owner.getByRole('cell', { name: PROJECT.name })).toBeVisible();

  await owner.getByRole('tab', { name: 'Parties' }).click();
  await owner.getByRole('tab', { name: 'Vendor' }).click();
  await owner.getByRole('button', { name: 'Add vendor' }).click();
  const vendorForm = owner.getByRole('dialog', { name: 'New vendor' });
  await vendorForm.getByLabel('Name', { exact: true }).fill(VENDOR.name);
  await vendorForm.getByLabel('GSTIN', { exact: true }).fill(VENDOR.gstin);
  await vendorForm.getByRole('button', { name: 'Create' }).click();
  await expect(vendorForm).toBeHidden();
  await expect(owner.getByRole('cell', { name: VENDOR.name })).toBeVisible();

  await owner.getByRole('tab', { name: 'Labour' }).click();
  await owner.getByRole('button', { name: 'Add labour' }).click();
  const labourForm = owner.getByRole('dialog', { name: 'New labour' });
  await labourForm.getByLabel('Name', { exact: true }).fill(LABOURER.name);
  await labourForm.getByLabel('Trade', { exact: true }).fill(LABOURER.trade);
  await labourForm.getByLabel('Daily rate').fill('750');
  await labourForm.getByRole('button', { name: 'Create' }).click();
  await expect(labourForm).toBeHidden();
  await expect(owner.getByRole('cell', { name: LABOURER.name })).toBeVisible();

  // --- owner: attendance --------------------------------------------------------------------------
  await owner.goto('/labour');
  await selectOptionContaining(owner, 'Project', PROJECT.code);
  await owner.getByRole('button', { name: `${LABOURER.name} present` }).click();
  await owner.getByRole('button', { name: /Save attendance/ }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Attendance saved' })).toBeVisible();
  await expect(owner.getByRole('button', { name: `${LABOURER.name} present` })).toHaveAttribute('aria-pressed', 'true');

  // --- accountant: purchase bill with a photo, submitted ----------------------------------------
  const accountant = await signIn(browser, ACCOUNTANT.phone, ACCOUNTANT.password);
  await accountant.goto('/bills/new');
  await selectOptionContaining(accountant, 'Supplier', VENDOR.name);
  await accountant.getByLabel('Bill number').fill(BILL_NO);
  await selectOptionContaining(accountant, 'Project', PROJECT.code);
  await accountant.getByLabel('Line 1 description').fill('OPC 53 cement');
  await accountant.getByLabel('Line 1 HSN/SAC').fill('2523');
  await selectOptionContaining(accountant, 'Line 1 account', 'Materials');
  await accountant.getByLabel('Line 1 quantity').fill('100');
  await accountant.getByLabel('Line 1 unit').fill('bag');
  await accountant.getByLabel('Line 1 rate').fill('400');
  await accountant.getByRole('button', { name: 'Save draft' }).click();
  await expect(accountant.getByRole('heading', { name: `Purchase bill ${BILL_NO}` })).toBeVisible();
  const billUrl = accountant.url();
  expect(billUrl).toMatch(/\/bills\/[0-9a-f-]{36}$/);

  await accountant.locator('input[type="file"]').setInputFiles({ name: 'bill-photo.png', mimeType: 'image/png', buffer: PHOTO });
  await expect(accountant.getByRole('img', { name: 'bill-photo.png' })).toBeVisible();
  await accountant.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(billStatus(accountant)).toHaveText('Submitted');

  // --- manager: verify ----------------------------------------------------------------------------
  const manager = await signIn(browser, MANAGER.phone, MANAGER.password);
  await manager.goto(billUrl);
  await manager.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(billStatus(manager)).toHaveText('Verified');

  // --- owner: approve (posts the bill) ----------------------------------------------------------
  await owner.goto(billUrl);
  await owner.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(billStatus(owner)).toHaveText('Posted');
  await expect(owner.getByRole('definition').filter({ hasText: /^PB\/\d{2}-\d{2}\/\d{5}$/ })).toBeVisible();

  // --- owner: trial balance -----------------------------------------------------------------------
  await owner.goto('/reports?tab=trial');
  await expect(owner.getByRole('status').filter({ hasText: 'Balanced' })).toBeVisible();
  await expect(owner.getByRole('cell', { name: 'Materials', exact: true })).toBeVisible();
  await expect(owner.getByRole('cell', { name: 'Sundry Creditors', exact: true })).toBeVisible();

  // The PWA's service worker registered under the same CSP.
  expect(await owner.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))).toBe(true);
  expect(cspViolations).toEqual([]);
});
