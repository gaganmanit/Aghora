import { expect, test } from '@playwright/test';
import { attach, call, photo, withAsset } from './asset-fixture';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

test('retains a submitted write-off after transfer and lets the office send it back without charging the new site', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ api, path, detail, holder, to, today }) => {
    const asset = await detail();
    const draft = await call(api, '/api/asset-writeoffs', {
      assetId: asset.id, qty: 1, reason: 'lost', note: 'Fictional loss at the original site', writeoffDate: today,
    });
    await attach(api, 'asset_writeoff', draft.id);
    const url = '/api/asset-writeoffs/' + draft.id;
    await call(api, url + '/submit', {}, 200);
    const route = '/assets/write-offs/' + draft.id;
    await page.goto(route);
    const approve = page.getByRole('button', { name: 'Approve write-off', exact: true });
    await approve.click();
    await call(api, '/api' + path + '/transfer', { date: today, toProjectId: to.id, ...holder }, 200);
    const actions: string[] = [];
    page.on('request', req => {
      const endpoint = new URL(req.url()).pathname;
      if (req.method() === 'POST' && endpoint.startsWith(url)) actions.push(endpoint.slice(url.length));
    });
    const dialog = page.getByRole('dialog');
    const response = page.waitForResponse(r => new URL(r.url()).pathname === url + '/approve');
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    const refused = await response;
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe('ASSET_WRITEOFF_STALE');
    const stale = page.getByText('Write-off belongs to an earlier site assignment', { exact: true });
    await expect(stale).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(approve).toHaveCount(0);
    await expect(page.getByText('Fictional loss at the original site', { exact: true })).toBeVisible();
    const reject = page.getByRole('button', { name: 'Reject', exact: true });
    await expect(reject).toBeVisible();
    const pending = await call(api, url);
    expect(pending).toMatchObject({ projectId: asset.projectId, status: 'submitted', journalEntryId: null, stale: true });
    expect(pending.attachments).toHaveLength(1);
    expect(await detail()).toMatchObject({ projectId: to.id, qty: 2, costPaise: 15000 });
    expect(actions).toEqual(['/approve']);
    await page.reload();
    await expect(stale).toBeVisible();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await stale.evaluate(el => el.scrollIntoView({ block: 'center' }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath('writeoff-transfer-' + width + '.png'), animations: 'disabled' });
    }
    await reject.click();
    await dialog.getByRole('textbox').fill('Review at the assigned location.');
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send for approval', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    expect(actions).toEqual(['/approve', '/reject']);
    expect(await call(api, url)).toMatchObject({ status: 'draft', stale: true, journalEntryId: null });
    expect(await detail()).toMatchObject({ projectId: to.id, qty: 2, costPaise: 15000 });
  });
});

test('submits a fresh write-off at the destination and reverses it after the equipment returns', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ api, path, detail, holder, to, today }) => {
    const before = await detail();
    const moved = await call(api, '/api' + path + '/transfer', { date: today, toProjectId: to.id, ...holder }, 200);
    await page.goto(path);
    await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Write off', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Pieces (of 2)').fill('1');
    await dialog.getByLabel('What happened').fill('Fictional tool lost after arrival');
    await dialog.locator('input[type="file"]').setInputFiles(photo);
    const requestBody = page.waitForRequest(r => new URL(r.url()).pathname === '/api/asset-writeoffs' && r.method() === 'POST');
    await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
    expect((await requestBody).postDataJSON()).toMatchObject({
      assetId: before.id, qty: 1, expectedProjectId: to.id, expectedTransferId: moved.transferId,
    });
    await expect(page).toHaveURL(/\/assets\/write-offs\/[\da-f-]+$/);
    const url = '/api/asset-writeoffs/' + new URL(page.url()).pathname.split('/').at(-1);
    expect(await call(api, url)).toMatchObject({ projectId: to.id, status: 'submitted', stale: false });
    await page.getByRole('button', { name: 'Approve write-off', exact: true }).click();
    await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
    const reverse = page.getByRole('button', { name: 'Cancel and reverse', exact: true });
    await expect(reverse).toBeVisible();
    expect(await detail()).toMatchObject({ projectId: to.id, qty: 1, costPaise: 7500 });
    await call(api, '/api' + path + '/transfer', { date: today, toProjectId: before.projectId, ...holder }, 200);
    await page.reload();
    await reverse.click();
    await dialog.getByRole('textbox').fill('Fictional missing tool returned.');
    await dialog.getByRole('button', { name: 'Cancel write-off', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(reverse).toHaveCount(0);
    expect(await call(api, url)).toMatchObject({ projectId: to.id, status: 'cancelled' });
    expect(await detail()).toMatchObject({ projectId: before.projectId, qty: 2, costPaise: 15000 });
  });
});

test('finishes a saved loss report after the second file fails without creating another write-off', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ api, path, detail }) => {
    const asset = await detail();
    await page.goto(path);
    await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Write off', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Pieces (of 2)').fill('1');
    await dialog.getByLabel('What happened').fill('Fictional report with two attachments');
    const picker = dialog.locator('input[type="file"]');
    await picker.setInputFiles(photo);
    await picker.setInputFiles({ ...photo, name: 'fictional-report.png' });
    const uploads: string[] = [], writes: string[] = [];
    await page.route('**/api/files', async route => {
      const file = route.request().postDataBuffer()?.toString('latin1').match(/filename="([^"]+)"/)?.[1];
      uploads.push(file ?? 'unknown');
      if (uploads.length === 2) return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Fictional interrupted upload' } });
      await route.continue();
    });
    page.on('request', r => {
      const endpoint = new URL(r.url()).pathname;
      if (r.method() === 'POST' && endpoint.startsWith('/api/asset-writeoffs')) writes.push(endpoint);
    });
    await dialog.getByRole('button', { name: 'Send for approval', exact: true }).click();
    const saved = dialog.getByRole('link', { name: 'Open saved write-off', exact: true });
    await expect(saved).toBeVisible();
    const href = await saved.getAttribute('href');
    expect(href).toMatch(/^\/assets\/write-offs\/[\da-f-]+$/);
    const id = href!.split('/').at(-1);
    const url = '/api/asset-writeoffs/' + id;
    expect(await call(api, url)).toMatchObject({ assetId: asset.id, status: 'draft', attachments: [{ filename: photo.name }] });
    await expect(dialog.getByRole('img', { name: 'Photo 2' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Check status', exact: true }).click();
    const finish = dialog.getByRole('button', { name: 'Finish saved write-off', exact: true });
    await expect(finish).toBeVisible();
    expect(writes).toEqual(['/api/asset-writeoffs']);
    expect(uploads).toEqual([photo.name, 'fictional-report.png']);
    await finish.click();
    await expect(page).toHaveURL(new RegExp('/assets/write-offs/' + id + '$'));
    expect(writes).toEqual(['/api/asset-writeoffs', url + '/submit']);
    expect(uploads).toEqual([photo.name, 'fictional-report.png', 'fictional-report.png']);
    const pending = await call(api, url);
    expect(pending).toMatchObject({ status: 'submitted', qty: 1, journalEntryId: null });
    expect(pending.attachments.map((f: { filename: string }) => f.filename).sort()).toEqual([photo.name, 'fictional-report.png'].sort());
    expect(await detail()).toMatchObject({ qty: 2, costPaise: 15000 });
  });
});
