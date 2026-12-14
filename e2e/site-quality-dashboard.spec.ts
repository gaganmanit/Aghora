import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 10000 });
test('retains a scoped quality view across source navigation and reconciles a repaired snag once', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, photo, today } = await localCompany(page, baseURL);
  const nonce = randomUUID().slice(0, 8).toUpperCase();
  const design = 'site-quality-handover';
  const title = 'Site quality and handover';
  const read = () => request<{ userDesign: string | null; effective: string; companyDefault: string }>('dashboard/design');
  const before = await read();
  const actor = await request('me');
  const site = await request('projects', {
    code: 'QA-' + nonce, name: 'Garden villas', type: 'turnkey', siteAddress: 'Example site', stateCode: '23',
  });
  const other = await request('projects', {
    code: 'QB-' + nonce, name: 'West apartments', type: 'turnkey', siteAddress: 'Example address', stateCode: '23',
  });
  const snag = (description: string, delta: number | null, critical = false, projectId = site.id) => request('snags', {
    projectId, unit: 'Villa 2', location: 'Entrance', description, category: 'tiling',
    severity: critical ? 'critical' : 'minor', assigneeType: 'user', assigneeUserId: actor.id,
    dueDate: delta === null ? null : new Date(Date.parse(today) + delta * 86400000).toISOString().slice(0, 10),
  });
  const late = await snag('Secure loose step', -3, true);
  await snag('Complete edge trim', 0);
  await snag('Check balcony slope', 4);
  await snag('Confirm grout colour', null);
  await snag('Other building tile repair', -1, false, other.id);
  const handover = await request('handovers', {
    projectId: site.id, unit: 'Villa 9', handoverDate: today, receivedBy: 'Fictional recipient', dlpMonths: 12,
    checklist: [{ label: 'Keys', handed: true }],
  });
  await request('handovers/' + handover.id + '/submit', {});
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const heading = page.getByRole('heading', { name: title, exact: true });
  const project = page.getByRole('combobox', { name: 'Quality project', exact: true });
  const lateRecord = page.getByRole('link', { name: /Secure loose step/ });
  const capture = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(heading).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath('quality-' + width + '.png'), animations: 'disabled' });
  };
  try {
    await page.goto('/settings');
    const card = page.getByRole('listitem', { name: title + ' design' });
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => card.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await card.getByRole('link', { name: 'Preview' }).click();
    await expect(heading).toBeVisible();
    expect(await read()).toEqual(before);
    if (before.effective !== design) {
      await page.getByRole('region', { name: 'Design preview' }).getByRole('button', { name: 'Use this design' }).click();
      await expect.poll(read).toMatchObject({ effective: design, companyDefault: before.companyDefault });
    }
    await page.goto('/');
    await expect(heading).toBeVisible();
    await project.selectOption(site.id);
    for (const name of ['All 5', 'Overdue 1', 'Today 1', 'Upcoming 1', 'No date 1', 'Review 1']) await expect(button(name)).toBeVisible();
    await expect(page.getByText(/Other building tile repair/)).toHaveCount(0);
    await expect(lateRecord).toHaveAttribute('href', '/snags/' + late.id);
    await expect(page.getByRole('link', { name: 'Handover · Villa 9' })).toHaveAttribute('href', '/handover/' + handover.id);
    await capture(1440, 960);
    await capture(390, 844);
    await button('Overdue 1').click();
    await expect(button('Overdue 1')).toHaveAttribute('aria-pressed', 'true');
    await lateRecord.click();
    await expect(page).toHaveURL(new RegExp('/snags/' + late.id + '$'));
    await page.goBack();
    await expect(project).toHaveValue(site.id);
    await expect(button('Overdue 1')).toHaveAttribute('aria-pressed', 'true');
    await expect(lateRecord).toBeVisible();
    const repair = await request<{ fixes: { id: string }[] }>('snags/' + late.id + '/fixes', { note: 'Re-bedded loose tile' });
    const fix = repair.fixes[0]!.id;
    await photo('rectification', fix);
    await request('rectifications/' + fix + '/submit', {});
    await button('Refresh quality').click();
    await expect(button('Overdue 0')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('No work in this view')).toBeVisible();
    await button('Review 2').click();
    await expect(lateRecord).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Review repair' })).toHaveAttribute('href', '/snags/fixes/' + fix);
    await expect(button('All 5')).toBeVisible();
    await page.route('**/api/quality/worklist', route => route.fulfill({ status: 503, json: { code: 'DOWN', message: 'Quality temporarily unavailable' } }), { times: 1 });
    await button('Refresh quality').click();
    await expect(button('Retry quality dashboard')).toBeVisible();
    await expect(lateRecord).toHaveCount(0);
    await button('Retry quality dashboard').click();
    await expect(button('Review 2')).toHaveAttribute('aria-pressed', 'true');
    await expect(lateRecord).toHaveCount(1);
    await project.selectOption(other.id);
    await expect(button('All 1')).toBeVisible();
    await button('All 1').click();
    await expect(page.getByText(/Other building tile repair/)).toBeVisible();
    await expect(lateRecord).toHaveCount(0);
  } finally {
    if ((await read()).userDesign !== before.userDesign) await request('dashboard/design', { designId: before.userDesign }, 'PUT');
    expect(await read()).toEqual(before);
  }
});

