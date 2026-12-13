import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localCompany } from './local-company';

test.use({ serviceWorkers: 'block', actionTimeout: 12000 });

test('keeps a negotiation intact when a partial JV deposit posts during an edit', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_STOCK_FIXTURE !== 'disposable-company', 'Requires the isolated company.');
  const { request, photo, today } = await localCompany(page, baseURL);
  const id = randomUUID().slice(0, 8).toUpperCase();
  const account = (await request<{ id: string; code: string }[]>('accounts')).find(a => a.code === '1110')!;
  const jv = await request<{ id: string; tranches: { id: string }[] }>('jv', {
    name: 'Fictional parcel ' + id, village: 'Fictional village', district: 'Bhopal', khasraNos: 'EXAMPLE', areaSqft: '1000',
    shareModel: 'area', ownerShareBps: 4000, status: 'active', depositPaise: 1_000_000,
    landowners: [{ name: 'Example landowner ' + id, shareBps: 10000 }],
    tranches: [{ name: 'Initial deposit', kind: 'deposit', amountPaise: 1_000_000, requires: [] }],
  });
  const tranche = jv.tranches[0]!;
  const { voucherId } = await request<{ voucherId: string }>('jv/tranches/' + tranche.id + '/pay', {
    date: today, cashBankAccountId: account.id, amountPaise: 250000,
  });
  await photo('voucher', voucherId);
  const voucher = 'vouchers/' + voucherId;
  for (const action of ['submit', 'verify']) await request(voucher + '/' + action, {});
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/jv/' + jv.id);
  await page.getByRole('button', { name: 'Edit Initial deposit' }).click();
  const form = page.getByRole('dialog');
  const name = form.getByRole('textbox', { name: 'Tranche', exact: true });
  const revised = 'First instalment ' + id;
  await name.fill(revised);
  const kind = form.getByRole('combobox', { name: 'Kind', exact: true });
  await kind.selectOption('advance');
  const posted = await request<{ journalEntryId: string }>(voucher + '/approve', {});
  expect(posted.journalEntryId).toBeTruthy();
  const save = form.getByRole('button', { name: 'Save tranche' });
  await save.click();
  await expect(form.getByText('Payment needs review')).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(name).toHaveValue(revised);
  await page.setViewportSize({ width: 390, height: 844 });
  await form.getByRole('button', { name: 'Review saved tranche' }).click();
  const useSaved = form.getByRole('button', { name: 'Use saved kind' });
  await expect(useSaved).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.screenshot({ animations: 'disabled', path: info.outputPath('jv-review-390.png') });
  await useSaved.click();
  await expect(kind).toHaveValue('deposit');
  await expect(kind).toBeDisabled();
  await expect(name).toHaveValue(revised);
  await expect(form.getByText('Payment kind is fixed')).toBeVisible();
  await save.click();
  await expect(form).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(page.getByRole('button', { name: 'Edit ' + revised })).toBeVisible();
  expect(await request('jv/' + jv.id)).toMatchObject({ tranches: [{
    id: tranche.id, name: revised, kind: 'deposit', paidPaise: 250000,
    payments: [{ voucherId, amountPaise: 250000, status: 'posted' }],
  }] });
  expect(await request(voucher)).toMatchObject({ status: 'posted', journalEntryId: posted.journalEntryId });
  await page.screenshot({ animations: 'disabled', path: info.outputPath('jv-deposit-1440.png') });
});
