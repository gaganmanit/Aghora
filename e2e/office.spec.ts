import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
    throw new Error('Run office workflows against a local test stack only');
  }
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/login/);
  page.setDefaultTimeout(12000);
});

test('file and renew a document above the JSON request limit, including on a short phone screen', async ({ page }, info) => {
  const name = 'Office copy ' + Date.now();
  // A valid one-pixel PNG padded to the size of a small site photograph.
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const file = { name: 'site.png', mimeType: 'image/png', buffer: Buffer.concat([image, Buffer.alloc(3 * 1024 * 1024)]) };
  await page.setViewportSize({ width: 390, height: 670 });
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Upload', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Upload a document' })).toBeInViewport({timeout:2500});
  await dialog.getByLabel('File', { exact: true }).setInputFiles(file);
  await dialog.getByLabel('Title', { exact: true }).fill(name);
  await dialog.getByLabel(/^Folder/).selectOption('company');
  await dialog.getByLabel('Tags').fill('qa,site');
  await page.screenshot({ path: info.outputPath('document.png') });
  const upload = page.waitForResponse(r => r.url().endsWith('/api/dms/documents') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
  expect((await upload).status()).toBe(201);
  await expect(dialog.getByText('Version 1', { exact: true })).toBeVisible();
  await dialog.getByLabel('New version file').setInputFiles({ ...file, name: 'revised.png' });
  await dialog.getByLabel('Version note').fill('Revised plan');
  await dialog.getByRole('button', { name: 'Add version 2' }).click();
  await expect(dialog.getByText('Version 2', { exact: true })).toBeVisible();
  await page.reload();
  await expect(dialog.getByText(/Revised plan/)).toBeVisible();
});

test('run escalations and inspect notifications, dashboard preferences and analytics', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/escalations');
  await page.getByRole('button', { name: 'New rule' }).click();
  const name = 'Approval reminder ' + Date.now();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Name/).fill(name);
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('tab', { name: /^Rules/ }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run check now' }).click();
  await expect(page.getByText('Check finished')).toBeVisible();
  await page.goto('/notifications');
  await page.getByRole('tab', { name: /^Unread/ }).click();
  await expect(page.getByRole('tab', { name: /^Unread/ })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/settings');
  const design = page.getByRole('listitem', { name: 'Procurement control design' });
  await design.getByRole('link', { name: 'Preview' }).click();
  await expect(page).toHaveURL(/design=procurement-control/);
  await expect(page.getByRole('heading', { name: /Procurement pipeline/i }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('design.png') });
  await page.goto('/analytics');
  await page.getByLabel('Period', { exact: true }).selectOption('6m');
  await expect(page.getByText(/all projects/i).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cash forecast, next 12 weeks' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Budget against actual' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('analytics.png') });
  expect(errors).toEqual([]);
});