test('a supervisor sees assigned sites only and can recover from a changed assignment on a phone', async ({ page, browser, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, today } = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const credentials = { phone: '97' + String(randomInt(100_000_000)).padStart(8, '0'), password: 'fictional-quality-104' };
  const supervisor = await request('users', { ...credentials, name: 'Example foreman ' + id, role: 'supervisor' });
  const owner = await request('me');
  const site = async (name: string, description: string) => {
    const row = await request('projects', { code: name + '-' + id, name, type: 'turnkey', siteAddress: 'Example site', stateCode: '23' });
    await request('snags', { projectId: row.id, unit: 'Villa 1', location: 'Stairs', description, category: 'tiling',
      severity: 'major', assigneeType: 'user', assigneeUserId: owner.id, dueDate: today });
    return row.id;
  };
  const first = await site('East', 'Grout stair edge');
  const second = await site('West', 'Level landing');
  const assign = (projectIds: string[]) => request('users/' + supervisor.id + '/projects', { projectIds }, 'PUT');
  await assign([first]);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const origin = new URL(baseURL!).origin;
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  try {
    const mobile = await context.newPage();
    await mobile.goto('/login');
    await mobile.getByLabel('Phone number').fill(credentials.phone);
    await mobile.getByLabel('Password', { exact: true }).fill(credentials.password);
    await mobile.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(mobile).not.toHaveURL(/\/login/);
    await mobile.goto('/account');
    const card = mobile.getByRole('listitem', { name: 'Site quality and handover design' });
    await card.getByRole('button', { name: 'Use this design' }).click();
    await expect(card.getByRole('button', { name: 'In use' })).toBeVisible();
    await expect(card.getByText('Make company default')).toHaveCount(0);
    await mobile.goto('/');
    const select = mobile.getByRole('combobox', { name: 'Quality project' });
    await select.selectOption(first);
    await expect(select).toHaveValue(first);
    await expect(select.locator('option')).toHaveCount(2);
    await expect(mobile.getByText(/Grout stair edge/)).toBeVisible();
    await expect(mobile.getByText(/Level landing/)).toHaveCount(0);
    await assign([second]);
    const response = mobile.waitForResponse(r => r.url().endsWith('/api/quality/worklist'));
    await mobile.getByRole('button', { name: 'Refresh quality' }).click();
    const payload = await (await response).json();
    expect(payload.projects).toEqual([expect.objectContaining({ id: second })]);
    expect(payload.items).toEqual([expect.objectContaining({ projectId: second })]);
    await expect(mobile.getByText('Selected project unavailable')).toBeVisible();
    await expect(mobile.getByText(/Grout stair edge|Level landing/)).toHaveCount(0);
    await mobile.screenshot({ path: info.outputPath('quality-reassignment-390.png'), animations: 'disabled' });
    await mobile.getByRole('button', { name: 'View available projects' }).click();
    await expect(mobile.getByText(/Level landing/)).toBeVisible();
    await expect(mobile.getByText(/Grout stair edge/)).toHaveCount(0);
    await assign([]);
    await mobile.getByRole('button', { name: 'Refresh quality' }).click();
    await expect(mobile.getByText('No work in this view')).toBeVisible();
    await expect(mobile.getByText(/Level landing/)).toHaveCount(0);
    await expect(select.locator('option')).toHaveCount(1);
  } finally { await context.close(); }
});
