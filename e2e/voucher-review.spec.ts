import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 15000 });

for (const retainAmount of [false, true]) {
  const title = retainAmount
    ? 'explicitly retaining the edited supplier and amount keeps both after a concurrent correction'
    : 'a stale narration edit cannot replace a corrected supplier and amount';
  test(title, async ({ page, baseURL }, info) => {
    test.skip(process.env.E2E_P5_RECORDS !== 'disposable-company', 'Requires isolated fictional records.');
    const { request, today } = await localCompany(page, baseURL);
    const tag = randomUUID().slice(0, 7);
    const accounts = await request<{ id: string; code: string }[]>('accounts');
    const account = (code: string) => accounts.find((row) => row.code === code)!.id;
    const vendor = (name: string) => request('parties', { type: 'vendor', name: 'Example supplier ' + name + ' ' + tag, stateCode: '23' });
    const first = await vendor('A'),
      second = await vendor('B');
    const lines = (partyId: string, amount: number) => [
      { accountId: account('2110'), partyId, debitPaise: amount },
      { accountId: account('1110'), creditPaise: amount },
    ];
    const draft = await request<{ id: string; updatedAt: string }>('vouchers', {
      type: 'payment',
      date: today,
      narration: 'Initial materials',
      lines: lines(first.id, 100000),
    });
    const path = 'vouchers/' + draft.id;
    await page.setViewportSize(retainAmount ? { width: 1440, height: 900 } : { width: 390, height: 844 });
    await page.goto('/' + path);
    await page.getByRole('button', { name: 'Edit draft' }).click();
    const note = page.getByLabel('Narration', { exact: true });
    await note.fill('Stone sample adjusted');
    const amount = page.getByRole('textbox', { name: 'Amount', exact: true });
    if (retainAmount) await amount.fill('1165.23');
    const revised = await request<{ updatedAt: string }>(path, { lines: lines(second.id, 120000) }, 'PATCH');
    const answer = page.waitForResponse((r) => r.url().endsWith('/api/' + path) && r.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    const reply = await answer;
    expect(reply.status()).toBe(409);
    expect(await reply.json()).toMatchObject({ code: 'VOUCHER_CHANGED' });
    expect(reply.request().headers()['if-match']).toBe(JSON.stringify(draft.updatedAt));
    const corrected = {
      status: 'draft',
      journalEntryId: null,
      lines: [{ partyId: second.id, debitPaise: 120000 }, { creditPaise: 120000 }],
    };
    expect(await request(path)).toMatchObject({ ...corrected, updatedAt: revised.updatedAt, narration: 'Initial materials' });
    await expect(note).toHaveValue('Stone sample adjusted');
    const save = page.getByRole('button', { name: 'Save draft', exact: true });
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Check saved voucher' }).click();
    const compare = page.getByRole('region', { name: 'Compare saved voucher' });
    await expect(compare).toBeVisible();
    await compare.getByRole('checkbox', { name: 'Keep my unsent narration' }).check();
    await expect(compare).toContainText('Example supplier B ' + tag);
    const financial = compare.getByRole('checkbox', { name: 'Keep my supplier, accounts and amounts' });
    if (retainAmount) await financial.check();
    else await expect(financial).toHaveCount(0);
    await compare.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({
      path: info.outputPath(retainAmount ? 'voucher-conflict-1440.png' : 'voucher-conflict-390.png'),
      animations: 'disabled',
    });
    await page.getByRole('button', { name: 'Continue with reviewed changes' }).click();
    await expect(compare).toHaveCount(0);
    await expect(note).toHaveValue('Stone sample adjusted');
    await expect(page.getByRole('combobox', { name: 'Party', exact: true })).toHaveValue(retainAmount ? first.id : second.id);
    await expect(amount).toHaveValue(retainAmount ? '1165.23' : '1200.00');
    expect(await request(path)).toMatchObject({ ...corrected, updatedAt: revised.updatedAt, narration: 'Initial materials' });
    const applied = page.waitForResponse((r) => r.url().endsWith('/api/' + path) && r.request().method() === 'PATCH');
    await save.click();
    const response = await applied;
    expect(response.status()).toBe(200);
    expect(response.request().headers()['if-match']).toBe(JSON.stringify(revised.updatedAt));
    const chosen = retainAmount ? { ...corrected, lines: [{ partyId: first.id, debitPaise: 116523 }, { creditPaise: 116523 }] } : corrected;
    expect(await request(path)).toMatchObject({
      ...chosen,
      amountPaise: retainAmount ? 116523 : 120000,
      narration: 'Stone sample adjusted',
    });
  });
}
