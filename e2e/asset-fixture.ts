import { expect, type APIRequestContext, type PlaywrightTestArgs, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';

export const photo = {
  name: 'fictional-asset.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};

export async function call(api: APIRequestContext, path: string, data?: unknown, status = data === undefined ? 200 : 201) {
  const response = data === undefined ? await api.get(path) : await api.post(path, { data });
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

export async function attach(api: APIRequestContext, docType: string, docId: string) {
  const response = await api.post('/api/files', { multipart: { docType, docId, file: photo } });
  expect(response.status(), await response.text()).toBe(201);
}

export async function withAsset(
  { page, request, playwright }: Pick<PlaywrightTestArgs & PlaywrightWorkerArgs, 'request' | 'playwright' | 'page'>, info: TestInfo,
  exercise: (fixture: {
    api: APIRequestContext; path: string; detail: () => Promise<any>; holder: { custodianType: string; custodianUserId: string };
    to: { id: string }; today: string;
  }) => Promise<void>,
) {
  const base = info.project.use.baseURL;
  if (!base || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname))
    throw new Error('Use an isolated local ERP for equipment checks.');
  const credentials = {
    phone: process.env.E2E_OWNER_PHONE ?? '9800000001',
    password: process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123',
  };
  const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Local asset transfer fixture' } });
  expect(login.status()).toBe(200);
  const api = await playwright.request.newContext({
    baseURL: info.project.use.baseURL,
    extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken },
  });
  try {
    const run = Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const owner = await call(api, '/api/me');
    const site = (suffix: string) => call(api, '/api/projects', {
      code: 'AT' + suffix + '-' + run, name: 'Fictional tool site ' + suffix + ' ' + run, type: 'turnkey', siteAddress: 'Fictional site, Bhopal', stateCode: '23',
    });
    const from = await site('A'), to = await site('B');
    const holder = { custodianType: 'user', custodianUserId: owner.id };
    const asset = await call(api, '/api/assets', {
      source: 'direct', name: 'Fictional mixer ' + run, category: 'tool', qty: 2,
      costPaise: 15000, acquiredOn: today, projectId: from.id, ...holder,
    });
    const path = '/assets/' + asset.id;
    const detail = () => call(api, '/api' + path);
    await page.goto('/login');
    await page.getByLabel('Phone number').fill(credentials.phone);
    await page.getByLabel('Password', { exact: true }).fill(credentials.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await exercise({ api, path, detail, holder, to, today });
  } finally {
    await api.dispose();
  }
}
