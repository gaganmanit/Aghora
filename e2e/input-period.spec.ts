import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { photo } from './asset-fixture';

/** A PAN unique to this run: a fixed GSTIN's PAN would match an earlier run's party in a shared database. */
const uniquePan = () => {
  const letter = () => String.fromCharCode(65 + randomInt(26));
  return `${letter()}${letter()}${letter()}C${letter()}${String(randomInt(10_000)).padStart(4, '0')}${letter()}`;
};

test.use({ serviceWorkers: 'block', actionTimeout: 12_000 });

interface Entity { id: string }
interface PostedBill extends Entity { docNo: string; journalEntryId: string; status: string }
interface WithItems extends Entity { items: Entity[] }
interface Heads { cgst: number; sgst: number; igst: number }
interface Journal extends Entity { sourceType: string; date: string; narration: string }

function displayDate(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  const month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return [d.getUTCDate(), month, d.getUTCFullYear()].join(' ');
}

test('traces supplier and contractor input tax through posting and reversal months on desktop and mobile', async ({ page, baseURL }, info) => {
  test.skip(process.env.E2E_INPUT_FIXTURE !== 'fictional', 'Requires the disposable input-tax fixture.');
  if (!baseURL || !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/?$/.test(baseURL)) {
    throw Error('Input-tax fixtures must run on a loopback ERP.');
  }
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(process.env.E2E_OWNER_PHONE ?? '9800000001');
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
  // Check the seeded disposable company before creating any records. Never change settings or unlock periods.
  const settings = await api<{ key: string; value: unknown }[]>('settings');
  const setting = (key: string) => settings.find(s => s.key === key)?.value;
  expect(setting('company.gstin')).toBe('23AAAFA1234B1Z9');
  expect(setting('company.state_code')).toBe('23');
  expect(setting('approval.owner_self_approve')).toBe(true);
  const { asOf } = await api<{ asOf: string }>('sales/summary');
  const reversalMonth = asOf.slice(0, 7);
  const previousEnd = new Date(reversalMonth + '-01T00:00:00Z');
  previousEnd.setUTCDate(0);
  const postingDate = previousEnd.toISOString().slice(0, 10);
  const originalMonth = postingDate.slice(0, 7);
  const locks = await api<{ month: string }[]>('periods');
  expect(locks.filter(p => [originalMonth, reversalMonth].includes(p.month))).toHaveLength(0);

  const accounts = await api<(Entity & { systemKey: string | null })[]>('accounts');
  const materials = accounts.find(a => a.systemKey === '5100');
  if (!materials) throw Error('Missing materials account in the disposable fixture.');
  const input = async () => (await api<{ input: { totals: Heads } }>('reports/gst-summary?month=' + originalMonth)).input.totals;
  const before = await input();
  const run = randomUUID().slice(0, 8).toUpperCase();
  const project = await api<Entity & { name: string }>('projects', {
    code: 'ITC-' + run, name: 'Fictional input review ' + run, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  });
  const attach = async (docType: string, docId: string) => {
    const res = await page.request.post('/api/files', {
      headers, maxRedirects: 0, multipart: { docType, docId, file: photo },
    });
    expect(res.status()).toBe(201);
  };
  const approve = async <T>(path: string) => {
    await api(path + '/submit', {});
    await api(path + '/verify', {});
    return api<T>(path + '/approve', {});
  };

  // An interstate supplier gives a distinct IGST amount including paise.
  const pan = uniquePan();
  const vendor = await api('parties', { type: 'vendor', name: 'Fictional supplier ' + run, stateCode: '27', gstin: `27${pan}1Z5` });
  const purchase = await api('purchase-bills', {
    partyId: vendor.id, billNo: 'INPUT-' + run, billDate: postingDate, projectId: project.id, placeOfSupply: '23',
    lines: [{ description: 'Fictional cement', hsnSac: '2523', accountId: materials.id, qty: '10', unit: 'bag', ratePaise: 35_005, gstBps: 1800, itcEligible: true }],
  });
  await attach('purchase_bill', purchase.id);
  const supplier = await approve<PostedBill>('purchase-bills/' + purchase.id);

  // A same-state contractor earns input credit on ten square metres of measured work.
  const contractor = await api('contractors', {
    name: 'Fictional civil contractor ' + run, stateCode: '23', gstin: `23${pan}1Z5`,
    profile: { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null },
  });
  const card = await api<WithItems>('rate-cards', {
    contractorId: contractor.id, title: 'Fictional rates ' + run, validFrom: postingDate,
    items: [{ description: 'Wall finish', uom: 'sqm', measureType: 'area', ratePaise: 100_000, gstBps: 1800 }],
  });
  const order = await api('work-orders', {
    contractorId: contractor.id, projectId: project.id, rateCardId: card.id, contractModel: 'sqft_rate',
    title: 'Fictional wall ' + run, woDate: postingDate, retentionBps: 0, items: [{ rateItemId: card.items[0]!.id, qty: '100' }],
  });
  const issued = await approve<WithItems>('work-orders/' + order.id);
  const sheet = await api('measurements', {
    workOrderId: order.id, mbDate: postingDate,
    lines: [{ woItemId: issued.items[0]!.id, location: 'Ground floor', description: 'Fictional wall', length: '5', height: '2' }],
  });
  await attach('measurement', sheet.id);
  await api('measurements/' + sheet.id + '/submit', {});
  await api('measurements/' + sheet.id + '/approve', {});
  const draft = await api('ra-bills', { workOrderId: order.id, billDate: postingDate, contractorBillNo: 'RA-INPUT-' + run });
  const ra = await approve<PostedBill>('ra-bills/' + draft.id);
  expect(supplier).toMatchObject({ id: purchase.id, status: 'posted' });
  expect(ra).toMatchObject({ id: draft.id, status: 'posted' });
  expect(await input()).toEqual({ cgst: before.cgst + 90_000, sgst: before.sgst + 90_000, igst: before.igst + 63_009 });

  // RA cancellation takes only a reason and uses the server's IST date.
  const comment = 'Fictional input correction ' + run;
  await api('purchase-bills/' + purchase.id + '/cancel', { comment, date: asOf });
  await api('ra-bills/' + draft.id + '/cancel', { comment });
  expect(await input()).toEqual(before);
  const journal = await api<{ entries: Journal[] }>('reports/daybook?from=' + asOf + '&to=' + asOf);
  const bills = [
    { source: 'purchase_bill', bill: supplier, path: '/bills/', tax: ['0.00', '0.00', '630.09'] },
    { source: 'ra_bill', bill: ra, path: '/ra-bills/', tax: ['900.00', '900.00', '0.00'] },
  ] as const;
  const writes: string[] = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.startsWith('/api/') && req.method() !== 'GET') writes.push(req.method());
  });
  for (const [month, width] of [[originalMonth, 1440], [reversalMonth, 390]] as const) {
    const reversed = month === reversalMonth;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.goto('/reports?tab=gst&month=' + month);
    const review = page.getByRole('region', { name: 'Input tax reversal period differences', exact: true });
    await expect(review).toBeVisible();
    const [csv] = await Promise.all([
      page.waitForEvent('download'),
      review.getByRole('button', { name: 'Download CSV', exact: true }).click(),
    ]);
    expect(csv.suggestedFilename()).toBe('input-reversals-' + month + '.csv');
    const lines = (await readFile(await csv.path(), 'utf8')).split(/\r?\n/);
    expect(lines[0]).toBe('Month,Source,Bill,Bill ID,Project,Project ID,Posting date,Reversal date,Posting entry ID,Reversal entry ID,CGST,SGST,IGST');
    for (const { source, bill, path, tax } of bills) {
      const reversal = journal.entries.filter(e => e.sourceType === source && e.narration === 'Reversal of ' + bill.docNo + ': ' + comment);
      expect(reversal).toHaveLength(1);
      const row = review.getByRole('article', { name: bill.docNo, exact: true });
      await expect(row.getByRole('link', { name: bill.docNo, exact: true })).toHaveAttribute('href', path + bill.id);
      await expect(row.getByText(project.name, { exact: true })).toBeVisible();
      await expect(row.getByText(source === 'purchase_bill' ? 'Supplier bill' : 'Contractor RA bill', { exact: true })).toBeVisible();
      await expect(row.getByText(displayDate(postingDate), { exact: true })).toBeVisible();
      await expect(row.getByText(displayDate(asOf), { exact: true })).toBeVisible();
      for (const [index, amount] of tax.entries()) {
        const head = ['CGST', 'SGST', 'IGST'][index]!;
        const signed = amount === '0.00' ? '₹0.00' : (reversed ? '−₹' : '+₹') + amount;
        await expect(row.getByText(head, { exact: true }).locator('..').locator('dd')).toHaveText(signed);
      }
      await row.getByText('Journal references', { exact: true }).click();
      await expect(row.getByText(bill.journalEntryId, { exact: true })).toBeVisible();
      await expect(row.getByText(reversal[0]!.id, { exact: true })).toBeVisible();
      const money = tax.map(n => reversed && n !== '0.00' ? '-' + n : n);
      const expected = [month, source, bill.docNo, bill.id, project.name, project.id, postingDate, asOf, bill.journalEntryId, reversal[0]!.id, ...money].join(',');
      expect(lines.filter(line => line === expected)).toHaveLength(1);
      await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await expect(row).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath('input-period-' + source + '-' + width + '.png') });
    }
  }
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
