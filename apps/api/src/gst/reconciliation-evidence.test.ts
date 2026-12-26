import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld | undefined;
const date = '2026-11-10';
const invoiceNo = 'FICTIONAL-GST-EVIDENCE-1';
type Kind = 'purchase' | 'ra';
type Taxes = { cgst?: number; sgst?: number; igst?: number };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => call(w!.app, actor, method, url, payload);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const action = (actor: Signed, path: string, id: string, step: string, payload: object = {}) => go(actor, 'POST', `/api/${path}/${id}/${step}`, payload);
async function photo(actor: Signed, docType: string, docId: string) {
  ok(await upload(w!.app, actor, { docType, docId }, { filename: 'fictional-evidence.jpg', content: SAMPLE.jpeg }), 201);
}
async function post(path: string, id: string) {
  for (const [actor, step] of [[w!.accountant, 'submit'], [w!.manager, 'verify'], [w!.owner, 'approve']] as const) ok(await action(actor, path, id, step));
  return ok(await go(w!.accountant, 'GET', `/api/${path}/${id}`));
}
async function postedBill(kind: Kind, billDate = date) {
  if (kind === 'purchase') {
    const bill = ok(await go(w!.accountant, 'POST', '/api/purchase-bills', {
      partyId: w!.mhVendorId, billNo: invoiceNo, billDate, projectId: w!.projectId, placeOfSupply: '27',
      lines: [{ description: 'Fictional evidence material', hsnSac: '2523', accountId: w!.A['5100'], qty: '1', unit: 'nos', ratePaise: 100_000, gstBps: 1800 }],
    }), 201);
    await photo(w!.accountant, 'purchase_bill', bill.id);
    const posted = await post('purchase-bills', bill.id);
    expect(posted).toMatchObject({ status: 'posted', taxablePaise: 100_000, igstPaise: 18_000 });
    return { id: bill.id as string, path: 'purchase-bills', partyId: w!.mhVendorId, gstin: '27ABCDE1234F1Z5' };
  }
  ok(await go(w!.manager, 'PUT', `/api/contractors/${w!.contractorId}/profile`, { model: 'sqft_rate', defaultRetentionBps: 0, tdsSection: null }));
  const card = ok(await go(w!.accountant, 'POST', '/api/rate-cards', {
    contractorId: w!.contractorId, title: 'Fictional GST evidence rates', validFrom: date,
    items: [{ description: 'Fictional measured work', uom: 'sqm', measureType: 'area', ratePaise: 100_000, gstBps: 1800 }],
  }), 201);
  const wo = ok(await go(w!.accountant, 'POST', '/api/work-orders', {
    contractorId: w!.contractorId, projectId: w!.projectId, rateCardId: card.id, contractModel: 'sqft_rate',
    title: 'Fictional GST evidence order', woDate: date, retentionBps: 0, items: [{ rateItemId: card.items[0].id, qty: '10' }],
  }), 201);
  const issued = await post('work-orders', wo.id);
  const mb = ok(await go(w!.supervisor, 'POST', '/api/measurements', {
    workOrderId: wo.id, mbDate: date, lines: [{ woItemId: issued.items[0].id, location: 'Fictional wall', length: '1', height: '1' }],
  }), 201);
  await photo(w!.supervisor, 'measurement', mb.id);
  ok(await action(w!.supervisor, 'measurements', mb.id, 'submit'));
  ok(await action(w!.manager, 'measurements', mb.id, 'approve'));
  const bill = ok(await go(w!.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: date, contractorBillNo: invoiceNo, advanceRecoveryPaise: 0 }), 201);
  const posted = await post('ra-bills', bill.id);
  expect(posted).toMatchObject({ status: 'posted', grossPaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000 });
  return { id: bill.id as string, path: 'ra-bills', partyId: w!.contractorId, gstin: '23ABCDE1234F1Z5' };
}
function portal(gstin: string, period: string, tax: Taxes, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ data: {
    gstin: '23AAAFA1234B1Z9', rtnprd: period.slice(5) + period.slice(0, 4), gendt: '14-12-2026',
    docdata: { b2b: [{ ctin: gstin, trdnm: 'Fictional evidence supplier', inv: [{
      inum: invoiceNo, typ: 'R', dt: '10-11-2026', pos: '23', rev: 'N', itcavl: 'Y',
      val: 1000 + (tax.cgst ?? 0) + (tax.sgst ?? 0) + (tax.igst ?? 0),
      items: [{ num: 1, rt: 18, txval: 1000, cgst: tax.cgst ?? 0, sgst: tax.sgst ?? 0, igst: tax.igst ?? 0, cess: 0 }], ...extra,
    }] }] },
  } });
}
async function imported(gstin: string, period: string, tax: Taxes, extra?: Record<string, unknown>) {
  ok(await go(w!.accountant, 'POST', '/api/gst/gstr2b/import', { content: portal(gstin, period, tax, extra), fileName: 'fictional-evidence.json' }), 201);
  return ok(await go(w!.accountant, 'GET', `/api/gst/reconciliation?period=${period}`));
}
async function resolve(id: string, resolution = 'flagged', note = 'Fictional evidence reviewed') {
  return go(w!.accountant, 'POST', `/api/gst/reconciliation/${id}/resolve`, { resolution, note });
}
beforeEach(async () => { w = await billWorld(); }, 60_000);
afterEach(async () => { await w?.ctx.close(); w = undefined; });

