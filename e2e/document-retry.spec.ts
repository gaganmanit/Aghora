import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

for (const timing of ['before', 'after']) test('keeps one original document when the reply is lost ' + timing + ' filing', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P3_RECORDS !== 'disposable-company', 'Requires an isolated local company.');
  const { request } = await localCompany(page, baseURL);
  const name = 'Example cover ' + randomUUID().slice(0, 8);
  const path = '/api/dms/documents';
  const ids: string[] = [];
  let committed = '';
  const listing = () => request<Array<{ id: string }>>('dms/documents?q=' + encodeURIComponent(name));
  // Let each engine send its own multipart body. Reconstructing it with
  // route.fetch can drop file bytes in WebKit.
  await page.exposeFunction('observeUpload', (key: string, saved?: string) => {
    if (saved) committed = saved;
    else ids.push(key);
  });
  await page.addInitScript(({ path, timing }) => {
    const observe = (window as Window & { observeUpload?: (key: string, saved?: string) => Promise<void> }).observeUpload!;
    const send = window.fetch.bind(window);
    let sent = false;
    window.fetch = async (input, init) => {
      const address = input instanceof Request ? input.url : String(input);
      if (new URL(address, location.origin).pathname !== path || init?.method !== 'POST' || !(init.body instanceof FormData)) {
        return send(input, init);
      }
      const key = String(init.body.get('requestId'));
      await observe(key);
      if (timing === 'before' && !sent) {
        sent = true;
        throw new TypeError('Interrupted before filing');
      }
      const response = await send(input, init);
      if (response.status === 201) {
        await observe(key, (await response.clone().json()).id);
        if (timing === 'after') throw new TypeError('Interrupted after filing');
      }
      return response;
    };
  }, { path, timing });
  await page.goto('/documents');
  await page.getByRole('button', { name: 'Upload', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('File', { exact: true }).setInputFiles({ ...photo, name: 'first-cover.png' });
  await dialog.getByLabel('Title').fill(name);
  await dialog.getByRole('combobox', { name: 'Folder', exact: true }).selectOption('company');
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
  const check = dialog.getByRole('button', { name: 'Check saved document' });
  await expect(check).toBeEnabled();
  expect(ids).toHaveLength(1);
  expect(ids[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(await listing()).toHaveLength(timing === 'before' ? 0 : 1);
  if (timing === 'after') {
    await page.reload();
    await page.getByRole('button', { name: 'Review saved upload' }).first().click();
    await expect(check).toBeEnabled();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByText('Upload needs confirmation', { exact: true })).toBeInViewport({ timeout: 2000 });
  await expect(check).toBeInViewport({ timeout: 1800 });
  await expect(dialog.getByText(/Something went wrong/)).toHaveCount(0);
  await expect(dialog.getByText('0 KB', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('document-check-390.png'), animations: 'disabled' });
  await check.click();
  if (timing === 'before') {
    const retry = dialog.getByRole('button', { name: 'Retry this upload' });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect.poll(() => committed).not.toBe('');
  }
  await expect(page).toHaveURL('/documents?doc=' + committed);
  await expect(dialog.getByText('Version 1', { exact: true })).toBeVisible();
  expect(ids).toHaveLength(timing === 'before' ? 2 : 1);
  expect(new Set(ids).size).toBe(1);
  expect(await listing()).toMatchObject([{ id: committed }]);
  expect(await request('dms/documents/' + committed)).toMatchObject({ currentVersion: 1, title: name,
    versions: [{ version: 1, filename: 'first-cover.png', size: photo.buffer.length }] });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.screenshot({ path: info.outputPath('document-saved-1440.png'), animations: 'disabled' });
});
