import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

interface Entity { id: string }
interface ReconItem extends Entity {
  invoiceNo: string;
  billId: string | null;
  status: string;
  resolution: string;
  note: string | null;
  stale?: boolean;
  itcAtRiskPaise: number;
}
interface Reconciliation {
  summary: { staleCount: number; itcAtRiskPaise: number };
  items: ReconItem[];
}

test('retains a GST review note when tax evidence changes and reviews a cancelled source safely', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_GST_EVIDENCE_FIXTURE !== 'fictional', 'Requires the disposable GST evidence fixture.');
  if (!baseURL || !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/?$/.test(baseURL)) {
    throw Error('GST evidence checks require a loopback disposable ERP.');
  }
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/login');
  const phone = process.env.E2E_OWNER_PHONE ?? '9800000001';
  expect(phone, 'Only the reserved fictional owner may create this fixture').toBe('9800000001');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_OWNER_PASSWORD ?? 'owner-pass-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  expect(new URL(page.url()).origin).toBe(origin);
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('aghora.session')!).accessToken as string);
  const headers = { authorization: 'Bearer ' + token };
  const api = async <T = Entity>(path: string, data?: Record<string, unknown>): Promise<T> => {
    const response = await page.request.fetch('/api/' + path, {
      method: data === undefined ? 'GET' : 'POST', headers, data, maxRedirects: 0,
    });
    expect(response.ok(), path + ' returned HTTP ' + response.status()).toBe(true);
    return response.json();
  };

  // These reads precede every fixture write. Never replace an existing return or unlock a period.
  const me = await api<{ phone: string; role: string; active: boolean; ssoUsername: string | null }>('me');
  expect(me).toMatchObject({ phone, role: 'owner', active: true, ssoUsername: null });
  const settings = await api<{ key: string; value: unknown }[]>('settings');
  const setting = (key: string) => settings.find(s => s.key === key)?.value;
  expect(setting('company.gstin')).toBe('23AAAFA1234B1Z9');
  expect(setting('company.state_code')).toBe('23');
  expect(setting('approval.owner_self_approve')).toBe(true);
  const imports = await api<{ period: string }[]>('gst/gstr2b/imports');
  const locks = await api<{ month: string }[]>('periods');
  const { asOf } = await api<{ asOf: string }>('sales/summary');
  expect(locks.some(p => p.month === asOf.slice(0, 7)), 'The current reversal month must be open').toBe(false);
  // Start at the reserved October 2025 month, using an earlier unused month only on a rerun.
  const candidates = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 9 - i, 1)).toISOString().slice(0, 7));
  const period = candidates.find(month => !imports.some(i => i.period === month) && !locks.some(p => p.month === month));
  if (!period) throw Error('No unused reserved GST evidence month; use a fresh disposable fixture.');
  const postingDate = period + '-10';
  const accounts = await api<(Entity & { systemKey: string | null })[]>('accounts');
  const materials = accounts.find(a => a.systemKey === '5100');
  if (!materials) throw Error('The disposable fixture has no materials account.');
  const parties = await api<{ gstin: string | null }[]>('parties');
  let gstin = '';
  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate = '27ABCDE' + String(randomInt(10_000)).padStart(4, '0') + 'F1Z5';
    if (!parties.some(p => p.gstin === candidate)) { gstin = candidate; break; }
  }
  if (!gstin) throw Error('Could not reserve a fictional supplier identity.');
  const run = randomUUID().slice(0, 8).toUpperCase();
  const invoiceNo = 'GST-EVIDENCE-' + run;
  const project = await api('projects', {
    code: 'GST-' + run, name: 'Fictional GST review ' + run, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  });
  const vendor = await api('parties', { type: 'vendor', name: 'Fictional GST supplier ' + run, stateCode: '27', gstin });
  const bill = await api('purchase-bills', {
    partyId: vendor.id, billNo: invoiceNo, billDate: postingDate, projectId: project.id, placeOfSupply: '23',
    lines: [{ description: 'Fictional GST material', hsnSac: '2523', accountId: materials.id, qty: '1', unit: 'bag', ratePaise: 100_000, gstBps: 1800, itcEligible: true }],
  });
  const attachment = await page.request.post('/api/files', {
    headers, maxRedirects: 0, multipart: { docType: 'purchase_bill', docId: bill.id, file: photo },
  });
  expect(attachment.status()).toBe(201);
  for (const action of ['submit', 'verify', 'approve']) await api('purchase-bills/' + bill.id + '/' + action, {});
  const content = (tax: number) => JSON.stringify({ data: {
    gstin: '23AAAFA1234B1Z9', rtnprd: period.slice(5) + period.slice(0, 4),
    docdata: { b2b: [{ ctin: gstin, trdnm: 'Fictional GST supplier ' + run, inv: [{
      inum: invoiceNo, typ: 'R', dt: '10-' + period.slice(5) + '-' + period.slice(0, 4), val: 1000 + tax,
      pos: '23', rev: 'N', itcavl: 'Y', items: [{ num: 1, rt: 18, txval: 1000, igst: tax, cgst: 0, sgst: 0, cess: 0 }],
    }] }] },
  } });
  const importTax = (tax: number) => api('gst/gstr2b/import', { content: content(tax), fileName: 'fictional-gst-evidence-' + run + '.json' });
  const reconciliation = () => api<Reconciliation>('gst/reconciliation?period=' + period);
  await importTax(160);
  const initial = await reconciliation();
  expect(initial.items).toHaveLength(1);
  const original = initial.items[0]!;
  expect(original).toMatchObject({ billId: bill.id, status: 'amount_mismatch', resolution: 'open', itcAtRiskPaise: 2000 });

  const path = '/gst?period=' + period;
  await page.goto(path);
  const row = () => page.getByRole('row').filter({ hasText: invoiceNo });
  await expect(row().getByRole('link', { name: invoiceNo, exact: true })).toHaveAttribute('href', '/bills/' + bill.id);
  await row().getByRole('button', { name: 'Accept', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Accept this difference', exact: true });
  const note = 'Fictional review note kept while the supplier evidence changes ' + run;
  await dialog.getByRole('textbox', { name: 'Note', exact: true }).fill(note);
  await importTax(139.91);
  const resolveUrl = '/api/gst/reconciliation/' + original.id + '/resolve';
  const rejected = page.waitForResponse(r => new URL(r.url()).pathname === resolveUrl && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Accept this difference', exact: true }).click();
  expect([404, 409]).toContain((await rejected).status());
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(note);
  await expect(dialog.getByRole('button', { name: 'Accept this difference', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Refresh reconciliation', exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await expect(dialog.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(note);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('gst-evidence-note-' + width + '.png') });
  }
  await dialog.getByRole('button', { name: 'Refresh reconciliation', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(note);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  const changed = await reconciliation();
  expect(changed.items[0]).toMatchObject({ billId: bill.id, resolution: 'open', note: null, itcAtRiskPaise: 4009 });
  expect(changed.items[0]!.id).not.toBe(original.id);

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(path);
  await expect(row()).toContainText('₹40.09');
  await api('purchase-bills/' + bill.id + '/cancel', { comment: 'Fictional GST evidence cancellation ' + run, date: asOf });
  await page.reload();
  const stale = page.getByRole('region', { name: 'Bills needing reconciliation', exact: true });
  await expect(stale).toBeVisible();
  await expect(page.getByText('Reconciliation needs refreshing', { exact: true })).toBeVisible();
  await expect(stale.getByRole('link', { name: invoiceNo, exact: true })).toHaveAttribute('href', '/bills/' + bill.id);
  await expect(stale.getByRole('button', { name: /^(Accept|Flag|Reopen)$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
  const cancelled = await reconciliation();
  expect(cancelled.summary).toMatchObject({ staleCount: 1, itcAtRiskPaise: 0 });
  expect(cancelled.items[0]).toMatchObject({ billId: bill.id, stale: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await stale.scrollIntoViewIfNeeded();
    await expect(stale.getByRole('link', { name: invoiceNo, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await stale.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('gst-evidence-cancelled-' + width + '.png') });
  }
  await stale.getByRole('link', { name: invoiceNo, exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/bills/' + bill.id + '$'));
  await expect(page.getByRole('heading', { name: 'Purchase bill ' + invoiceNo, exact: true })).toBeVisible();
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Submit|Verify|Approve|Cancel bill)$/ })).toHaveCount(0);
  await page.goto(path);
  await page.getByRole('button', { name: 'Reconcile again', exact: true }).click();
  await expect(stale).toBeHidden();
  const rebuilt = await reconciliation();
  expect(rebuilt.summary).toMatchObject({ staleCount: 0, itcAtRiskPaise: 0 });
  expect(rebuilt.items).toHaveLength(1);
  expect(rebuilt.items[0]).toMatchObject({ status: 'missing_in_books', billId: null, resolution: 'open', note: null });
  expect(rebuilt.items[0]!.stale).not.toBe(true);
  expect(errors).toEqual([]);
});
