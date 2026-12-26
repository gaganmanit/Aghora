import { expect, test } from '@playwright/test';
import { call, photo } from './asset-fixture';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

for (const scenario of ['concurrent edit', 'lost response', 'ordinary renewal'] as const) {
  test('renews a filed policy after ' + scenario, async ({ page, request, playwright, baseURL }, info) => {
    if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local fixtures only');
    const width = scenario === 'concurrent edit' ? 390 : 1440;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 940 });
    const credentials = { phone: process.env.E2E_OWNER_PHONE ?? '9800000001', password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123' };
    const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local document fixture' } });
    expect(login.ok()).toBe(true);
    const api = await playwright.request.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
    });
    try {
      const title = 'Site insurance ' + Date.now();
      const path = '/api/dms/documents';
      const uploaded = await api.post(path, {
        multipart: { meta: JSON.stringify({ title, category: 'company', expiryDate: '2024-03-31' }), file: { ...photo, name: 'original.png' } },
      });
      expect(uploaded.status()).toBe(201);
      const doc = await uploaded.json();
      const url = path + '/' + doc.id;
      const read = () => call(api, url);
      const versions = url + '/versions';
      let attempts = 0;
      page.on('request', (r) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === versions) attempts++;
      });
      if (scenario === 'lost response') {
        // Drop only the acknowledgement after the browser has sent the real multipart bytes.
        await page.addInitScript((target: string) => {
          const originalFetch = window.fetch.bind(window);
          window.fetch = async (...args) => {
            const response = await originalFetch(...args);
            if (response.status === 201 && new URL(response.url).pathname === target) {
              await response.arrayBuffer();
              throw new TypeError('Interrupted after receiving the new policy');
            }
            return response;
          };
        }, versions);
      }
      await page.goto('/login');
      await page.getByLabel('Phone number').fill(credentials.phone);
      await page.getByLabel('Password', { exact: true }).fill(credentials.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).not.toHaveURL(/login/);
      await page.goto('/documents?doc=' + doc.id);
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('Version 1', { exact: true })).toBeVisible();
      const file = dialog.getByLabel('New version file');
      const date = dialog.getByLabel('New expiry date');
      const note = dialog.getByLabel('Version note');
      const upload = dialog.getByRole('button', { name: 'Add version 2' });
      const check = dialog.getByRole('button', { name: 'Check document', exact: true });
      const accept = dialog.getByRole('button', { name: 'Use reviewed document', exact: true });
      const choose = async () => {
        await file.setInputFiles({ ...photo, name: 'renewal.png' });
        await note.fill('Extended site cover');
        await expect(date).toBeVisible({ timeout: 4000 });
        await date.fill('2033-03-31');
      };
      await choose();
      if (scenario === 'concurrent edit') {
        const edit = await api.patch(url, { data: { title: 'Policy for the annex', description: 'Additional site' } });
        expect(edit.status()).toBe(200);
        const conflict = page.waitForResponse((r) => r.url().endsWith(versions) && r.request().method() === 'POST');
        await upload.click();
        expect((await conflict).status()).toBe(409);
        expect(await read()).toMatchObject({ currentVersion: 1, expiryDate: '2024-03-31' });
        await expect(upload).toBeDisabled();
        await check.click();
        await expect(accept).toBeVisible();
        await expect(dialog.getByRole('region', { name: 'Document review' })).toContainText('Policy for the annex');
        await expect(note).toHaveValue('Extended site cover');
        await expect(date).toHaveValue('2033-03-31');
        expect(await file.evaluate((el: HTMLInputElement) => el.files?.[0]?.name)).toBe('renewal.png');
        await accept.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('document-renewal-390.png') });
        await accept.click();
      }
      await upload.click();
      if (scenario === 'lost response') {
        await check.click();
        await expect(dialog.getByText('Version upload needs review', { exact: true })).toBeVisible();
        await expect(accept).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: /Add version/ })).toBeDisabled();
      }
      await expect(dialog.getByText('Version 2', { exact: true })).toBeVisible();
      const saved = await read();
      expect(saved).toMatchObject({ currentVersion: 2, expiryDate: '2033-03-31', title: scenario === 'concurrent edit' ? 'Policy for the annex' : title });
      expect(saved.versions).toMatchObject([
        { version: 2, filename: 'renewal.png', note: 'Extended site cover', size: photo.buffer.length },
        { version: 1, filename: 'original.png' },
      ]);
      await page.reload();
      await expect(dialog.getByText('Version 2', { exact: true })).toBeVisible();
      await expect(dialog.getByText(/Extended site cover/)).toBeVisible();
      if (scenario === 'ordinary renewal') await page.screenshot({ path: info.outputPath('document-renewal-1440.png') });
      expect(attempts).toBe(scenario === 'concurrent edit' ? 2 : 1);
    } finally {
      await api.dispose();
    }
  });
}
