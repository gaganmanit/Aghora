import { expect, test, type Route } from '@playwright/test';

test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname))
    throw new Error('Report recovery requires an isolated local ERP.');
});
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

const photo = {
  name: 'fictional-work.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};

// WebKit omits the selected File bytes when Playwright serializes intercepted multipart bodies.
// Preserve every original field (including the upload key) and restore just that empty fixture part.
// The local-loss scenario retries through the browser natively without this interception.
async function forwardPhoto(route: Route, browser: string) {
  const payload = route.request().postDataBuffer();
  if (!payload || payload.includes(photo.buffer)) return route.fetch();
  expect(browser).toBe('webkit');
  const marker = Buffer.from('Content-Type: image/png\r\n\r\n');
  const position = payload.indexOf(marker);
  expect(position).toBeGreaterThan(0);
  const at = position + marker.length;
  expect(payload.subarray(at, at + 4).toString()).toBe('\r\n--');
  return route.fetch({ postData: Buffer.concat([payload.subarray(0, at), photo.buffer, payload.subarray(at)]) });
}

const cases = {
  saved: 'recovers a site photo already received before disconnection',
  late: 'stores one site photo if identical requests reach the server after the retry save',
  local: 'keeps a local site photo through reconnect and uploads it to the original report',
  submit: 'does not submit another tab’s daily report after a slow photo upload',
  edit: 'keeps a daily report edit through a failed refresh and a concurrent change',
};
for (const [scenario, title] of Object.entries(cases)) test(
  title,
  async ({ page, request, playwright, browserName }, info) => {
    const login = await request.post('/api/auth/login', { data: {
      phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
      password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
      device: 'Local daily report smoke test',
    } });
    expect(login.status()).toBe(200);
    const api = await playwright.request.newContext({
      baseURL: info.project.use.baseURL,
      extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
    });
    try {
      const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
      const project = await api.post('/api/projects', { data: {
        code: 'DR-' + run, name: 'Fictional daily site ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
      } });
      expect(project.status()).toBe(201);
      const projectId = (await project.json()).id;
      const user = { phone: '96' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), password: 'fictional-site-report-1' };
      const staff = await api.post('/api/users', { data: { ...user, name: 'Site supervisor ' + run, role: 'supervisor' } });
      expect(staff.status()).toBe(201);
      const staffId = (await staff.json()).id;
      const assign = await api.put('/api/users/' + staffId + '/projects', { data: { projectIds: [projectId] } });
      expect(assign.status()).toBe(200);
      await page.goto('/login');
      await page.getByLabel('Phone number').fill(user.phone);
      await page.getByLabel('Password', { exact: true }).fill(user.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).not.toHaveURL(/\/login/);
      await page.goto('/dpr/new');
      await expect(page.getByRole('combobox', { name: 'Site', exact: true })).toHaveValue(projectId);
      await page.getByRole('button', { name: 'Add work done', exact: true }).click();
      const work = page.getByLabel('What was done', { exact: true });
      const notes = page.getByLabel('Notes', { exact: true });
      const task = 'Inspected fictional first-floor reinforcement ' + run;
      const note = 'Awaiting the second load ' + run;
      await work.fill(task);
      await notes.fill(note);
      await page.locator('input[type="file"]').setInputFiles(photo);
      const preview = page.getByRole('img', { name: 'Photo 1', exact: true });
      await expect(preview).toBeVisible();

      const writes: string[] = [];
      const versions: string[] = [];
      const images: string[] = [];
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (req.method() !== 'GET' && /^\/api\/(dpr|files)(\/|$)/.test(path)) writes.push(req.method() + ' ' + path);
        if (req.method() === 'PATCH' && path.startsWith('/api/dpr/')) versions.push(req.postDataJSON().expectedUpdatedAt);
        if (req.method() === 'GET' && path.startsWith('/api/files/')) images.push(path);
      });
      if (scenario === 'edit') {
        const save = page.getByRole('button', { name: 'Save draft', exact: true });
        const edit = page.getByRole('button', { name: 'Edit draft', exact: true });
        const created = page.waitForResponse(r => new URL(r.url()).pathname === '/api/dpr' && r.request().method() === 'POST');
        await save.click();
        const draft = await (await created).json();
        const path = '/api/dpr/' + draft.id;
        await expect(page).toHaveURL(new RegExp('/dpr/' + draft.id + '$'));
        await edit.click();
        const entered = 'Inspected again ' + run;
        await notes.fill(entered);
        await page.locator('input[type="file"]').setInputFiles({ ...photo, name: 'second-photo.png' });
        const local = page.getByRole('img', { name: 'Photo 1', exact: true });
        await expect(local).toBeVisible();
        const failRead = (route: import('@playwright/test').Route) => route.request().method() === 'GET'
          ? route.fulfill({ status: 503, json: { code: 'UNAVAILABLE', message: 'Fictional background interruption' } })
          : route.continue();
        await page.route('**' + path, failRead);
        await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
        const retry = page.getByRole('button', { name: 'Retry report check', exact: true });
        await expect(retry).toBeVisible();
        await expect(notes).toHaveValue(entered);
        await expect(local).toBeVisible();
        await expect(save).toBeDisabled();
        await page.unroute('**' + path, failRead);
        await retry.click();
        await expect(retry).toHaveCount(0);
        await expect(notes).toHaveValue(entered);
        await expect(local).toBeVisible();
        expect(writes).toEqual(['POST /api/dpr', 'POST /api/files']);
        const other = await page.context().newPage();
        try {
          await other.goto('/dpr/' + draft.id);
          await other.getByRole('button', { name: 'Edit draft', exact: true }).click();
          await other.getByLabel('Notes', { exact: true }).fill('Other edit ' + run);
          await other.getByRole('button', { name: 'Save draft', exact: true }).click();
          await expect(other.getByRole('button', { name: 'Edit draft', exact: true })).toBeVisible();
        } finally { await other.close(); }
        const result = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'PATCH');
        await save.click();
        const refused = await result;
        expect(refused.status()).toBe(409);
        expect((await refused.json()).code).toBe('DPR_CHANGED');
        await page.getByRole('button', { name: 'Check saved report', exact: true }).click();
        await expect(page.getByRole('link', { name: 'Open saved report', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Continue saved report', exact: true })).toHaveCount(0);
        await expect(notes).toHaveValue(entered);
        await expect(local).toBeVisible();
        await expect(save).toBeDisabled();
        expect(writes).toEqual(['POST /api/dpr', 'POST /api/files', 'PATCH ' + path]);
        expect(versions).toEqual([draft.updatedAt]);
        const current = await (await api.get(path)).json();
        expect(current.notes).toBe('Other edit ' + run);
        expect(current.attachments).toHaveLength(1);
        return;
      }
      if (scenario === 'submit') {
        const other = await page.context().newPage();
        try {
          // Pause only the acknowledgement. The report and its first photo are already saved.
          await page.route('**/api/files', async route => {
            const accepted = await forwardPhoto(route, browserName);
            expect(accepted.status()).toBe(201);
            const attachment = await accepted.json();
            await other.goto('/dpr/' + attachment.docId);
            await other.getByRole('button', { name: 'Edit draft', exact: true }).click();
            await other.getByLabel('Notes', { exact: true }).fill('Updated from another tab ' + run);
            await other.getByRole('button', { name: 'Save draft', exact: true }).click();
            await expect(other.getByRole('button', { name: 'Edit draft', exact: true })).toBeVisible();
            await route.fulfill({ response: accepted });
          }, { times: 1 });
          const created = page.waitForResponse(r => new URL(r.url()).pathname === '/api/dpr' && r.request().method() === 'POST');
          const sent = page.waitForResponse(r => /\/api\/dpr\/[\da-f-]+\/submit$/.test(new URL(r.url()).pathname));
          await page.getByRole('button', { name: 'Submit', exact: true }).click();
          const draft = await (await created).json();
          const refused = await sent;
          expect(refused.status()).toBe(409);
          expect((await refused.json()).code).toBe('DPR_CHANGED');
          expect(refused.request().headers()['if-match']).toBe(JSON.stringify(draft.updatedAt));
          await expect(notes).toHaveValue(note);
          await expect(preview).toBeVisible();
          await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeDisabled();
          expect(writes).toEqual(['POST /api/dpr', 'POST /api/files', 'POST /api/dpr/' + draft.id + '/submit']);
          const detail = await (await api.get('/api/dpr/' + draft.id)).json();
          expect(detail).toMatchObject({ status: 'draft', notes: 'Updated from another tab ' + run });
          expect(detail.attachments).toHaveLength(1);
          return;
        } finally { await other.close(); }
      }
      const savedPhoto = scenario === 'saved';
      let uploadedId = '';
      await page.route('**/api/files', async route => {
        if (savedPhoto) {
          const response = await forwardPhoto(route, browserName);
          expect(response.status()).toBe(201);
          uploadedId = (await response.json()).id;
        }
        await route.abort('failed');
      }, { times: 1 });
      const created = page.waitForResponse(r => new URL(r.url()).pathname === '/api/dpr' && r.request().method() === 'POST');
      const interrupted = page.waitForEvent('requestfailed', req => new URL(req.url()).pathname === '/api/files');
      const submit = page.getByRole('button', { name: 'Submit', exact: true });
      await submit.click();
      const draft = await (await created).json();
      await interrupted;
      expect(draft).toMatchObject({ status: 'draft', projectId, createdBy: staffId });
      const url = '/api/dpr/' + draft.id;
      const refetch = page.waitForResponse(r => new URL(r.url()).pathname === '/api/projects/' + projectId + '/dpr-context/' + draft.reportDate);
      await page.context().setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.context().setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      expect(await (await refetch).json()).toMatchObject({ existing: { id: draft.id, status: 'draft' } });
      const check = page.getByRole('button', { name: 'Check saved report', exact: true });
      await expect(check).toBeVisible();
      await expect(work).toHaveValue(task);
      await expect(notes).toHaveValue(note);
      await expect(preview).toBeVisible();
      await expect(submit).toBeDisabled();
      await check.click();
      const resume = page.getByRole('button', { name: 'Continue saved report', exact: true });
      await expect(resume).toBeVisible();
      if (savedPhoto) {
        expect(uploadedId).toBeTruthy();
        expect(images).toContain('/api/files/' + uploadedId);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
          await resume.evaluate(el => el.scrollIntoView({ block: 'center' }));
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          await page.screenshot({ path: info.outputPath('daily-recovery-' + width + '.png'), animations: 'disabled' });
        }
      }
      await resume.click();
      await expect(submit).toBeEnabled();
      if (scenario === 'late') {
        // Replay the same multipart request after PATCH, as when a buffered upload reaches the server late.
        await page.route('**/api/files', async route => {
          const first = await forwardPhoto(route, browserName);
          expect(first.status()).toBe(201);
          uploadedId = (await first.json()).id;
          const repeated = await forwardPhoto(route, browserName);
          expect(repeated.status()).toBe(200);
          expect((await repeated.json()).id).toBe(uploadedId);
          await route.fulfill({ response: repeated });
        }, { times: 1 });
      }
      expect(writes).toEqual(['POST /api/dpr', 'POST /api/files']);
      await notes.fill('Reviewed on site ' + run);
      await submit.click();
      await expect(page).toHaveURL(new RegExp('/dpr/' + draft.id + '$'));
      await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
      expect(writes).toEqual(['POST /api/dpr', 'POST /api/files', 'PATCH ' + url, ...(savedPhoto ? [] : ['POST /api/files']), 'POST ' + url + '/submit']);
      expect(versions).toEqual([draft.updatedAt]);
      const detail = await (await api.get(url)).json();
      expect(detail).toMatchObject({ status: 'submitted', projectId, notes: 'Reviewed on site ' + run, work: [{ activity: task }] });
      expect(detail.attachments).toHaveLength(1);
      if (savedPhoto || scenario === 'late') expect(detail.attachments[0].id).toBe(uploadedId);
    } finally {
      await api.dispose();
    }
  },
);
