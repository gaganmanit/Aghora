import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 15000 });

test('an old owner tab cannot sign revised JV evidence or release its payment gate', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
  const { request, photo } = await localCompany(page, baseURL);
  const code = randomUUID().slice(0, 8).toUpperCase();
  const credentials = { phone: '97' + String(Date.now()).slice(-8), password: 'fixture-manager-' + randomUUID() };
  await request('users', { ...credentials, name: 'Fictional manager ' + code, role: 'manager' });
  const login = await page.request.post('/api/auth/login', { data: { ...credentials, device: 'Fictional JV review' }, maxRedirects: 0 });
  expect(login.status()).toBe(200);
  const headers = { authorization: 'Bearer ' + (await login.json()).accessToken };
  const parcel = await request<{ id: string; approvals: { id: string; kind: string }[] }>('jv', {
    name: 'Sample parcel ' + code,
    village: 'Example',
    district: 'Bhopal',
    khasraNos: 'SAMPLE',
    areaSqft: '1000',
    shareModel: 'area',
    ownerShareBps: 4000,
    status: 'active',
    depositPaise: 1000000,
    landowners: [{ name: 'Sample owner ' + code, shareBps: 10000 }],
    tranches: [{ name: 'Initial deposit', kind: 'deposit', amountPaise: 1000000, requires: ['title_search'] }],
  });
  const id = parcel.approvals.find((a) => a.kind === 'title_search')!.id;
  const path = 'jv/approvals/' + id;
  const round = async (refNo: string) => {
    await request(path, { authorityStatus: 'granted', authority: 'Sample title reviewer', refNo }, 'PATCH');
    await photo('jv_approval', id);
    await request(path + '/submit', {});
    const verified = await page.request.post('/api/' + path + '/verify', { headers, data: {}, maxRedirects: 0 });
    expect(verified.status()).toBe(200);
    return (await verified.json()).updatedAt as string;
  };
  const first = await round('First review ' + code);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + path);
  await expect(page.getByText('First review ' + code, { exact: true })).toBeVisible();
  const approve = page.getByRole('button', { name: 'Final sign-off', exact: true });
  await expect(approve).toBeVisible();
  await request(path + '/reject', { comment: 'Revised papers required' });
  const revised = await round('Revised review ' + code);
  expect(revised).not.toBe(first);
  const attempt = page.waitForResponse((r) => r.url().endsWith('/api/' + path + '/approve') && r.request().method() === 'POST');
  await approve.click();
  const reply = await attempt;
  expect(reply.status()).toBe(409);
  expect(await reply.json()).toMatchObject({ code: 'JV_APPROVAL_CHANGED' });
  expect(reply.request().headers()['if-match']).toBe(JSON.stringify(first));
  await expect(page.getByText('Revised review ' + code, { exact: true })).toBeVisible();
  expect(await request(path)).toMatchObject({ docNo: null, status: 'verified', updatedAt: revised, fileCount: 2 });
  expect(await request('jv/' + parcel.id)).toMatchObject({ tranches: [{ blockedBy: ['title_search'], paidPaise: 0 }] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(approve).toHaveCount(0);
  const review = page.getByRole('button', { name: 'Continue after review' });
  await expect(review).toBeEnabled();
  await page.screenshot({ path: info.outputPath('jv-changed-390.png'), animations: 'disabled' });
  await review.click();
  await expect(approve).toBeVisible();
  expect(await request(path)).toMatchObject({ docNo: null, status: 'verified', updatedAt: revised });
});
