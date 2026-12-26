import { expect, test } from '@playwright/test';
import { attach, call, withAsset } from './asset-fixture';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, actionTimeout: 15_000 });

const scenarios = {
  competing: 'rechecks a competing site deduction without losing RA bill terms',
  interrupted: 'opens the same saved RA bill after an interrupted submission',
  edit: 'keeps local RA bill terms when another editor has saved a newer draft',
  submit: 'does not submit intervening RA bill changes after saving negotiated terms',
  refresh: 'retains the open RA editor through a failed refresh and a newer bill',
  detail: 'checks the displayed RA bill version on direct submission',
};
for (const [scenario, title] of Object.entries(scenarios)) test(title,
  async ({ page, request, playwright }, info) => {
    await withAsset({ page, request, playwright }, info, async ({ api, detail, to, today }) => {
      const asset = await detail();
      const run = asset.id.slice(0, 8);
      const contractor = await call(api, '/api/contractors', {
        name: 'Fictional civil contractor ' + run, pan: 'ABCPS1234K', profile: { model: 'labour_only', defaultRetentionBps: 500 },
      });
      const credentials = { phone: '97' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'), password: 'fixture-manager-' + run };
      await call(api, '/api/users', { ...credentials, name: 'Fictional manager ' + run, role: 'manager' });
      const login = await request.post('/api/auth/login', { data: { ...credentials, device: 'Isolated progress billing fixture' } });
      expect(login.status()).toBe(200);
      const manager = await playwright.request.newContext({ baseURL: info.project.use.baseURL,
        extraHTTPHeaders: { authorization: 'Bearer ' + (await login.json()).accessToken } });
      try {
        const loss = await call(manager, '/api/asset-writeoffs', {
          assetId: asset.id, qty: 1, reason: 'lost', note: 'Fictional loss in transit', writeoffDate: today, contractorId: contractor.id,
        });
        await attach(manager, 'asset_writeoff', loss.id);
        const report = '/api/asset-writeoffs/' + loss.id;
        await call(manager, report + '/submit', {}, 200);
        await call(api, report + '/approve', {}, 200);
        const list = '/api/wastage/recoverable?contractorId=' + contractor.id;
        const [charge] = (await call(api, list)).recoveries;
        expect(charge).toMatchObject({ amountPaise: 7500, heldBy: null });
        const card = await call(api, '/api/rate-cards', {
          contractorId: contractor.id, title: 'Masonry rates ' + run, validFrom: today,
          items: [{ description: 'Fictional brickwork', uom: 'cum', measureType: 'volume', ratePaise: 120000, gstBps: 0 }],
        });
        const prepare = async (projectId: string, name: string) => {
          let wo = await call(api, '/api/work-orders', {
            contractorId: contractor.id, projectId, rateCardId: card.id, contractModel: 'labour_only',
            title: name + ' ' + run, woDate: today, retentionBps: 500, items: [{ rateItemId: card.items[0].id, qty: '50' }],
          });
          const path = '/api/work-orders/' + wo.id;
          for (const action of ['submit', 'verify', 'approve']) wo = await call(api, path + '/' + action, {}, 200);
          const sheet = await call(api, '/api/measurements', {
            workOrderId: wo.id, mbDate: today, lines: [{ woItemId: wo.items[0].id, location: 'Block A', description: 'Wall', length: '10', breadth: '0.23', height: '3' }],
          });
          await attach(api, 'measurement', sheet.id);
          await call(api, '/api/measurements/' + sheet.id + '/submit', {}, 200);
          await call(manager, '/api/measurements/' + sheet.id + '/approve', {}, 200);
          return wo;
        };
        const wo = await prepare(to.id, 'South wall');
        const other = scenario === 'competing' ? await prepare(asset.projectId, 'North wall') : null;
        if (['edit', 'submit', 'detail', 'refresh'].includes(scenario)) {
          const draft = await call(api, '/api/ra-bills', { workOrderId: wo.id, billDate: today, notes: 'Original terms ' + run });
          const path = '/api/ra-bills/' + draft.id;
          const otherTerms = 'Terms accepted for internal review ' + run;
          const update = async () => {
            const response = await api.patch(path, { data: { notes: otherTerms } });
            expect(response.status()).toBe(200);
          };
          await page.goto('/ra-bills/' + draft.id);
          const edit = page.getByRole('button', { name: 'Edit draft', exact: true });
          await expect(edit).toBeVisible();
          const note = page.getByLabel('Note', { exact: true });
          const local = 'Proposed site deduction ' + run;
          let submittedVersion = draft.updatedAt;
          const writes: string[] = [];
          page.on('request', req => {
            if (new URL(req.url()).pathname.startsWith(path) && req.method() !== 'GET') writes.push(req.method());
          });
          if (scenario !== 'detail') {
            await edit.click();
            await note.fill(local);
          }
          if (scenario === 'refresh') {
            const fail = (route: import('@playwright/test').Route) => route.fulfill({ status: 503, json: { code: 'TEMPORARY', message: 'Read interrupted' } });
            await page.route('**' + path, fail);
            await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
            const retry = page.getByRole('button', { name: 'Retry bill check', exact: true });
            await expect(retry).toBeVisible();
            await expect(note).toHaveValue(local);
            const save = page.getByRole('button', { name: 'Save', exact: true });
            await expect(save).toBeDisabled();
            await page.unroute('**' + path, fail);
            await update();
            await retry.click();
            await expect(page.getByRole('link', { name: 'Open saved bill', exact: true })).toHaveAttribute('href', '/ra-bills/' + draft.id);
            await expect(note).toHaveValue(local);
            await expect(save).toBeDisabled();
            expect(writes).toEqual([]);
            return;
          }
          if (scenario === 'submit') {
            await page.route('**' + path, async route => {
              if (route.request().method() !== 'PATCH') return route.continue();
              const ack = await route.fetch();
              expect(ack.status()).toBe(200);
              submittedVersion = (await ack.json()).updatedAt;
              await update();
              await route.fulfill({ response: ack });
            });
          } else await update();
          const target = scenario === 'edit' ? path : path + '/submit';
          const attempt = page.waitForResponse(r => r.request().method() !== 'GET' && r.url().endsWith(target));
          const button = page.getByRole('button', { name: scenario === 'edit' ? 'Save' : scenario === 'detail' ? 'Submit' : 'Save and submit', exact: true });
          await button.click();
          const result = await attempt;
          expect(result.status()).toBe(409);
          expect((await result.json()).code).toBe('RA_BILL_CHANGED');
          expect(result.request().headers()['if-match']).toBe(JSON.stringify(submittedVersion));
          if (scenario === 'detail') {
            await expect(page.getByText(otherTerms, { exact: true })).toBeVisible();
          } else {
            await expect(note).toHaveValue(local);
            await expect(button).toBeDisabled();
            await expect(page.getByRole('link', { name: 'Open saved bill', exact: true })).toHaveAttribute('href', '/ra-bills/' + draft.id);
          }
          expect(writes).toEqual(scenario === 'edit' ? ['PATCH'] : scenario === 'detail' ? ['POST'] : ['PATCH', 'POST']);
          expect(await call(api, path)).toMatchObject({ status: 'draft', notes: otherTerms, deductions: [] });
          return;
        }
        await page.goto('/ra-bills/new');
        await page.getByRole('combobox', { name: 'Work order' }).selectOption(wo.id);
        const selected = page.getByRole('checkbox', { name: new RegExp(charge.sourceNo) });
        await selected.check();
        const billNo = page.getByPlaceholder('As on their bill or invoice');
        const note = page.getByLabel('Note', { exact: true });
        const reason = page.getByLabel('Reason', { exact: true });
        await billNo.fill('MB-' + run);
        await note.fill('Confirm recovery from original site ' + run);
        await reason.fill('Transit loss ' + run);
        const writes: string[] = [];
        page.on('request', req => {
          const url = new URL(req.url());
          if (url.pathname.startsWith('/api/ra-bills') && req.method() !== 'GET') writes.push(req.method() + ' ' + url.pathname);
        });
        const save = page.getByRole('button', { name: 'Save draft', exact: true });
        const submit = page.getByRole('button', { name: 'Submit', exact: true });
        const createResponse = () => page.waitForResponse(r => r.url().endsWith('/api/ra-bills') && r.request().method() === 'POST');
        if (other) {
          const held = await call(api, '/api/ra-bills', {
            workOrderId: other.id, billDate: today,
            deductions: [{ recoveryId: charge.id, reason: 'Earlier claim', kind: 'other', amountPaise: 7500 }],
          });
          const first = createResponse();
          await save.click();
          const refused = await first;
          expect(refused.status()).toBe(409);
          expect((await refused.json()).code).toBe('RECOVERY_ON_OTHER_BILL');
          await expect(save).toBeDisabled();
          await expect(submit).toBeDisabled();
          const check = page.getByRole('button', { name: 'Check site deductions', exact: true });
          await check.click();
          await expect(selected).toBeDisabled();
          await expect(selected).toBeChecked();
          await expect(note).toHaveValue('Confirm recovery from original site ' + run);
          await expect(billNo).toHaveValue('MB-' + run);
          await expect(reason).toHaveValue('Transit loss ' + run);
          expect(writes).toEqual(['POST /api/ra-bills']);
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
            await check.evaluate(el => el.scrollIntoView({ block: 'center' }));
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await page.screenshot({ path: info.outputPath('ra-recovery-' + width + '.png'), animations: 'disabled' });
          }
          await call(api, '/api/ra-bills/' + held.id + '/discard', {}, 200);
          await check.click();
          await expect(save).toBeEnabled();
          expect(writes).toEqual(['POST /api/ra-bills']);
          const next = createResponse();
          await save.click();
          const draft = await (await next).json();
          await expect(page).toHaveURL(new RegExp('/ra-bills/' + draft.id + '$'));
          expect(draft).toMatchObject({ workOrderId: wo.id, contractorBillNo: 'MB-' + run, status: 'draft',
            deductions: [{ recoveryId: charge.id, amountPaise: 7500, reason: 'Transit loss ' + run }], notes: 'Confirm recovery from original site ' + run });
          expect((await call(api, list)).recoveries[0].heldBy.raBillId).toBe(draft.id);
          expect(writes).toEqual(['POST /api/ra-bills', 'POST /api/ra-bills']);
          return;
        }
        await page.route('**/api/ra-bills/*/submit', route => route.abort('failed'), { times: 1 });
        const saved = createResponse();
        const failed = page.waitForEvent('requestfailed', req => req.url().endsWith('/submit'));
        await submit.click();
        const draft = await (await saved).json();
        await failed;
        await expect(save).toBeDisabled();
        await expect(submit).toBeDisabled();
        const open = page.getByRole('link', { name: 'Open saved bill', exact: true });
        await expect(open).toHaveAttribute('href', '/ra-bills/' + draft.id);
        await expect(note).toHaveValue('Confirm recovery from original site ' + run);
        expect(writes).toEqual(['POST /api/ra-bills', 'POST /api/ra-bills/' + draft.id + '/submit']);
        const current = await call(api, '/api/ra-bills/' + draft.id);
        expect(current).toMatchObject({ status: 'draft', notes: 'Confirm recovery from original site ' + run, deductions: [{ recoveryId: charge.id }] });
        expect((await call(api, list)).recoveries[0].heldBy.raBillId).toBe(draft.id);
      } finally {
        await manager.dispose();
      }
    });
  },
);
