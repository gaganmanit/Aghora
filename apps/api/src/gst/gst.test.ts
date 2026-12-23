import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { notifications } from '../db/schema/alerts.js';
import { parties } from '../db/schema/masters.js';
import { vouchers } from '../db/schema/vouchers.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let otherContractor: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** Creates and posts a purchase bill (one line at 18%). */
async function bill(partyId: string, billNo: string, billDate: string, ratePaise: number, qty = '1', placeOfSupply = '23') {
  const b = await ok(
    await go(w.accountant, 'POST', '/api/purchase-bills', {
      partyId,
      billNo,
      billDate,
      projectId: w.projectId,
      placeOfSupply,
      lines: [{ description: 'Material', hsnSac: '2523', accountId: w.A['5100'], qty, unit: 'nos', ratePaise, gstBps: 1800 }],
    }),
    201,
  );
  await ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: b.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/purchase-bills/${b.id}/${a}`));
  return b.id as string;
}

async function postVoucher(id: string) {
  for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/vouchers/${id}/${a}`));
}

const inv = (inum: string, dt: string, txval: number, tax: { cgst?: number; sgst?: number; igst?: number }, extra: Record<string, unknown> = {}) => ({
  inum,
  typ: 'R',
  dt,
  val: txval + (tax.cgst ?? 0) + (tax.sgst ?? 0) + (tax.igst ?? 0),
  pos: '23',
  rev: 'N',
  itcavl: 'Y',
  items: [{ num: 1, rt: 18, txval, igst: tax.igst ?? 0, cgst: tax.cgst ?? 0, sgst: tax.sgst ?? 0, cess: 0 }],
  ...extra,
});

function file2b(period = '112026', b2b?: unknown[]) {
  return JSON.stringify({
    data: {
      gstin: '23AAAFA1234B1Z9',
      rtnprd: period,
      gendt: '14-12-2026',
      docdata: {
        b2b: b2b ?? [
          {
            ctin: '23ABCDE1234F1Z5',
            trdnm: 'Ram Civil Works',
            supprd: '112026',
            inv: [inv('INV-12', '10-11-2026', 3500, { cgst: 315, sgst: 315 }), inv('INV-15', '21-11-2026', 2000, { cgst: 180, sgst: 180 })],
          },
          { ctin: '27ABCDE1234F1Z5', trdnm: 'Pune Steel', inv: [inv('PS/88', '15-11-2026', 99000, { igst: 17820 })] },
          { ctin: '23AAAAA0000A1Z5', trdnm: 'Wrong GSTIN Traders', inv: [inv('RCW-77', '05-11-2026', 1000, { cgst: 90, sgst: 90 })] },
          { ctin: '23ZZZZZ9999Z1Z5', trdnm: 'Unknown Supplier', inv: [inv('X-999', '20-11-2026', 10000, { cgst: 900, sgst: 900 })] },
        ],
        cdnr: [{ ctin: '23ABCDE1234F1Z5', nt: [{ ntnum: 'CN-1' }] }],
      },
    },
  });
}

beforeAll(async () => {
  w = await billWorld();
  // Receipts here land in Cash in Hand above the cash receipt limit (Pass 9, 1.2), which is tested in vouchers/cashLimits.test.ts.
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  for (const code of ['2160', '2130', '2131', '1450']) w.A[code] = (await systemAccount(w.db, code)).id;
  const [p] = await w.db.insert(parties).values({ type: 'contractor', name: 'Shiv Contractors', gstin: '23AAAAB0000A1Z5', stateCode: '23' }).returning({ id: parties.id });
  otherContractor = p!.id;
  await bill(w.contractorId, 'INV-12', '2026-11-10', 35_000, '10'); // matched
  await bill(w.mhVendorId, 'PS/88', '2026-11-15', 10_000_000, '1', '27'); // value mismatch in 2B
  await bill(w.contractorId, 'INV-15', '2026-11-20', 100_000, '2'); // date differs in 2B
  await bill(w.contractorId, 'INV-16', '2026-11-25', 500_000); // supplier did not report it
  await bill(otherContractor, 'RCW/77', '2026-11-05', 100_000); // in 2B under another GSTIN
});

afterAll(async () => {
  await w.ctx.close();
});

