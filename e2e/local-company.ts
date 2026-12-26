import { expect, type Page } from '@playwright/test';

type Entity = { id: string };

// Synthetic fixtures use a separate local company, independently of any live ERP.
export async function localCompany(page: Page, baseURL: string | undefined) {
  if (!baseURL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(baseURL)) throw Error('Requires loopback ERP');
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const phone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  expect(phone).toBe('9800000001');
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(new URL(page.url()).origin).toBe(origin);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const request = async <T = Entity>(path: string, data?: object, method = data ? 'POST' : 'GET'): Promise<T> => {
    const r = await page.request.fetch('/api/' + path, {
      method, maxRedirects: 0, data, headers: { authorization: 'Bearer ' + token },
    });
    expect(r.ok(), method + ' ' + path + ' returned ' + r.status()).toBeTruthy();
    return r.json();
  };
  const settings = await request<{ key: string; value: unknown }[]>('settings');
  const value = (k: string) => settings.find(row => row.key === k)?.value;
  expect(value('company.gstin')).toBe('23AAAFA1234B1Z9');
  expect(value('approval.owner_self_approve')).toBe(true);
  expect(await request('me')).toMatchObject({ phone, role: 'owner', active: true, ssoUsername: null });

  const photo = async (docType: string, docId: string) => {
    const upload = await page.request.post('/api/files', {
      maxRedirects: 0, headers: { authorization: 'Bearer ' + token }, multipart: {
        docType, docId, file: { name: 'local-fixture.png', mimeType: 'image/png',
          buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') },
      },
    });
    expect(upload.status()).toBe(201);
  };
  const { asOf: today } = await request<{ asOf: string }>('sales/summary');
  return { request, photo, today };
}
