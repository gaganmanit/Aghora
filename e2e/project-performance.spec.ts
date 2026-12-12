import { expect, test } from '@playwright/test';

test.use({ actionTimeout: 15000 });

test('retains a personal project dashboard and opens the same project and date in Analytics', async ({ page, baseURL }, info) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) throw new Error('Use the isolated local ERP.');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  const initial = page.waitForResponse((r) => r.url().endsWith('/api/dashboard/design') && r.request().method() === 'GET');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/login/);
  const before = await (await initial).json();
  await page.goto('/settings');
  const design = page.getByRole('listitem', { name: 'Project performance design' });
  await expect(design).toBeVisible();
  const original = page
    .getByRole('listitem')
    .filter({ has: page.getByText('Your dashboard', { exact: true }) })
    .first();
  await expect(original).toBeVisible();
  const originalLabel = await original.getAttribute('aria-label');
  const active = before.effective === 'project-performance';
  try {
    if (!active) {
      await design.getByRole('button', { name: 'Use this design', exact: true }).click();
      await expect(design.getByRole('button', { name: 'In use' })).toBeVisible();
    }
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Project performance', exact: true })).toBeVisible();
    const project = page.getByRole('combobox', { name: 'Project', exact: true });
    const date = page.getByLabel(/^As of/);
    const details = page.getByText('Cost breakdown', { exact: true });
    await expect(details.first()).toBeVisible();
    await details.first().click();
    await page.screenshot({ path: info.outputPath('project-performance-desktop.png') });
    // A partially visible currency amount is ambiguous. Check actual portfolio totals on a narrow screen.
    await page.setViewportSize({ width: 320, height: 680 });
    const figures = page.locator('p.tabular-nums');
    await expect(figures.first()).toBeVisible();
    expect(
      await figures.evaluateAll((nodes) =>
        nodes
          .slice(0, 4)
          .filter((n) => n.scrollWidth > n.clientWidth)
          .map((n) => n.textContent),
      ),
    ).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.setViewportSize({ width: 390, height: 844 });
    const id = await project.locator('option').nth(1).getAttribute('value');
    expect(id).toBeTruthy();
    await project.selectOption(id!);
    await expect(project).toHaveValue(id!);
    const asOf = new Date(Date.now() - 86400000 + 330 * 60000).toISOString().slice(0, 10);
    await date.fill(asOf);
    await expect(page).toHaveURL(new RegExp('asOf=' + asOf));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(project).toHaveValue(id!);
    await expect(date).toHaveValue(asOf);
    await expect(details).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Awaiting signed agreement' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath('project-performance-mobile.png') });
    await page.getByRole('link', { name: 'Open project analysis' }).click();
    await expect(page).toHaveURL(/\/analytics\?/);
    await expect(project).toHaveValue(id!);
    await expect(page.getByLabel('To', { exact: true })).toHaveValue(asOf);
    await expect(page.getByRole('heading', { name: 'Budget against actual' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    if (!active) {
      await page.goto('/settings');
      const previous = page.getByRole('listitem', { name: originalLabel!, exact: true });
      if (before.userDesign == null) await page.getByRole('button', { name: 'Follow the company default' }).click();
      else await previous.getByRole('button', { name: 'Use this design' }).click();
      await expect(previous.getByRole('button', { name: 'In use' })).toBeVisible();
    }
  }
});