describe('GSTR-2B import and reconciliation', () => {
  it('imports the portal JSON and classifies every invoice and bill', async () => {
    const out = await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b(), fileName: 'GSTR2B_112026.json' }), 201);
    expect(out.import).toMatchObject({ period: '2026-11', invoiceCount: 5, skipped: [{ section: 'cdnr', count: 1 }] });
    expect(out.warnings).toEqual([]);
    expect(out.recon.counts).toEqual({ matched: 1, amount_mismatch: 1, date_mismatch: 1, gstin_mismatch: 1, missing_in_books: 1, missing_in_2b: 1 });
    // 1 matched of the 5 rows that have a bill in the books.
    expect(out.recon.matchRateBps).toBe(2000);
    // At risk: PS/88 ₹180 short in 2B + INV-16 ₹900 + RCW/77 ₹180 under the wrong GSTIN.
    expect(out.recon.itcAtRiskPaise).toBe(18_000 + 90_000 + 18_000);
    expect(out.recon.unclaimedItcPaise).toBe(180_000);

    const { items } = await ok(await go(w.manager, 'GET', '/api/gst/reconciliation?period=2026-11'));
    const by = (no: string) => items.find((i: { invoiceNo: string }) => i.invoiceNo === no);
    expect(by('PS/88')).toMatchObject({ status: 'amount_mismatch', booksTaxablePaise: 10_000_000, portalTaxablePaise: 9_900_000, itcAtRiskPaise: 18_000, partyName: 'Pune Steel' });
    expect(by('PS/88').detail).toContain('taxable ₹1,00,000 in books, ₹99,000 in 2B');
    expect(by('INV-15')).toMatchObject({ status: 'date_mismatch', booksDate: '2026-11-20', portalDate: '2026-11-21', itcAtRiskPaise: 0 });
    expect(by('RCW-77')).toMatchObject({ status: 'gstin_mismatch', partyName: 'Shiv Contractors', ctin: '23AAAAA0000A1Z5' });
    expect(by('X-999')).toMatchObject({ status: 'missing_in_books', billId: null, supplierName: 'Unknown Supplier' });
    expect(by('INV-16')).toMatchObject({ status: 'missing_in_2b', recordId: null, itcAtRiskPaise: 90_000 });
  });

  it('flags a mismatch (GST held, owner alerted), accepts another, and keeps both through a re-import', async () => {
    const { items } = await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-11'));
    const ps = items.find((i: { invoiceNo: string }) => i.invoiceNo === 'PS/88');
    const late = items.find((i: { invoiceNo: string }) => i.invoiceNo === 'INV-15');
    expect((await go(w.accountant, 'POST', `/api/gst/reconciliation/${ps.id}/resolve`, { resolution: 'flagged' })).json().code).toBe('VALIDATION');
    await ok(await go(w.accountant, 'POST', `/api/gst/reconciliation/${ps.id}/resolve`, { resolution: 'flagged', note: 'Asked Pune Steel to amend GSTR-1' }));
    await ok(await go(w.accountant, 'POST', `/api/gst/reconciliation/${late.id}/resolve`, { resolution: 'accepted', note: 'Date typo by supplier; ITC fine' }));
    const alerts = await w.db.select().from(notifications).where(eq(notifications.userId, w.owner.id));
    expect(alerts.some((n) => n.kind === 'gst' && n.title.includes('PS/88') && n.link === '/gst?period=2026-11')).toBe(true);

    const holds = await ok(await go(w.owner, 'GET', '/api/gst/holds'));
    expect(holds.find((h: { partyName: string }) => h.partyName === 'Pune Steel')).toMatchObject({ flaggedPaise: 18_000 });

    await ok(await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b(), fileName: 'again.json', period: '2026-11' }), 201);
    const again = (await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-11'))).items;
    expect(again.find((i: { id: string }) => i.id === ps.id)).toMatchObject({ resolution: 'flagged', note: 'Asked Pune Steel to amend GSTR-1' });
    expect(again.find((i: { id: string }) => i.id === late.id)).toMatchObject({ resolution: 'accepted' });
    const imports = await ok(await go(w.accountant, 'GET', '/api/gst/gstr2b/imports'));
    expect(imports.filter((i: { replacedAt: string | null }) => i.replacedAt === null)).toHaveLength(1);
  });

  it('refuses a matched row, malformed files and a period mismatch; only owner and accountant import', async () => {
    const { items } = await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-11&status=matched'));
    expect(items).toHaveLength(1);
    expect((await go(w.accountant, 'POST', `/api/gst/reconciliation/${items[0].id}/resolve`, { resolution: 'accepted', note: 'x' })).json().code).toBe('NOTHING_TO_RESOLVE');
    expect((await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: 'not json' })).json().code).toBe('GSTR2B_FORMAT');
    expect((await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: '{"data":{}}' })).json().code).toBe('GSTR2B_FORMAT');
    expect((await go(w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file2b(), period: '2026-10' })).json().code).toBe('PERIOD_MISMATCH');
    expect((await go(w.manager, 'POST', '/api/gst/gstr2b/import', { content: file2b() })).statusCode).toBe(403);
    expect((await go(w.supervisor, 'GET', '/api/gst/reconciliation?period=2026-11')).statusCode).toBe(403);
  });

  it('a later month reporting an earlier bill clears it from the earlier month', async () => {
    await ok(
      await go(w.accountant, 'POST', '/api/gst/gstr2b/import', {
        content: file2b('122026', [{ ctin: '23ABCDE1234F1Z5', inv: [inv('INV-16', '25-11-2026', 5000, { cgst: 450, sgst: 450 })] }]),
      }),
      201,
    );
    const dec = await ok(await go(w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12'));
    expect(dec.items[0]).toMatchObject({ invoiceNo: 'INV-16', status: 'matched' });
    const nov = await ok(await go(w.accountant, 'POST', '/api/gst/reconcile', { period: '2026-11' }));
    expect(nov.counts.missing_in_2b).toBe(0);
  });
});

