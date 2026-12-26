import { expect, test } from '@playwright/test';
import { attach, call, withAsset } from './asset-fixture';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

test('confirms a lost settlement response, reopens a cancelled receipt and records one owner waiver', async ({ page, request, playwright }, info) => {
  await withAsset({ page, request, playwright }, info, async ({ api, detail, today }) => {
    const asset = await detail();
    const run = asset.id.slice(0, 8);
    const contractor = await call(api, '/api/parties', { type: 'contractor', name: 'Fictional recovery ' + run });
    const staff = async (role: 'manager' | 'accountant') => {
      const phone = '97' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
      const password = 'fixture-recovery-' + run;
      await call(api, '/api/users', { name: 'Fictional ' + role + ' ' + run, phone, password, role });
      const login = await request.post('/api/auth/login', { data: { phone, password, device: 'Isolated contractor recovery check' } });
      expect(login.status()).toBe(200);
      return playwright.request.newContext({ baseURL: info.project.use.baseURL,
        extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken } });
    };
    const manager = await staff('manager');
    const maker = await staff('accountant');
    try {
      const loss = await call(manager, '/api/asset-writeoffs', {
        assetId: asset.id, qty: 1, reason: 'lost', note: 'Fictional loss during transit', writeoffDate: today, contractorId: contractor.id,
      });
      await attach(manager, 'asset_writeoff', loss.id);
      const report = '/api/asset-writeoffs/' + loss.id;
      await call(manager, report + '/submit', {}, 200);
      await call(api, report + '/approve', {}, 200);
      const list = '/api/wastage/recoveries?contractorId=' + contractor.id;
      const [recovery] = await call(api, list);
      expect(recovery).toMatchObject({ amountPaise: 7500, status: 'open', sourceId: loss.id });
      const accounts = await call(api, '/api/accounts');
      const ledger = (key: string) => accounts.find((a: { systemKey: string }) => a.systemKey === key).id;
      const receipt = await call(maker, '/api/vouchers', {
        type: 'receipt', projectId: asset.projectId, date: today, narration: 'Fictional loss receipt',
        lines: [{ accountId: ledger('1110'), debitPaise: 7500 }, { accountId: ledger('5310'), creditPaise: 7500 }],
      });
      await attach(maker, 'voucher', receipt.id);
      const voucher = '/api/vouchers/' + receipt.id;
      await call(maker, voucher + '/submit', {}, 200);
      await call(manager, voucher + '/verify', {}, 200);
      const posted = await call(api, voucher + '/approve', {}, 200);

      await page.goto('/stock-control/recoveries');
      const filter = page.getByRole('combobox', { name: 'Contractor', exact: true });
      await filter.selectOption(contractor.id);
      await page.getByRole('button', { name: 'Mark recovered', exact: true }).click();
      const dialog = page.getByRole('dialog');
      const input = dialog.getByLabel(/Receipt or journal voucher/);
      await input.fill(posted.docNo);
      const endpoint = '/api/wastage/recoveries/' + recovery.id;
      const writes: string[] = [];
      page.on('request', r => {
        const path = new URL(r.url()).pathname;
        if (r.method() === 'POST' && path.startsWith(endpoint + '/')) writes.push(path.slice(endpoint.length));
      });
      await page.route('**' + endpoint + '/recover', async route => {
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        await route.abort('failed');
      }, { times: 1 });
      const mark = dialog.getByRole('button', { name: 'Mark recovered' });
      await mark.click();
      await expect(dialog.getByRole('button', { name: 'Check status' })).toBeVisible();
      await expect(mark).toBeDisabled();
      await expect(input).toHaveValue(posted.docNo);
      await dialog.getByRole('button', { name: 'Check status' }).click();
      await expect(dialog.getByText('Recovery confirmed', { exact: true })).toBeVisible();
      await expect(dialog.getByText(posted.docNo, { exact: false })).toBeVisible();
      expect(writes).toEqual(['/recover']);
      expect(await call(api, list)).toMatchObject([{ status: 'recovered', raBillRef: posted.docNo }]);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.screenshot({ path: info.outputPath('contractor-recovery-' + width + '.png'), animations: 'disabled' });
      }
      await dialog.getByRole('button', { name: 'Done' }).click();
      await call(api, voucher + '/cancel', { comment: 'Fictional receipt reversal' }, 200);
      expect(await call(api, list)).toMatchObject([{ status: 'open', raBillRef: null }]);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await filter.selectOption(contractor.id);
      await page.getByRole('button', { name: 'Waive', exact: true }).click();
      await dialog.getByLabel('Why?').fill('Fictional owner adjustment');
      await dialog.getByRole('button', { name: 'Waive', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(await call(api, list)).toMatchObject([{ status: 'waived', waiveReason: 'Fictional owner adjustment' }]);
      expect(writes).toEqual(['/recover', '/waive']);
    } finally {
      await Promise.all([manager.dispose(), maker.dispose()]);
    }
  });
});
