import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

type Entity = { id: string };
type Cost = { tasks: { taskName: string; costPaise: number }[] };

// Run serially on a dedicated disposable company. This temporarily changes its OT multiplier.
test('compares a wage snapshot and live draft manpower without losing unsaved notes after a visibility change', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_SITE_FIXTURE !== 'disposable-payroll', 'Requires the isolated payroll fixture.');
  if (!baseURL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(baseURL)) throw Error('Requires loopback ERP');
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const phone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  expect(phone).toBe('9800000001');
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(new URL(page.url()).origin).toBe(origin);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const request = async <T = Entity>(path: string, data?: object, method = data ? 'POST' : 'GET'): Promise<T> => {
    const r = await page.request.fetch('/api/' + path, {
      method, maxRedirects: 0, data, headers: { authorization: 'Bearer ' + token },
    });
    expect(r.ok(), method + ' ' + path + ' returned ' + r.status()).toBeTruthy();
    return r.json();
  };
  const settings = await request<{ key: string; value: unknown }[]>('settings');
  const value = (k: string) => settings.find(row => row.key === k)?.value;
  expect(value('company.gstin')).toBe('23AAAFA1234B1Z9');
  expect(value('approval.owner_self_approve')).toBe(true);
  expect(await request('me')).toMatchObject({ phone, role: 'owner', active: true, ssoUsername: null });
  const multiplier = 'labour.ot_multiplier';
  expect(value('labour.hours_per_day')).toBe(8);
  expect(value(multiplier)).toBe(1);
  const { asOf: today } = await request<{ asOf: string }>('sales/summary');
  const id = randomUUID().slice(0, 8).toUpperCase();
  const site = 'Wage snapshot ' + id;
  const project = await request('projects', { name: site, code: 'LAB-' + id, type: 'turnkey', siteAddress: 'Fictional Bhopal site', stateCode: '23' });
  const sitePath = 'projects/' + project.id;
  const taskName = 'East wall ' + id;
  const task = await request(sitePath + '/tasks', { name: taskName });
  const worker = (trade: string) => request('parties', { type: 'labour', name: trade + ' ' + id, trade, dailyRatePaise: 80_000 });
  const mason = await worker('Mason');
  const helper = await worker('Helper');
  const team = await request('contractors', {
    name: 'Fictional finishing crew ' + id, stateCode: '23', profile: { model: 'labour_only', defaultRetentionBps: 0, tdsSection: null },
  });
  const mark = (partyId: string, status: 'P' | 'H', otHours: string) =>
    request(sitePath + '/attendance/' + today, { entries: [{ partyId, taskId: task.id, status, otHours, expected: null }] }, 'PUT');
  await mark(mason.id, 'P', '2');
  const report = await request('dpr', { projectId: project.id, reportDate: today, weather: 'clear',
    manpower: [{ contractorId: team.id, trade: 'Finishing', headcount: 3 }], work: [{ activity: taskName }] });
  const sheet = await request('wage-sheets', { projectId: project.id, from: today, to: today });
  for (const action of ['submit', 'verify', 'approve']) await request('wage-sheets/' + sheet.id + '/' + action, {});
  const costs = () => request<Cost>(sitePath + '/task-costs?from=' + today + '&to=' + today);
  expect((await costs()).tasks).toMatchObject([{ taskName, costPaise: 100_000 }]);
  await page.setViewportSize({ width: 1440, height: 960 });
  const changeMultiplier = (amount: number) => request('settings/' + multiplier, { value: amount }, 'PUT');
  try {
    await changeMultiplier(2);
    await page.goto('/labour/tasks');
    await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption(project.id);
    const costsTable = page.getByRole('table', { name: 'Labour cost by task' });
    await expect(costsTable.getByRole('row').filter({ hasText: taskName })).toContainText('₹1,000.00');
    expect((await costs()).tasks).toMatchObject([{ taskName, costPaise: 100_000 }]);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('task-snapshot-1440.png') });
  } finally {
    await changeMultiplier(1);
  }
  await page.goto('/dpr');
  const row = page.getByRole('row').filter({ hasText: taskName });
  await expect(row.getByRole('cell', { name: '4', exact: true })).toBeVisible();
  await page.goto('/dpr/' + report.id);
  await expect(page.getByText(/1 direct · 3 on contractors/)).toBeVisible();
  await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
  const activity = page.getByLabel('What was done', { exact: true });
  const note = 'Fresh plaster on ' + taskName;
  await activity.fill(note);
  await page.setViewportSize({ width: 390, height: 844 });
  await mark(helper.id, 'H', '0');
  // Reproduce the visibility event sent when returning from the attendance tab.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  const people = page.getByText(/5 today.*2 direct.*3 with contractors/);
  await expect(people).toBeVisible();
  await expect(activity).toHaveValue(note);
  const crew = page.getByRole('group', { name: 'Crew 1 headcount', exact: true });
  const count = crew.getByRole('textbox');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(count).toHaveValue('3');
    // A zero-width input can still have the right value and pass a page-level overflow check.
    expect(await count.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(48);
    for (const name of ['One more', 'One fewer']) {
      const button = crew.getByRole('button', { name });
      expect(await button.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(44);
      await button.click();
      await expect(count).toHaveValue(name === 'One more' ? '4' : '3');
    }
    await expect(people).toBeVisible();
    for (const name of ['Cancel', 'Save draft', 'Submit']) {
      const action = page.getByRole('button', { name, exact: true });
      await expect(action).toBeInViewport({ ratio: 0.99 });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await crew.evaluate(element => element.scrollIntoView({ block: 'center' }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('draft-people-390.png') });
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByText(/2 direct · 3 on contractors/)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/dpr');
  await expect(row.getByRole('cell', { name: '5', exact: true })).toBeVisible();
  await expect(row).toContainText(note);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('daily-register-1440.png') });
});
