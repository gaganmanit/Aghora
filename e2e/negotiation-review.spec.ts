import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });
test.beforeEach(() => test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires the disposable local company.'));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const viewport = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: width > 800 ? 960 : 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
};

async function approved(page: Page, baseURL?: string) {
  const { request, today } = await localCompany(page, baseURL);
  const uid = randomUUID().slice(0, 8).toUpperCase();
  const lead = await request('leads', {
    name: 'Example client ' + uid, phone: '98' + String(Date.now()).slice(-8), source: 'walk_in', path: 'turnkey', location: 'Example site',
  });
  const tiers = await request<{ tier: string; ratePaise: number }[]>('quote-tiers');
  const quote = await request('quotations', {
    leadId: lead.id, quoteDate: today,
    validUntil: new Date(Date.parse(today + 'T00:00:00Z') + 30 * 86400000).toISOString().slice(0, 10),
    siteLocation: 'Fictional site', floors: [{ name: 'Ground floor', areaSqft: '1200' }],
    tiers: tiers.map(({ tier, ratePaise }) => ({ tier, ratePaise })),
    stages: [{ name: 'Advance', bps: 1000 }, { name: 'Completion', bps: 9000 }],
  });
  const path = 'quotations/' + quote.id;
  for (const step of ['submit', 'approve']) await request(path + '/' + step, {});
  return { request, path };
}

test('requires the withdrawn quotation to be reviewed before printing', async ({ page, baseURL }, info) => {
  const { request, path } = await approved(page, baseURL);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/' + path + '/print');
  const doc = page.getByRole('article', { name: 'Construction proposal' });
  await expect(doc).toBeVisible();
  await expect(doc.getByText('WITHDRAWN')).toHaveCount(0);
  // Capture what the native print command receives. Do not open a system print dialog.
  await page.evaluate(() => {
    window.print = () => { document.body.dataset.printed = document.querySelector('article')?.textContent ?? ''; };
  });
  await request(path + '/cancel', { comment: 'Example cancellation in another session' });
  await button(page, 'Print preview').click();
  await expect(page.getByText(/review the updated preview/i)).toBeVisible();
  await expect(doc.getByText('WITHDRAWN')).toHaveCount(3);
  expect(await page.evaluate(() => document.body.dataset.printed)).toBeUndefined();
  await viewport(page, 1440);
  await page.screenshot({ path: info.outputPath('withdrawn-1440.png'), animations: 'disabled' });
  await button(page, 'Print preview').click();
  await expect.poll(() => page.evaluate(() => document.body.dataset.printed)).toContain('WITHDRAWN');
});

test('retains an upgrade and checks the saved agreement without retrying the write', async ({ page, baseURL }, info) => {
  const { request, path } = await approved(page, baseURL);
  const url = path + '/agreement';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + url);
  await button(page, 'Add upgrade').click();
  const item = page.getByRole('region', { name: 'Upgrade 1', exact: true });
  const description = item.getByLabel('Description');
  await description.fill('Selected granite worktop');
  await item.getByLabel('Quantity').fill('10');
  await item.getByLabel('Unit price', { exact: true }).fill('725.55');
  await item.getByLabel('Included per unit').fill('400');
  const me = await request('me');
  let writes = 0;
  await page.route('**/api/' + url, route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    expect(route.request().postDataJSON().expectedOperatorId).toBe(me.id);
    if (++writes === 1) return route.fulfill({ status: 503, json: { code: 'INTERRUPTED', message: 'Example save interruption' } });
    return route.fallback();
  });
  const save = button(page, 'Save agreement');
  await save.click();
  const check = button(page, 'Check agreement');
  await expect(check).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(description).toHaveValue('Selected granite worktop');
  await viewport(page, 320);
  await viewport(page, 390);
  await page.screenshot({ path: info.outputPath('agreement-recovery-390.png'), animations: 'disabled' });
  await check.click();
  await expect(save).toBeEnabled();
  expect(writes).toBe(1);
  await expect(item.getByLabel('Unit price', { exact: true })).toHaveValue('725.55');
  expect(await request(url)).toMatchObject({ revision: 0, draft: null });
  const posted = page.waitForResponse(r => r.url().endsWith('/api/' + url) && r.request().method() === 'PUT');
  await save.click();
  expect((await posted).status()).toBe(200);
  await expect(button(page, 'Download draft PDF')).toBeVisible();
  expect(writes).toBe(2);
  expect(await request(url)).toMatchObject({
    revision: 1, draft: { items: [{ description: 'Selected granite worktop', ratePaise: 72555, allowancePaise: 40000 }] },
    currentQuote: { acceptedTier: null }, signedCopyOnFile: false,
  });

  // Once a real chunk has started loading, a new office-access decision must
  // still prevent export. Never send a withdrawal or change the actual operator.
  let lostAccess = false;
  const downloads: string[] = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.route(/\/agreementPdf(?:-[\w-]+)?\.(?:js|ts)(?:\?.*)?$/, route => {
    lostAccess = true;
    return route.fallback();
  });
  await page.route('**/api/' + url, route => route.request().method() === 'GET' && lostAccess
    ? route.fulfill({ status: 403, json: { code: 'FORBIDDEN', message: 'Example access withdrawn' } })
    : route.fallback());
  await button(page, 'Download draft PDF').click();
  await expect.poll(() => lostAccess).toBe(true);
  await expect.poll(async () => downloads.length ? 'download' : (await check.isVisible()) ? 'checked' : 'loading').toBe('checked');
  await expect(description).toHaveCount(0);
  expect(downloads).toEqual([]);
  expect(writes).toBe(2);
});

test('a name edit cannot reopen a task closed in a second session', async ({ page, baseURL }, info) => {
  const { request } = await localCompany(page, baseURL);
  const code = randomUUID().slice(0, 8).toUpperCase();
  const project = await request('projects', { code: 'T-' + code, name: 'Example site ' + code, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23' });
  const tasks = 'projects/' + project.id + '/tasks';
  const task = await request(tasks, { name: 'East wall', code: 'E1' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/labour/tasks');
  await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption(project.id);
  await button(page, 'Edit East wall').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('East wall plaster');
  await request(tasks + '/' + task.id, { code: 'E2', active: false }, 'PATCH');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(dialog.getByText('Task changed while editing')).toBeVisible();
  await expect(save).toBeDisabled();
  await button(page, 'Check saved task').click();
  const keep = button(page, 'Keep my edits');
  await expect(keep).toBeVisible();
  await viewport(page, 320);
  await viewport(page, 390);
  await keep.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('task-compare-390.png'), animations: 'disabled' });
  await keep.click();
  await expect(dialog.getByLabel('Name')).toHaveValue('East wall plaster');
  await expect(dialog.getByLabel('Code (optional)')).toHaveValue('E2');
  await expect(dialog.getByLabel('Active (offered when marking attendance)')).not.toBeChecked();
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(await request(tasks)).toMatchObject([{ id: task.id, name: 'East wall plaster', code: 'E2', active: false }]);
});