describe('GSTR-2B decisions are tied to current source and tax evidence', () => {
  for (const kind of ['purchase', 'ra'] as const) for (const period of ['2026-11', '2026-12']) {
    it(`${kind} cancellation invalidates the ${period} portal evidence and excludes stale amounts until deliberate reconciliation`, async () => {
      const bill = await postedBill(kind);
      const before = await imported(bill.gstin, period, kind === 'purchase' ? { igst: 160 } : { cgst: 80, sgst: 80 });
      const row = before.items.find((i: { billId?: string; raBillId?: string }) => (kind === 'purchase' ? i.billId : i.raBillId) === bill.id);
      expect(row).toMatchObject({ status: 'amount_mismatch', itcAtRiskPaise: 2000 });
      ok(await resolve(row.id));
      const held = ok(await go(w!.owner, 'GET', '/api/gst/holds'));
      expect(held.find((h: { partyId: string }) => h.partyId === bill.partyId)).toMatchObject({ flaggedPaise: 2000 });
      ok(await action(w!.owner, bill.path, bill.id, 'cancel', { comment: 'Fictional source cancellation' }));
      expect(ok(await go(w!.accountant, 'GET', `/api/${bill.path}/${bill.id}`)).status).toBe('cancelled');
      const stale = ok(await go(w!.accountant, 'GET', `/api/gst/reconciliation?period=${period}`));
      expect(stale.summary).toMatchObject({ staleCount: 1, itcAtRiskPaise: 0, unclaimedItcPaise: 0, openIssues: 0, flagged: 0 });
      expect(stale.items.find((i: { id: string }) => i.id === row.id)).toMatchObject({ stale: true });
      const afterHolds = ok(await go(w!.owner, 'GET', '/api/gst/holds'));
      expect(afterHolds.reduce((sum: number, h: { flaggedPaise: number; openPaise: number }) => sum + h.flaggedPaise + h.openPaise, 0)).toBe(0);
      const attempt = await resolve(row.id, 'open');
      expect(attempt.statusCode).toBe(409);
      expect(attempt.json().code).toBe('RECON_STALE');
      const rebuilt = ok(await go(w!.accountant, 'POST', '/api/gst/reconcile', { period }));
      expect(rebuilt.staleCount).toBe(0);
      const after = ok(await go(w!.accountant, 'GET', `/api/gst/reconciliation?period=${period}`));
      expect(after.summary).toMatchObject({ staleCount: 0, itcAtRiskPaise: 0, unclaimedItcPaise: 16000 });
      expect(after.items).toHaveLength(1);
      expect(after.items[0]).toMatchObject({ status: 'missing_in_books', billId: null, raBillId: null, resolution: 'open', note: null });
      expect(after.items[0].stale).not.toBe(true);
    });
  }

  it('keeps the decision and item ID when reimported semantic evidence is exactly unchanged', async () => {
    const bill = await postedBill('purchase');
    const first = await imported(bill.gstin, '2026-11', { igst: 160 });
    const row = first.items[0];
    ok(await resolve(row.id, 'accepted', 'Fictional unchanged evidence decision'));
    const again = await imported(bill.gstin, '2026-11', { igst: 160 });
    expect(again.items).toHaveLength(1);
    expect(again.items[0]).toMatchObject({ id: row.id, resolution: 'accepted', note: 'Fictional unchanged evidence decision' });
    expect(again.summary).toMatchObject({ staleCount: 0, itcAtRiskPaise: 0 });
  });

  it.each([
    { name: 'a changed tax amount', first: { igst: 160 }, next: { igst: 140 }, risk: 4000 },
    { name: 'different tax heads with the same total', first: { igst: 160 }, next: { cgst: 80, sgst: 80 }, risk: 2000 },
  ])('rotates the item and requires a new decision for $name', async ({ first, next, risk }) => {
    const bill = await postedBill('purchase');
    const before = await imported(bill.gstin, '2026-11', first);
    const row = before.items[0];
    ok(await resolve(row.id, 'accepted', 'Fictional old evidence acceptance'));
    const changed = await imported(bill.gstin, '2026-11', next);
    expect(changed.items).toHaveLength(1);
    expect(changed.items[0]).toMatchObject({ status: 'amount_mismatch', resolution: 'open', note: null, resolvedAt: null, itcAtRiskPaise: risk });
    expect(changed.items[0].id).not.toBe(row.id);
    expect(changed.summary).toMatchObject({ staleCount: 0, itcAtRiskPaise: risk, openIssues: 1 });
    expect([404, 409]).toContain((await resolve(row.id, 'accepted', 'Fictional old open dialog')).statusCode);
    const current = ok(await go(w!.accountant, 'GET', '/api/gst/reconciliation?period=2026-11'));
    expect(current.items[0]).toMatchObject({ id: changed.items[0].id, resolution: 'open', note: null });
  });

  it('allows a matched invoice with unavailable credit to be flagged and held', async () => {
    const bill = await postedBill('purchase');
    const before = await imported(bill.gstin, '2026-11', { igst: 180 }, { itcavl: 'N' });
    expect(before.items[0]).toMatchObject({ status: 'matched', itcAtRiskPaise: 18000, resolution: 'open' });
    ok(await resolve(before.items[0].id));
    const holds = ok(await go(w!.owner, 'GET', '/api/gst/holds'));
    expect(holds.find((h: { partyId: string }) => h.partyId === bill.partyId)).toMatchObject({ flaggedPaise: 18000 });
    const after = ok(await go(w!.accountant, 'GET', '/api/gst/reconciliation?period=2026-11'));
    expect(after.items[0]).toMatchObject({ status: 'matched', resolution: 'flagged', itcAtRiskPaise: 18000 });
    expect(after.summary).toMatchObject({ flagged: 1, itcAtRiskPaise: 18000 });
  });
});

