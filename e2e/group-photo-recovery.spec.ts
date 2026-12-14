import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000,
  geolocation: { latitude: 23.2599, longitude: 77.4126 }, permissions: ['geolocation'] });

type SavedPhoto = { id: string; filename: string; size: number; uploadedBy: string };
type DayReply = { day: { id: string; projectId: string; date: string; open: boolean; attachments: SavedPhoto[] } | null };
type Observation = { requestId: string; docId: string; operatorId: string; filename: string; saved?: SavedPhoto; status?: number };

test('checks a committed group photo and continues the original batch without a duplicate', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  await page.setViewportSize({ width: 390, height: 844 });
  const { request, today } = await localCompany(page, baseURL);
  const operator = (await request('me')).id;
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const project = await request('projects', { code: 'GPR-' + suffix, name: 'Example group photo site ' + suffix,
    type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23' });
  const path = 'projects/' + project.id + '/attendance/' + today + '/day';
  const readDay = () => request<DayReply>(path);
  expect(await readDay()).toEqual({ day: null });
  const uploads: Observation[] = [], saved: Observation[] = [], checks: URL[] = [], dayWrites: unknown[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname === '/api/' + path) dayWrites.push(req.postDataJSON());
    if (req.method() === 'GET' && url.pathname.startsWith('/api/files/requests/')) checks.push(url);
  });
  await page.exposeFunction('observeGroupPhotoUpload', (value: Observation) => {
    if (value.saved) saved.push(value);
    else uploads.push(value);
  });
  // Use the browser's original multipart request: route.fetch can lose file bytes in WebKit.
  await page.addInitScript(() => {
    const observe = (window as Window & { observeGroupPhotoUpload?: (value: Observation) => Promise<void> }).observeGroupPhotoUpload!;
    const send = window.fetch.bind(window);
    let interrupted = false;
    window.fetch = async (input, init) => {
      const address = input instanceof Request ? input.url : String(input);
      if (new URL(address, location.origin).pathname !== '/api/files' || init?.method !== 'POST'
        || !(init.body instanceof FormData) || init.body.get('docType') !== 'attendance_day') return send(input, init);
      const file = init.body.get('file');
      const value = { requestId: String(init.body.get('requestId')), docId: String(init.body.get('docId')),
        operatorId: String(init.body.get('expectedOperatorId')), filename: file instanceof File ? file.name : '' };
      await observe(value);
      const response = await send(input, init);
      if (response.ok) {
        await observe({ ...value, saved: await response.clone().json(), status: response.status });
        if (!interrupted) { interrupted = true; throw new TypeError('Interrupted after saving the first group photo'); }
      }
      return response;
    };
  });
  await page.goto('/labour');
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption(project.id);
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(today);
  const firstName = 'example-group-first-' + suffix + '.png', secondName = 'example-group-second-' + suffix + '.png';
  await page.getByLabel('Group photos', { exact: true }).setInputFiles([
    { ...photo, name: firstName }, { ...photo, name: secondName },
  ]);
  const recovery = page.getByRole('region', { name: 'Group photo recovery' });
  const check = recovery.getByRole('button', { name: 'Check group photos', exact: true });
  await expect(check).toBeEnabled();
  expect(uploads).toHaveLength(1); expect(saved).toHaveLength(1);
  expect(uploads[0]).toMatchObject({ operatorId: operator, filename: firstName });
  expect(uploads[0]!.requestId).toMatch(/^[a-f0-9-]{36}$/i);
  expect(saved[0]).toMatchObject({ status: 201, saved: { filename: firstName, uploadedBy: operator, size: photo.buffer.length } });
  await expect(recovery.getByText(firstName, { exact: true })).toBeVisible();
  await expect(recovery.getByText(secondName, { exact: true })).toBeVisible();
  const interruptedDay = (await readDay()).day!;
  expect(interruptedDay).toMatchObject({ id: uploads[0]!.docId, projectId: project.id, date: today, open: true });
  expect(interruptedDay.attachments).toMatchObject([{ id: saved[0]!.saved!.id, filename: firstName }]);
  expect(dayWrites).toEqual([{ lat: 23.2599, lng: 77.4126, expectedOperatorId: operator }]);
  await check.click();
  const resume = recovery.getByRole('button', { name: 'Continue group photos', exact: true });
  await expect(resume).toBeEnabled();
  await expect(recovery.getByText('The interrupted photo is saved. Continue to finish the remaining photos.')).toBeVisible();
  expect(checks).toHaveLength(1);
  expect(checks[0]!.pathname).toBe('/api/files/requests/' + uploads[0]!.requestId);
  expect(Object.fromEntries(checks[0]!.searchParams)).toEqual({ docType: 'attendance_day', docId: interruptedDay.id, expectedOperatorId: operator });
  expect(uploads).toHaveLength(1); expect((await readDay()).day!.attachments).toHaveLength(1);
  await recovery.scrollIntoViewIfNeeded();
  await expect(check).toBeInViewport(); await expect(resume).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ animations: 'disabled', path: info.outputPath('group-photo-recovery-390.png') });
  await resume.click();
  await expect(recovery).toHaveCount(0);
  await expect(page.getByLabel('Group photos', { exact: true })).toBeAttached();
  const completedDay = (await readDay()).day!;
  expect(completedDay.id).toBe(interruptedDay.id);
  expect(uploads.map(row => row.filename)).toEqual([firstName, secondName]);
  expect(new Set(uploads.map(row => row.requestId)).size).toBe(2);
  expect(uploads.every(row => row.docId === interruptedDay.id && row.operatorId === operator)).toBe(true);
  expect(saved).toHaveLength(2); expect(saved.every(row => row.status === 201)).toBe(true);
  expect(completedDay.attachments).toHaveLength(2);
  expect(new Set(completedDay.attachments.map(row => row.id)).size).toBe(2);
  expect(completedDay.attachments.map(row => row.filename).sort()).toEqual([firstName, secondName].sort());
  expect(new Set(completedDay.attachments.map(row => row.id))).toEqual(new Set(saved.map(row => row.saved!.id)));
  expect(dayWrites).toHaveLength(1);
});