describe('GSTR-1 outward summary and GST on advances', () => {
  let receiptId: string;
  let invoiceId: string;

  beforeAll(async () => {
    // A client advance of ₹1,18,000 received into cash on 5 Nov.
    const v = await ok(
      await go(w.accountant, 'POST', '/api/vouchers', {
        type: 'receipt',
        date: '2026-11-05',
        narration: 'Advance for slab work',
        projectId: w.projectId,
        lines: [
          { accountId: w.A['1110'], debitPaise: 11_800_000 },
          { accountId: w.A['2160'], partyId: w.gstClientId, creditPaise: 11_800_000 },
        ],
      }),
      201,
    );
    await attachReceipt(w, v.id);
    await postVoucher(v.id);
    receiptId = v.id;
    // Tax invoices in November: one to the GST-registered client, one to an unregistered client.
    const mk = async (partyId: string, taxablePaise: number) => {
      const i = await ok(
        await go(w.accountant, 'POST', '/api/sales-invoices', {
          partyId,
          projectId: w.projectId,
          invoiceDate: '2026-11-28',
          placeOfSupply: '23',
          lines: [{ description: 'RCC work', sac: '995411', taxablePaise, gstBps: 1800 }],
        }),
        201,
      );
      for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/sales-invoices/${i.id}/${a}`));
      return i.id as string;
    };
    invoiceId = await mk(w.gstClientId, 50_000_000);
    await mk(w.clientId, 2_000_000);
  });

  it('marks a receipt as an advance; its GST voucher goes through maker-checker and posts Dr 1450, Cr output GST', async () => {
    const cands = await ok(await go(w.accountant, 'GET', '/api/gst/advances/candidates'));
    expect(cands.find((c: { voucherId: string }) => c.voucherId === receiptId)).toMatchObject({ partyId: w.gstClientId, amountPaise: 11_800_000 });
    expect((await go(w.manager, 'POST', '/api/gst/advances', { voucherId: receiptId, partyId: w.gstClientId, gstBps: 1800 })).statusCode).toBe(403);
    expect((await go(w.accountant, 'POST', '/api/gst/advances', { voucherId: receiptId, partyId: w.gstClientId, gstBps: 1700 })).json().code).toBe('GST_RATE_NOT_ALLOWED');
    const adv = await ok(await go(w.accountant, 'POST', '/api/gst/advances', { voucherId: receiptId, partyId: w.gstClientId, gstBps: 1800 }), 201);
    expect(adv).toMatchObject({ taxablePaise: 10_000_000, cgstPaise: 900_000, sgstPaise: 900_000, igstPaise: 0, interState: false, placeOfSupply: '23' });
    expect((await go(w.accountant, 'POST', '/api/gst/advances', { voucherId: receiptId, partyId: w.gstClientId, gstBps: 1800 })).json().code).toBe('ALREADY_MARKED');

    // Set-off before the advance tax is approved is refused.
    expect((await go(w.accountant, 'POST', `/api/gst/advances/${adv.id}/adjust`, { salesInvoiceId: invoiceId, taxablePaise: 10_000_000, date: '2026-11-28' })).json().code).toBe('ADVANCE_TAX_NOT_POSTED');
    await postVoucher(adv.taxVoucherId);
    const [tv] = await w.db.select().from(vouchers).where(eq(vouchers.id, adv.taxVoucherId));
    expect(await entryLines(w.db, tv!.journalEntryId!)).toEqual([
      { code: '1450', debit: 1_800_000, credit: 0, partyId: null, projectId: w.projectId },
      { code: '2130', debit: 0, credit: 900_000, partyId: null, projectId: w.projectId },
      { code: '2131', debit: 0, credit: 900_000, partyId: null, projectId: w.projectId },
    ]);

    expect((await go(w.accountant, 'POST', `/api/gst/advances/${adv.id}/adjust`, { salesInvoiceId: invoiceId, taxablePaise: 10_000_001, date: '2026-11-28' })).json().code).toBe('EXCEEDS_ADVANCE');
    const part = await ok(await go(w.accountant, 'POST', `/api/gst/advances/${adv.id}/adjust`, { salesInvoiceId: invoiceId, taxablePaise: 4_000_000, date: '2026-11-30' }), 201);
    expect(part).toMatchObject({ cgstPaise: 360_000, sgstPaise: 360_000 });
    await postVoucher(part.voucherId);
    const list = await ok(await go(w.owner, 'GET', '/api/gst/advances'));
    expect(list[0]).toMatchObject({ taxVoucherStatus: 'posted', adjustedTaxablePaise: 4_000_000, balanceTaxablePaise: 6_000_000, taxPaise: 1_800_000 });
  });

  it('summarises outward supplies like GSTR-1 (B2B, B2CS, HSN, documents, advances)', async () => {
    const g = await ok(await go(w.manager, 'GET', '/api/gst/gstr1?period=2026-11'));
    expect(g.b2b).toHaveLength(1);
    expect(g.b2b[0]).toMatchObject({ gstin: '23AAACV1234K1Z2', valuePaise: 59_000_000, rates: [{ gstBps: 1800, taxablePaise: 50_000_000, cgstPaise: 4_500_000, sgstPaise: 4_500_000 }] });
    expect(g.b2cl).toEqual([]);
    expect(g.b2cs).toEqual([{ placeOfSupply: '23', type: 'intra', gstBps: 1800, taxablePaise: 2_000_000, igstPaise: 0, cgstPaise: 180_000, sgstPaise: 180_000 }]);
    expect(g.hsn).toEqual([{ sac: '995411', gstBps: 1800, count: 2, taxablePaise: 52_000_000, igstPaise: 0, cgstPaise: 4_680_000, sgstPaise: 4_680_000 }]);
    expect(g.documents).toEqual([{ nature: 'Invoices for outward supply', from: expect.stringMatching(/^SI\//), to: expect.stringMatching(/^SI\//), total: 2, cancelled: 0 }]);
    expect(g.advancesReceived).toEqual([{ placeOfSupply: '23', gstBps: 1800, taxablePaise: 10_000_000, igstPaise: 0, cgstPaise: 900_000, sgstPaise: 900_000 }]);
    expect(g.advancesAdjusted[0]).toMatchObject({ taxablePaise: 4_000_000, cgstPaise: 360_000 });

    const s = await ok(await go(w.accountant, 'GET', '/api/gst/summary?period=2026-11'));
    expect(s.advances).toEqual({ taxOnAdvancesPaise: 1_800_000, setOffPaise: 720_000, openBalancePaise: 1_080_000 });
    expect(s.outputTaxPaise).toBe(9_360_000);
    expect(s.reconciliation.period).toBe('2026-11');
    expect(s.heldFromSuppliersPaise).toBe(18_000);
  });
});

describe('GST on advances stays tied to the receipts and invoices behind it', () => {
  async function receipt(date: string, accountCode: '2160' | '1130', paise: number, partyId = w.gstClientId) {
    const v = await ok(
      await go(w.accountant, 'POST', '/api/vouchers', {
        type: 'receipt',
        date,
        narration: 'Client receipt',
        projectId: w.projectId,
        lines: [
          { accountId: w.A['1110'], debitPaise: paise },
          { accountId: w.A[accountCode] ?? (await systemAccount(w.db, accountCode)).id, partyId, creditPaise: paise },
        ],
      }),
      201,
    );
    await attachReceipt(w, v.id);
    await postVoucher(v.id);
    return v.id as string;
  }
  async function invoice(date: string, taxablePaise: number, placeOfSupply = '23') {
    const i = await ok(
      await go(w.accountant, 'POST', '/api/sales-invoices', {
        partyId: w.gstClientId,
        projectId: w.projectId,
        invoiceDate: date,
        placeOfSupply,
        lines: [{ description: 'RCC work', sac: '995411', taxablePaise, gstBps: 1800 }],
      }),
      201,
    );
    for (const [u, a] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) await ok(await go(u, 'POST', `/api/sales-invoices/${i.id}/${a}`));
    return i.id as string;
  }
  async function advance(voucherId: string) {
    const adv = await ok(await go(w.accountant, 'POST', '/api/gst/advances', { voucherId, partyId: w.gstClientId, gstBps: 1800 }), 201);
    await postVoucher(adv.taxVoucherId);
    return adv as { id: string; taxablePaise: number };
  }
  const adjust = (id: string, salesInvoiceId: string, taxablePaise: number) => go(w.accountant, 'POST', `/api/gst/advances/${id}/adjust`, { salesInvoiceId, taxablePaise, date: '2026-12-20' });

  it('caps set-offs on one invoice at its taxable value and tax, across advances, and needs the same supply type', async () => {
    const a1 = await advance(await receipt('2026-12-02', '2160', 11_800_000)); // ₹1,00,000 taxable
    const a2 = await advance(await receipt('2026-12-03', '2160', 11_800_000));
    const inv = await invoice('2026-12-15', 10_000_000); // ₹1,00,000 taxable, ₹18,000 GST
    await ok(await adjust(a1.id, inv, 10_000_000), 201);
    // The second advance would set off the same output tax again.
    expect((await adjust(a2.id, inv, 10_000_000)).json().code).toBe('EXCEEDS_INVOICE');
    expect((await adjust(a2.id, inv, 1)).json().code).toBe('EXCEEDS_INVOICE');

    const igstInvoice = await invoice('2026-12-16', 10_000_000, '27');
    expect((await adjust(a2.id, igstInvoice, 1_000_000)).json().code).toBe('INTER_STATE_MISMATCH');
  });

  it('offers only receipts that pay in advance, and keeps a receipt with booked advance tax from being cancelled', async () => {
    // A receipt that settles the client's invoices is not an advance.
    const settles = await receipt('2026-12-21', '1130', 1_000_000);
    const cands = await ok(await go(w.accountant, 'GET', '/api/gst/advances/candidates'));
    expect(cands.find((c: { voucherId: string }) => c.voucherId === settles)).toBeUndefined();
    expect((await go(w.accountant, 'POST', '/api/gst/advances', { voucherId: settles, partyId: w.gstClientId, gstBps: 1800 })).json().code).toBe('NOT_AN_ADVANCE');

    // Paid beyond everything invoiced: only the excess is an advance.
    const [bal] = (await w.db.execute<{ v: string }>(sql`select coalesce(sum(l.debit_paise - l.credit_paise), 0)::text as v from journal_lines l join accounts a on a.id = l.account_id where a.system_key = '1130' and l.party_id = ${w.gstClientId}`)).rows;
    const owed = Number(bal!.v);
    const beyond = await receipt('2026-12-22', '1130', owed + 2_360_000);
    const c2 = (await ok(await go(w.accountant, 'GET', '/api/gst/advances/candidates'))).find((c: { voucherId: string }) => c.voucherId === beyond);
    expect(c2).toMatchObject({ amountPaise: 2_360_000 });
    expect((await go(w.accountant, 'POST', '/api/gst/advances', { voucherId: beyond, partyId: w.gstClientId, gstBps: 1800, amountPaise: 2_360_001 })).json().code).toBe('AMOUNT_EXCEEDS_RECEIPT');
    const adv = await advance(beyond);
    expect(adv.taxablePaise).toBe(2_000_000);

    const cancel = await go(w.owner, 'POST', `/api/vouchers/${beyond}/cancel`, { comment: 'Bounced cheque' });
    expect(cancel.json().code).toBe('RECEIPT_HAS_GST_ADVANCE');
  });
});
