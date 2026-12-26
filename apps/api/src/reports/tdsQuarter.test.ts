import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { journalEntries } from '../db/schema/accounting.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { contractor, verifiedMeasurement } from '../test/workOrders.js';

/** Pass 9, 1.4: the quarterly TDS statement working (Form 26Q under the 1961 Act; CA to confirm). */
let w: BillWorld;

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/** An issued work order at ₹1,000 a cum for 100 cum. */
async function workOrder(contractorId: string, title: string) {
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId, title: `${title} rates`, validFrom: '2026-11-01',
    items: [{ description: `${title} labour`, uom: 'cum', measureType: 'volume', ratePaise: 100_000, gstBps: 0 }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-11-01', retentionBps: 500,
    items: [{ rateItemId: card.items[0].id, qty: '100' }],
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  const issued = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  return { id: wo.id as string, itemId: issued.items[0].id as string };
}

async function raBill(woId: string, billDate: string) {
  const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate, deductions: [] }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
  return ok(await call(w.app, w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
}

let raDocNo: string;
beforeAll(async () => {
  w = await billWorld();
  const mason = await contractor(w, 'Mohan Masonry (fictional)', 'ABCPM1234K');
  const wo = await workOrder(mason, 'Brickwork');
  await verifiedMeasurement(w, wo, '2026-11-14', '100');
  raDocNo = (await raBill(wo.id, '2026-11-15')).docNo;
  await w.db.insert(complianceFilings).values({ kind: 'tds_deposit', period: '2026-11', filedOn: '2026-12-07', reference: '0510308-07122026-00042', filedBy: w.owner.id });

  // A supplier bill with TDS from a contractor with no PAN, in December.
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    placeOfSupply: '23', partyId: w.contractorId, billNo: 'D-1', billDate: '2026-12-10', projectId: w.projectId, tdsSection: '194C-OTH',
    lines: [{ description: 'Plaster', accountId: w.A['5100'], qty: '1', unit: 'job', ratePaise: 5_000_000, gstBps: 0 }],
  }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, user, 'POST', `/api/purchase-bills/${bill.id}/${action}`));
});
afterAll(async () => {
  await w.ctx.close();
});

describe('quarterly TDS statement working', () => {
  it('Q3 lists the RA bill and the November challan', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3'));
    expect(r.dueOn).toBe('2027-01-31');
    expect(r.note).toBe('Form 26Q under the 1961 Act (may now be Form 140 under the Income-tax Act 2025). CA to confirm.');
    const ra = r.deductions.filter((d: { document: string }) => d.document === raDocNo);
    expect(ra).toHaveLength(1);
    expect(ra[0]).toMatchObject({ section: '194C-IND', deductee: 'Mohan Masonry (fictional)', pan: 'ABCPM1234K', date: '2026-11-15', amountCreditedPaise: 10_000_000, tdsPaise: 100_000, rateBps: 100 });
    expect(r.deductions).toHaveLength(2);
    const challan = (m: string) => r.challans.find((c: { month: string }) => c.month === m);
    expect(challan('2026-11').challan).toEqual({ date: '2026-12-07', reference: '0510308-07122026-00042' });
    expect(challan('2026-10').challan).toBeNull();
    expect(challan('2026-12').challan).toBeNull();
    // Q4 has nothing yet; '26-27' is read the same as '2026-27'.
    const q4 = ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=26-27&quarter=4'));
    expect(q4.deductions).toEqual([]);
    expect(q4.dueOn).toBe('2027-05-31');
  });

  it('no PAN is marked', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3'));
    const noPan = r.deductions.find((d: { deductee: string }) => d.deductee === 'Ram Civil Works');
    expect(noPan).toMatchObject({ pan: null, note: 'PAN missing (higher TDS may apply)', date: '2026-12-10', section: '194C-OTH', amountCreditedPaise: 5_000_000, tdsPaise: 100_000 });
  });

  it('CSV has both blocks', async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3&format=csv');
    expect(res.statusCode, res.body).toBe(200);
    const lines = res.body.split('\r\n');
    expect(lines[0]).toBe('tan,section,deductee,pan,date,amount_credited,tds,rate_pct,document');
    expect(lines).toContain('tan,month,deposited,challan_date,challan');
    expect(res.body).toContain('0510308-07122026-00042');
    expect(res.body).toContain(`194C-IND,Mohan Masonry (fictional),ABCPM1234K,2026-11-15,100000.00,1000.00,1.00,${raDocNo}`);
  });

  it('a supervisor cannot see it', async () => {
    expect((await call(w.app, w.supervisor, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3')).statusCode).toBe(403);
  });
});

/** Review M-3: a quarter's working stays as filed when a deduction is cancelled in a later quarter. */
describe('a deduction cancelled after its quarter', () => {
  let septDoc: string;
  let decDoc: string;
  async function tdsBill(billNo: string, billDate: string) {
    const bill = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
      placeOfSupply: '23', partyId: w.contractorId, billNo, billDate, projectId: w.projectId, tdsSection: '194C-OTH',
      lines: [{ description: 'Shuttering', accountId: w.A['5100'], qty: '1', unit: 'job', ratePaise: 2_000_000, gstBps: 0 }],
    }), 201);
    ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
    let last: { docNo: string } = bill;
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) last = ok(await call(w.app, user, 'POST', `/api/purchase-bills/${bill.id}/${action}`));
    return { id: bill.id as string, docNo: last.docNo };
  }
  const entryOf = async (billId: string) =>
    (await w.db.select({ entryNo: journalEntries.entryNo }).from(journalEntries).where(and(eq(journalEntries.sourceType, 'purchase_bill'), eq(journalEntries.sourceId, billId), isNull(journalEntries.reversalOf))))[0]!.entryNo;

  beforeAll(async () => {
    const sept = await tdsBill('S-9', '2026-09-20');
    const dec = await tdsBill('D-9', '2026-12-12');
    septDoc = await entryOf(sept.id);
    decDoc = await entryOf(dec.id);
    for (const id of [sept.id, dec.id]) ok(await call(w.app, w.owner, 'POST', `/api/purchase-bills/${id}/cancel`, { comment: 'Fictional bill withdrawn', date: '2026-12-15' }));
  });

  it('Q2 still lists the September deduction as filed', async () => {
    const q2 = ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=2'));
    const row = q2.deductions.find((d: { document: string }) => d.document === septDoc);
    expect(row).toMatchObject({ date: '2026-09-20', tdsPaise: 40_000, correction: null });
  });

  it('Q3 shows it as a negative correction row, and leaves out the bill cancelled in the same quarter', async () => {
    const q3 = ok(await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3'));
    const docs = q3.deductions.map((d: { document: string }) => d.document);
    expect(docs).not.toContain(decDoc);
    const corr = q3.deductions.find((d: { document: string }) => d.document === septDoc);
    expect(corr).toMatchObject({ date: '2026-09-20', tdsPaise: -40_000, correction: 'Cancelled on 2026-12-15: correction statement needed for 26-27 Q2' });
    const csv = (await call(w.app, w.accountant, 'GET', '/api/reports/tds-quarter?fy=2026-27&quarter=3&format=csv')).body;
    expect(csv).toContain(`-400.00,2.00,${septDoc} (Cancelled on 2026-12-15: correction statement needed for 26-27 Q2)`);
  });
});
