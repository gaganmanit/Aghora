import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 10000, viewport: { width: 390, height: 844 } });

test('a new escalation recipient can open the exact overdue document without reopening the case', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_P4_RECORDS !== 'disposable-company', 'Requires disposable local records.');
  const { request, today } = await localCompany(page, baseURL);
  const suffix = randomUUID().slice(0, 8);
  const title = 'Example site insurance ' + suffix;
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const upload = await page.request.post('/api/dms/documents', {
    maxRedirects: 0, headers: { authorization: 'Bearer ' + token },
    multipart: { meta: JSON.stringify({
      title, category: 'statutory', allowedRoles: ['owner'],
      expiryDate: new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10),
    }), file: { ...photo, name: 'fictional-policy.png' } },
  });
  expect(upload.status()).toBe(201);
  const doc = (await upload.json()).id as string;
  const name = 'Renewal review ' + suffix;
  const input = {
    name, source: 'document_expiry', condition: 'statutory', active: true,
    level1Hours: 0, level2Hours: 0, level3Hours: 0,
    level1Role: 'accountant', level2Role: 'manager', level3Role: 'manager',
  };
  const rule = await request('escalations/rules', input);
  const endpoint = 'escalations/rules/' + rule.id;
  try {
    const evaluate = () => request('escalations/evaluate', {});
    const cases = async () => (await request<{ ruleId: string; entityId: string; id: string; level: number }[]>('escalations/tickets'))
      .filter(r => r.ruleId === rule.id && r.entityId === doc);
    await evaluate();
    const [ticket] = await cases();
    expect(ticket?.level).toBe(3);
    const notices = async () => (await request<{ items: { entityId: string; link: string; title: string }[] }>('notifications?limit=50'))
      .items.filter(row => row.entityId === ticket!.id);
    // Pass 11, 4.6: no manager may see this owner-only document, so the level-3 alert goes to the owner.
    expect(await notices()).toMatchObject([{ link: '/documents?doc=' + doc, title: expect.stringContaining('(no active manager: sent to the owner)') }]);
    await request(endpoint, { ...input, level3Role: 'owner' }, 'PUT');
    await evaluate();
    await evaluate();
    expect(await cases()).toEqual([ticket]);
    expect(await notices()).toMatchObject([{ link: '/documents?doc=' + doc, title: expect.stringContaining(title) }]);
    await page.goto('/notifications');
    const notice = page.getByRole('region', { name: 'Notification list' }).getByRole('button').filter({ hasText: name }).filter({ hasText: title });
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('document-handoff-390.png') });
    await notice.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('doc')).toBe(doc);
    await expect(page.getByRole('dialog').getByText(title, { exact: true }).first()).toBeVisible();
  } finally {
    await request(endpoint, { ...input, active: false }, 'PUT');
    await request('dms/documents/' + doc, { archived: true }, 'PATCH');
  }
});