it('keeps portal-only credit marked unavailable out of the unclaimed amount and refuses a zero hold', async () => {
  const report = await imported('27ABCDE1234F1Z5', '2026-11', { igst: 180 }, { itcavl: 'N' });
  expect(report.summary.counts.missing_in_books).toBe(1);
  const attempt = await resolve(report.items[0].id);
  expect(attempt.statusCode).toBe(409);
  expect(attempt.json().code).toBe('NOTHING_TO_HOLD');
  expect(report.summary.unclaimedItcPaise).toBe(0);
  expect(report.items[0].portalTaxPaise).toBe(18000);
});

it('shows full booked exposure if a mismatched invoice also marks all of its input credit unavailable', async () => {
  const bill = await postedBill('purchase');
  const report = await imported(bill.gstin, '2026-11', { igst: 160 }, { itcavl: 'N' });
  expect(report.summary.itcAtRiskPaise).toBe(18000);
  expect(report.items[0]).toMatchObject({ status: 'amount_mismatch', itcAtRiskPaise: 18000 });
  expect(report.items[0].detail).toMatch(/not available/i);
});

it('excludes an unresolved cancelled bill from the escalation queue and reopens a replacement as a new source', async () => {
  const bill = await postedBill('purchase');
  const report = await imported(bill.gstin, '2026-11', { igst: 160 });
  const source = report.items[0];
  const due = new Date(Date.now() + 73 * 3_600_000);
  // Only the GST source is under test: Pass 8's return due dates (statutory_due) would also open tickets for these postings.
  await w!.db.execute(sql`update escalation_rules set active = false where source = 'statutory_due'`);
  expect((await evaluateEscalations(w!.db, due)).opened).toBe(1);
  ok(await action(w!.owner, bill.path, bill.id, 'cancel', { date: '2026-12-05', comment: 'Fictional source replaced' }));
  expect((await evaluateEscalations(w!.db, due)).resolved).toBe(1);
  const replacement = await postedBill('purchase');
  const stale = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
  expect(stale.items).toMatchObject([{ stale: true, billId: bill.id }]);
  expect(stale.summary).toMatchObject({ staleCount: 1, openIssues: 0, itcAtRiskPaise: 0 });
  const blocked = await resolve(source.id);
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json().code).toBe('RECON_STALE');
  ok(await go(w!.owner, 'POST', '/api/gst/reconcile', { period: '2026-11' }));
  const current = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
  expect(current.items).toMatchObject([{ stale: false, billId: replacement.id, resolution: 'open' }]);
  expect(current.items[0].id).not.toBe(source.id);
});

