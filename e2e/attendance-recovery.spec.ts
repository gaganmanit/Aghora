import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

// Every account, project and attendance row below is a disposable local fixture.
test.use({ actionTimeout: 15_000 });
test.beforeEach(({ baseURL }) => {
  if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
    throw new Error('Attendance recovery requires the isolated local ERP.');
  }
});

type Worker = { id: string; name: string };
type Grid = { labourers: { partyId: string; days: Record<string, { status: string; otHours: string; locked: boolean }> }[] };
async function call<T>(office: APIRequestContext, path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await office.fetch(path, { method, ...(data === undefined ? {} : { data }) });
  if (!response.ok()) throw new Error(`Local fixture ${method} ${path} returned ${response.status()}`);
  return response.json();
}
async function fixture(page: Page, info: TestInfo, geofence = false) {
  const run = Date.now().toString(36) + info.workerIndex;
  const phone = '96' + Date.now().toString().slice(-8);
  const password = 'local-only-recovery-123';
  const session = await page.request.post('/api/auth/login', {
    data: {
      phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
      password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
      device: 'Local attendance recovery fixture',
    },
  });
  if (!session.ok()) throw new Error(`Local fixture sign-in returned ${session.status()}`);
  const token = (await session.json()).accessToken;
  // A separate request context holds the office session while the browser signs in as a supervisor.
  const { request } = await import('@playwright/test');
  const api = await request.newContext({ baseURL: info.project.use.baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const project = await call<{ id: string; code: string }>(api, '/api/projects', 'POST', {
    code: 'ARC-' + run.toUpperCase(),
    name: 'Attendance recovery ' + run,
    type: 'turnkey',
    stateCode: '23',
    siteAddress: 'Disposable attendance site, Bhopal',
    ...(geofence ? { geofenceLat: 23.2599, geofenceLng: 77.4126, geofenceRadiusM: 200 } : {}),
  });
  const first = await call<Worker>(api, '/api/parties', 'POST', {
    type: 'labour',
    name: 'Recovery mason ' + run,
    dailyRatePaise: 80000,
    trade: 'Mason',
  });
  const second = await call<Worker>(api, '/api/parties', 'POST', {
    type: 'labour',
    name: 'Recovery helper ' + run,
    dailyRatePaise: 60000,
    trade: 'Helper',
  });
  const user = await call<{ id: string }>(api, '/api/users', 'POST', {
    name: 'Recovery supervisor ' + run,
    role: 'supervisor',
    phone,
    password,
  });
  await call(api, `/api/users/${user.id}/projects`, 'PUT', { projectIds: [project.id] });
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const attendance = `/api/projects/${project.id}/attendance/${day}`;
  const grid = `/api/projects/${project.id}/attendance?from=${day}&to=${day}`;
  await call(api, attendance, 'PUT', { entries: [{ partyId: first.id, status: 'P', otHours: '0.5' }] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto('/labour');
  await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(project.id);
  await expect(page.getByRole('button', { name: first.name + ' present', exact: true })).toHaveAttribute('aria-pressed', 'true');
  return { api, project, first, second, day, attendance, grid, user };
}
function saveResponse(page: Page, path: string) {
  return page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === 'PUT');
}
async function exactGrid(api: APIRequestContext, grid: string, id: string, day: string) {
  return (await call<Grid>(api, grid)).labourers.find((w) => w.partyId === id)?.days[day];
}

test('recovers a rejected phone save after a wage sheet locks one worker and preserves the other edit', async ({ page }, info) => {
  const f = await fixture(page, info);
  try {
    await page.getByRole('button', { name: f.first.name + ' half day', exact: true }).click();
    await page.getByRole('button', { name: f.first.name + ' less overtime', exact: true }).click();
    await page.getByRole('button', { name: f.second.name + ' present', exact: true }).click();
    await page.getByRole('button', { name: f.second.name + ' more overtime', exact: true }).click();
    await call(f.api, '/api/wage-sheets', 'POST', { projectId: f.project.id, from: f.day, to: f.day });
    const refused = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (2)', exact: true }).click();
    expect((await refused).status()).toBe(409);
    const review = page.getByRole('region', { name: f.first.name + ' attendance review', exact: true });
    // The persisted value must be shown in disabled controls, alongside the rejected edit for review.
    await expect(page.getByRole('button', { name: f.first.name + ' present', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel(f.first.name + ' overtime hours', { exact: true })).toHaveText('OT 0.5 h');
    await expect(review).toContainText('Present · OT 0.5 h · No task');
    await expect(review).toContainText('Half day · OT 0.0 h · No task');
    await expect(review.getByRole('button', { name: 'Use my edit', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: f.first.name + ' half day', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: f.second.name + ' present', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const retry = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
    const response = await retry;
    expect(response.status()).toBe(200);
    const entries = response.request().postDataJSON().entries;
    expect(entries).toEqual([{ partyId: f.second.id, status: 'P', otHours: '0.5', taskId: null, expected: null }]);
    await expect(review).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save attendance', exact: true })).toBeDisabled();
    expect(await exactGrid(f.api, f.grid, f.first.id, f.day)).toMatchObject({ status: 'P', otHours: '0.5', locked: true });
    expect(await exactGrid(f.api, f.grid, f.second.id, f.day)).toMatchObject({ status: 'P', otHours: '0.5', locked: false });
    await page.setViewportSize({ width: 320, height: 740 });
    await review.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.screenshot({ path: info.outputPath('attendance-locked-review-mobile.png') });
    await review.getByRole('button', { name: 'Keep saved', exact: true }).click();
    await expect(review).toHaveCount(0);
    // Once the remaining edited worker also locks, a retry cannot send an empty attendance batch.
    await page.getByRole('button', { name: f.second.name + ' half day', exact: true }).click();
    await call(f.api, '/api/wage-sheets', 'POST', { projectId: f.project.id, from: f.day, to: f.day });
    const again = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
    expect((await again).status()).toBe(409);
    const last = page.getByRole('region', { name: f.second.name + ' attendance review', exact: true });
    await expect(last).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save attendance', exact: true })).toBeDisabled();
    await last.getByRole('button', { name: 'Keep saved', exact: true }).click();
    await expect(last).toHaveCount(0);
    const supervisorToken = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken);
    const restricted = await page.request.get(f.grid, { headers: { authorization: `Bearer ${supervisorToken}` } });
    expect(restricted.status()).toBe(200);
    const publicGrid = await restricted.json();
    for (const worker of publicGrid.labourers) {
      expect(worker).not.toHaveProperty('dailyRatePaise');
      expect(worker.days[f.day]).not.toHaveProperty('wageSheetId');
    }
  } finally {
    await f.api.dispose();
  }
});

test('reviews another editor’s saved attendance before explicitly retrying a retained draft', async ({ page }, info) => {
  const f = await fixture(page, info);
  try {
    await page.getByRole('button', { name: f.first.name + ' half day', exact: true }).click();
    await call(f.api, f.attendance, 'PUT', { entries: [{ partyId: f.first.id, status: 'P', otHours: '2.0' }] });
    const refused = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
    const failure = await refused;
    expect(failure.status()).toBe(409);
    expect((await failure.json()).code).toBe('ATTENDANCE_CHANGED');
    const review = page.getByRole('region', { name: f.first.name + ' attendance review', exact: true });
    await expect(review).toContainText('Present · OT 2.0 h · No task');
    await expect(review).toContainText('Half day · OT 0.5 h · No task');
    await expect(page.getByRole('button', { name: f.first.name + ' present', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 1440, height: 950 });
    await review.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('attendance-changed-review-desktop.png') });
    await review.getByRole('button', { name: 'Use my edit', exact: true }).click();
    await expect(review).toHaveCount(0);
    const retry = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
    const saved = await retry;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON().entries).toEqual([
      {
        partyId: f.first.id,
        status: 'H',
        otHours: '0.5',
        taskId: null,
        expected: { status: 'P', otHours: '2.0', taskId: null },
      },
    ]);
    expect(await exactGrid(f.api, f.grid, f.first.id, f.day)).toMatchObject({ status: 'H', otHours: '0.5', locked: false });
    await page.reload();
    await expect(page.getByRole('button', { name: f.first.name + ' half day', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await f.api.dispose();
  }
});

test('restores an unsaved phone draft after connection loss and reload and saves only on request', async ({ page }, info) => {
  const f = await fixture(page, info);
  try {
    await page.getByRole('button', { name: f.first.name + ' half day', exact: true }).click();
    await page.getByRole('button', { name: f.first.name + ' more overtime', exact: true }).click();
    await expect(page.getByLabel(f.first.name + ' overtime hours', { exact: true })).toHaveText('OT 1.0 h');
    // WebKit can forward the API request through the installed worker past a page route.
    // Disconnect the whole phone and independently check the office copy.
    await page.context().setOffline(true);
    try {
      await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
      await expect(page.getByRole('alert').first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Saving…' })).toHaveCount(0);
      expect(await exactGrid(f.api, f.grid, f.first.id, f.day)).toMatchObject({ status: 'P', otHours: '0.5' });
    } finally {
      await page.context().setOffline(false);
    }
    let writes = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === f.attendance && request.method() === 'PUT') writes += 1;
    });
    page.once('dialog', (dialog) => dialog.accept());
    await page.reload();
    await expect(page.getByText('Unsaved attendance restored', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: f.first.name + ' half day', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel(f.first.name + ' overtime hours', { exact: true })).toHaveText('OT 1.0 h');
    await expect(page.getByRole('button', { name: 'Save attendance (1)', exact: true })).toBeEnabled();
    expect(writes).toBe(0);
    expect(await exactGrid(f.api, f.grid, f.first.id, f.day)).toMatchObject({ status: 'P', otHours: '0.5' });
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('attendance-restored-mobile.png') });
    const retry = saveResponse(page, f.attendance);
    await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
    expect((await retry).status()).toBe(200);
    expect(writes).toBe(1);
    expect(await exactGrid(f.api, f.grid, f.first.id, f.day)).toMatchObject({ status: 'H', otHours: '1.0' });
    await expect(page.getByRole('button', { name: 'Save attendance', exact: true })).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('button', { name: f.first.name + ' half day', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Unsaved attendance restored', { exact: true })).toHaveCount(0);
    expect(writes).toBe(1);
  } finally {
    await f.api.dispose();
  }
});

test.describe('phone location and the attendance record', () => {
  test.use({ permissions: ['geolocation'], serviceWorkers: 'block' });
  for (const mark of ['inside', 'outside', 'unavailable'] as const) {
    test('records a supervisor mark when the reported position is ' + mark, async ({ page, context }, info) => {
      const coords = { latitude: mark === 'outside' ? 23.2699 : 23.2599, longitude: 77.4126, accuracy: 15 };
      await context.setGeolocation(mark === 'unavailable' ? null : coords);
      const f = await fixture(page, info, true);
      try {
        await page.getByRole('button', { name: f.second.name + ' present', exact: true }).click();
        const reply = saveResponse(page, f.attendance);
        await page.getByRole('button', { name: 'Save attendance (1)', exact: true }).click();
        const saved = await reply;
        expect(saved.status()).toBe(200);
        const draft = saved.request().postDataJSON();
        const result = await saved.json();
        if (mark === 'unavailable') {
          expect(draft).not.toHaveProperty('lat');
          expect(draft).not.toHaveProperty('lng');
          expect(result.distanceM).toBeNull();
        } else {
          expect(draft).toMatchObject({ lat: coords.latitude, lng: coords.longitude });
          if (mark === 'inside') expect(result.distanceM).toBe(0);
          else {
            expect(result.distanceM).toBeGreaterThan(1000);
            expect(result.distanceM).toBeLessThan(1200);
          }
        }
        expect(result.outsideGeofence).toEqual(mark === 'outside' ? [f.second.id] : []);
        expect(await exactGrid(f.api, f.grid, f.second.id, f.day)).toMatchObject({ status: 'P', outsideGeofence: mark === 'outside' });
        const status = page.getByRole('status').filter({ hasText: 'Attendance saved' });
        await expect(status).toBeVisible();
        if (mark === 'outside') {
          await expect(status).toContainText('Marked from outside the site');
          await expect(status).toContainText(f.second.name);
          await status.scrollIntoViewIfNeeded();
          await page.screenshot({ path: info.outputPath('attendance-location-390.png') });
        } else await expect(status).not.toContainText('Marked from outside the site');
      } finally {
        await f.api.dispose();
      }
    });
  }
});

test('keeps a drafted task on its original site after reassignment and reconnect', async ({ page, context }, info) => {
  const f = await fixture(page, info);
  try {
    const path = '/api/projects/' + f.project.id + '/tasks';
    const alt = await call<{ id: string }>(f.api, '/api/projects', 'POST', {
      code: 'AL-' + f.project.code.slice(4),
      name: 'Additional site ' + f.project.code,
      type: 'turnkey',
      stateCode: '23',
      siteAddress: 'Separate test site',
    });
    const assignments = '/api/users/' + f.user.id + '/projects';
    const change = (projectIds: string[]) => call(f.api, assignments, 'PUT', { projectIds });
    await page.goto('/labour/tasks');
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const name = dialog.getByLabel('Name', { exact: true });
    await name.fill('Review original shuttering');
    const posts: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.endsWith('/tasks') && r.method() === 'POST') posts.push(u.pathname);
    });
    const save = dialog.getByRole('button', { name: 'Add task', exact: true });
    await change([alt.id]);
    await context.setOffline(true);
    const reload = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/projects' && r.request().method() === 'GET', { timeout: 9000 });
    await page.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await reload;
    await expect(dialog.getByText('Original site needs review', { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(name).toHaveValue('Review original shuttering');
    await expect(dialog.getByRole('button', { name: 'Check original site' })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.screenshot({ path: info.outputPath('task-reassignment-1440.png') });
    await change([alt.id, f.project.id]);
    await dialog.getByRole('button', { name: 'Check original site' }).click();
    await dialog.getByRole('button', { name: 'Continue on original site' }).click();
    expect(posts).toEqual([]);
    await save.click();
    await expect(dialog).toBeHidden();
    expect(posts).toEqual([path]);
    expect(await call(f.api, path)).toMatchObject([{ name: 'Review original shuttering' }]);
    expect(await call(f.api, '/api/projects/' + alt.id + '/tasks')).toEqual([]);
  } finally {
    await context.setOffline(false);
    await f.api.dispose();
  }
});
