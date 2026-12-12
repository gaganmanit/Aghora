import { expect, test } from '@playwright/test';

// The injected outage must reach the page even in WebKit with a previously installed app.
test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

test('saves the sales dashboard, follows a specific lead and recovers a failed task view', async ({ page, baseURL }, info) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw Error('Use the isolated ERP.');
  test.skip(process.env.E2E_SALES_FIXTURE !== 'fictional', 'Use isolated fictional sales records.');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const headers = { authorization: 'Bearer ' + token };
  const request = async (path: string, method = 'GET', data?: unknown) => {
    const res = await page.request.fetch('/api/' + path, { method, headers, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const settings = await request('settings');
  expect(settings.some((s: { key: string; value: string }) => s.key === 'company.gstin' && s.value === '23AAAFA1234B1Z9')).toBe(true);
  const before = await request('dashboard/design');
  const now = Date.now() + 330 * 60000;
  const day = (offset: number) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const name = 'Sample house ' + now.toString(36).toUpperCase();
  const lead = await request('leads', 'POST', { name, phone: '98' + String(now).slice(-8), source: 'walk_in' });
  for (const [index, purpose] of [
    'Check site access',
    'Review floor plan',
    'Discuss package',
    'Confirm site visit',
    'Review window sizes',
    'Confirm fixtures',
    'Discuss kitchen allowance',
  ].entries()) {
    await request('leads/' + lead.id + '/follow-ups', 'POST', { dueDate: day(index < 6 ? -1 : 0), purpose });
  }
  const dashboard = page.getByRole('heading', { name: 'Sales follow-up', exact: true });
  const tasks = page.getByRole('region', { name: 'Follow-up tasks' });
  const widths = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect(dashboard).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await tasks.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  };
  try {
    await page.goto('/settings');
    const design = page.getByRole('listitem', { name: 'Sales follow-up design' });
    await expect(design).toBeVisible({ timeout: 4500 });
    if (before.effective !== 'sales-follow-up') await design.getByRole('button', { name: 'Use this design' }).click();
    await expect(design.getByRole('button', { name: 'In use' })).toBeVisible();
    await page.goto('/');
    await expect(dashboard).toBeVisible();
    await expect(tasks.getByRole('listitem')).toHaveCount(6);
    await page.getByRole('region', { name: 'Company totals' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('sales-totals-desktop.png') });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('sales-follow-up-desktop.png') });
    await tasks.getByRole('button', { name: 'Next' }).click();
    await expect(tasks.getByText(/Page 2 of/)).toBeVisible();
    await tasks.getByRole('button', { name: /^Due today/ }).click();
    await tasks.getByLabel('Task owner').selectOption('mine');
    await expect(page).toHaveURL(/scope=mine/);
    await page.reload();
    await expect(tasks.getByLabel('Task owner')).toHaveValue('mine');
    await expect(tasks.getByRole('button', { name: /^Due today/ })).toHaveAttribute('aria-pressed', 'true');
    await widths(320, 720);
    const money = page.getByRole('region', { name: 'Company totals' }).locator('p.tabular-nums');
    await expect(money).toHaveCount(4);
    expect(await money.evaluateAll((nodes) => nodes.every((n) => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
    await widths(390, 844);
    await page.screenshot({ path: info.outputPath('sales-follow-up-mobile.png') });
    const source = tasks.getByRole('link', { name: new RegExp(name) });
    const next = tasks.getByRole('button', { name: 'Next' });
    for (let n = 2; !(await source.count()) && (await next.count()) && (await next.isEnabled()); n++) {
      await next.click();
      // The skeleton also hides the old page. Wait for the requested rows to mount.
      await expect(tasks.getByText(new RegExp('^Page ' + n + ' of '))).toBeVisible();
    }
    await expect(source).toHaveAttribute('href', '/leads/' + lead.id);
    await source.click();
    await expect(page).toHaveURL(new RegExp('/leads/' + lead.id));
    await page.goBack();
    await expect(source).toBeVisible();
    const failedRead = page.waitForResponse((r) => r.url().includes('/api/sales/follow-up-queue?') && r.status() === 503);
    await page.route(
      '**/api/sales/follow-up-queue*',
      (route) => route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Follow-ups unavailable' } }),
      { times: 1 },
    );
    await page.getByRole('button', { name: 'Refresh sales' }).click();
    await failedRead;
    await expect(page.getByText('Follow-ups unavailable')).toBeVisible();
    await expect(source).toHaveCount(0);
    await page.getByRole('button', { name: 'Retry sales dashboard' }).click();
    await expect(source).toBeVisible();
    await page.getByRole('link', { name: /^New \d+$/ }).click();
    await expect(page).toHaveURL(/\/leads\?tab=new/);
    await expect(page.getByRole('tab', { name: /^New/, selected: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    if ((await request('dashboard/design')).userDesign !== before.userDesign) {
      await request('dashboard/design', 'PUT', { designId: before.userDesign });
    }
    expect(await request('dashboard/design')).toMatchObject(before);
  }
});