it('matches the invoice year across reused supplier numbers and keeps the other year outstanding', async () => {
  const earlier = await postedBill('purchase', '2025-11-10');
  const current = await postedBill('purchase');
  const report = await imported(current.gstin, '2026-12', { igst: 180 });
  expect(report.items).toMatchObject([{ billId: current.id, status: 'matched' }]);
  ok(await go(w!.accountant, 'POST', '/api/gst/reconcile', { period: '2025-11' }));
  const old = ok(await go(w!.manager, 'GET', '/api/gst/reconciliation?period=2025-11'));
  expect(old.items).toMatchObject([{ billId: earlier.id, status: 'missing_in_2b', stale: false }]);
});

it('stops a prior hold when a later portal return identifies that exact bill, before refreshing the early month', async () => {
  const current = await postedBill('purchase');
  ok(await go(w!.accountant, 'POST', '/api/gst/reconcile', { period: '2026-11' }));
  const original = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
  const item = original.items[0];
  ok(await resolve(item.id));
  expect(ok(await go(w!.owner, 'GET', '/api/gst/holds'))).toMatchObject([{ flaggedPaise: 18000 }]);
  const report = await imported(current.gstin, '2026-12', { igst: 180 });
  expect(report.items).toMatchObject([{ billId: current.id, status: 'matched' }]);
  expect(ok(await go(w!.owner, 'GET', '/api/gst/holds'))).toEqual([]);
  const old = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
  expect(old.items).toMatchObject([{ stale: true, staleReason: 'reported_later' }]);
  expect(old.summary).toMatchObject({ staleCount: 1, itcAtRiskPaise: 0, flagged: 0 });
  expect((await resolve(item.id, 'open')).statusCode).toBe(409);
  const summary = ok(await go(w!.accountant, 'POST', '/api/gst/reconcile', { period: '2026-11' }));
  expect(summary).toMatchObject({ total: 0, staleCount: 0 });
});

it('keeps a replacement outstanding until a different portal period links that exact bill ID', async () => {
  const original = await postedBill('purchase');
  const portalMonth = await imported(original.gstin, '2026-12', { igst: 180 });
  expect(portalMonth.items).toMatchObject([{ billId: original.id, status: 'matched' }]);
  ok(await action(w!.owner, original.path, original.id, 'cancel', { date: '2026-12-10', comment: 'Fictional late correction' }));
  const replacement = await postedBill('purchase', '2026-11-12');
  ok(await go(w!.owner, 'POST', '/api/gst/reconcile', { period: '2026-11' }));
  const pending = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
  expect(pending.items).toMatchObject([{ billId: replacement.id, status: 'missing_in_2b', stale: false }]);
  expect(pending.summary.itcAtRiskPaise).toBe(18000);
  ok(await go(w!.owner, 'POST', '/api/gst/reconcile', { period: '2026-12' }));
  const refreshed = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-12'));
  expect(refreshed.items).toMatchObject([{ billId: replacement.id, status: 'date_mismatch', resolution: 'open' }]);
  expect(ok(await go(w!.owner, 'GET', '/api/gst/holds'))).toEqual([]);
});

it('reserves the literal invoice for its own bill before punctuation-insensitive fallbacks in either import order', async () => {
  const bill = await postedBill('purchase');
  const file = JSON.parse(portal(bill.gstin, '2026-11', { igst: 180 }));
  const exact = file.data.docdata.b2b[0].inv[0];
  const other = { ...exact, inum: invoiceNo.replaceAll('-', '/') };
  for (const order of [[other, exact], [exact, other]]) {
    file.data.docdata.b2b[0].inv = order;
    ok(await go(w!.accountant, 'POST', '/api/gst/gstr2b/import', { content: JSON.stringify(file) }), 201);
    const { items } = ok(await go(w!.owner, 'GET', '/api/gst/reconciliation?period=2026-11'));
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ invoiceNo, billId: bill.id, status: 'matched' }),
      expect.objectContaining({ invoiceNo: other.inum, billId: null, status: 'missing_in_books' }),
    ]));
  }
});
