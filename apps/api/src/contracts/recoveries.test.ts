import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { contractorRecoveries } from '../db/schema/inventory.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

/**
 * Site recoveries (stream B: wastage and lost tools charged to a contractor) deducted on RA bills
 * (stream A): offered from GET /api/wastage/recoverable, linked on the deduction line, marked
 * recovered when the bill posts (Cr 5310 on the project that bore the loss), opened again when
 * the bill is cancelled.
 */

let w: BillWorld;
let cement: string;
let woId: string;
let woItemId: string;
let otherContractor: string;
const recs: Record<string, { id: string; amountPaise: number; projectId: string; sourceNo: string }> = {};

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;
const act = (u: Signed, path: string, id: string, action: string, comment?: string) => call(w.app, u, 'POST', `/api/${path}/${id}/${action}`, comment ? { comment } : {});
/** A posted journal setting the recovery off against what we owe the contractor: Dr 2110 (the contractor), Cr 5310 (the site). */
async function setOffJournal(amountPaise: number, projectId: string): Promise<string> {
  const v = ok(
    await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'journal', date: '2026-12-08', narration: 'Wastage set off against the contractor',
      lines: [
        { accountId: (await systemAccount(w.db, '2110')).id, partyId: w.contractorId, projectId, debitPaise: amountPaise },
        { accountId: (await systemAccount(w.db, '5310')).id, projectId, creditPaise: amountPaise },
      ],
    }),
    201,
  );
  for (const [u, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, u, 'POST', `/api/vouchers/${v.id}/${action}`, {}));
  return ok(await call(w.app, w.accountant, 'GET', `/api/vouchers/${v.id}`)).docNo;
}

const photo = async (u: Signed, docType: string, docId: string) =>
  ok(await upload(w.app, u, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);

/** An approved wastage of `qty` bags charged to `contractorId`; returns its open recovery. */
async function wastage(projectId: string, qty: string, contractorId: string) {
  const x = ok(await call(w.app, w.manager, 'POST', '/api/wastage', { projectId, wastageDate: '2026-12-05', itemId: cement, qty, reason: 'handling', note: 'Bags burst', contractorId }), 201);
  await photo(w.manager, 'wastage', x.id);
  ok(await act(w.manager, 'wastage', x.id, 'submit'));
  ok(await act(w.owner, 'wastage', x.id, 'approve'));
  const [r] = await w.db.select().from(contractorRecoveries).where(eq(contractorRecoveries.sourceId, x.id));
  return r!;
}

async function verifiedMb(date: string, length: string) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: woId, mbDate: date, lines: [{ woItemId, location: 'Block A', description: 'Wall', length, breadth: '0.23', height: '3' }] }), 201);
  await photo(w.supervisor, 'measurement', mb.id);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  ok(await act(w.manager, 'measurements', mb.id, 'approve'));
}

beforeAll(async () => {
  w = await billWorld();
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', gstBps: 1800 }), 201).id;
  for (const projectId of [w.projectId, w.otherProjectId]) {
    await w.db.insert(stockMovements).values({ projectId, itemId: cement, date: '2026-12-01', type: 'GRN_IN', qty: '100', unitCostPaise: 400_00, valuePaise: 40_000_00, sourceType: 'opening', createdBy: w.owner.id });
  }
  ok(await call(w.app, w.manager, 'PUT', `/api/contractors/${w.contractorId}/profile`, { model: 'sqft_rate', trades: 'Civil', defaultRetentionBps: 0, tdsSection: null }));
  otherContractor = ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name: 'Shyam Labour Contractor', pan: 'ABCPS1234K', profile: { model: 'labour_only' } }), 201).id;
  const card = ok(
    await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
      contractorId: w.contractorId,
      title: 'Ram civil rates',
      validFrom: '2026-11-01',
      items: [{ description: 'Brickwork 230 mm', uom: 'cum', measureType: 'volume', ratePaise: 500_000, gstBps: 0 }],
    }),
    201,
  );
  const wo = ok(
    await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId: w.contractorId,
      projectId: w.projectId,
      rateCardId: card.id,
      contractModel: 'sqft_rate',
      title: 'Brickwork, Block A',
      woDate: '2026-12-01',
      retentionBps: 0,
      items: [{ rateItemId: card.items[0].id, qty: '100' }],
    }),
    201,
  );
  woId = wo.id;
  ok(await act(w.accountant, 'work-orders', woId, 'submit'));
  ok(await act(w.manager, 'work-orders', woId, 'verify'));
  woItemId = ok(await act(w.owner, 'work-orders', woId, 'approve')).items[0].id;

  // Two recoveries from Ram (one on each site) and one from Shyam.
  const here = await wastage(w.projectId, '5', w.contractorId);
  const there = await wastage(w.otherProjectId, '2', w.contractorId);
  const shyams = await wastage(w.projectId, '1', otherContractor);
  for (const [k, r] of Object.entries({ here, there, shyams })) recs[k] = { id: r.id, amountPaise: r.amountPaise, projectId: r.projectId, sourceNo: r.sourceNo };
}, 90_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('RA bill deductions from site recoveries', () => {
  let billId: string;

  it('offers the contractor’s open recoveries, oldest first, none held yet', async () => {
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`));
    expect(r.recoveries.map((x: { id: string }) => x.id)).toEqual([recs.here!.id, recs.there!.id]);
    expect(r.recoveries.every((x: { heldBy: unknown }) => x.heldBy === null)).toBe(true);
    expect(r.totalPaise).toBe(recs.here!.amountPaise + recs.there!.amountPaise);
  });

  it('refuses another contractor’s recovery and the same recovery twice', async () => {
    await verifiedMb('2026-12-06', '10');
    const line = (id: string, amountPaise = 1) => ({ kind: 'other', reason: 'Wastage', amountPaise, recoveryId: id });
    expect(code(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: '2026-12-07', deductions: [line(recs.shyams!.id)] }))).toBe('RECOVERY_OTHER_CONTRACTOR');
    expect(code(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: '2026-12-07', deductions: [line(recs.here!.id), line(recs.here!.id)] }))).toBe('DUPLICATE_RECOVERY');
  });

  it('deducts a linked recovery in full (kind and amount follow the recovery) and marks it held', async () => {
    const b = ok(
      await call(w.app, w.accountant, 'POST', '/api/ra-bills', {
        workOrderId: woId,
        billDate: '2026-12-07',
        contractorBillNo: 'SCW/77',
        deductions: [
          { kind: 'other', reason: `${recs.here!.sourceNo}: cement bags burst`, amountPaise: 1, recoveryId: recs.here!.id },
          { kind: 'wastage', reason: `${recs.there!.sourceNo}: cement at Sharma Villa`, amountPaise: 1, recoveryId: recs.there!.id },
          { kind: 'penalty', reason: 'Two days late on the plinth', amountPaise: 2_000_00 },
        ],
      }),
      201,
    );
    billId = b.id;
    expect(b.deductions).toEqual([
      { lineNo: 1, kind: 'wastage', reason: `${recs.here!.sourceNo}: cement bags burst`, amountPaise: recs.here!.amountPaise, recoveryId: recs.here!.id },
      { lineNo: 2, kind: 'wastage', reason: `${recs.there!.sourceNo}: cement at Sharma Villa`, amountPaise: recs.there!.amountPaise, recoveryId: recs.there!.id },
      { lineNo: 3, kind: 'penalty', reason: 'Two days late on the plinth', amountPaise: 2_000_00, recoveryId: null },
    ]);
    expect(b.deductionsPaise).toBe(recs.here!.amountPaise + recs.there!.amountPaise + 2_000_00);
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`));
    expect(r.recoveries.find((x: { id: string }) => x.id === recs.here!.id).heldBy).toMatchObject({ raBillId: billId, status: 'draft' });
  });

  it('posts Cr 5310 on the project that bore each loss and marks the recoveries recovered', async () => {
    ok(await act(w.accountant, 'ra-bills', billId, 'submit'));
    ok(await act(w.manager, 'ra-bills', billId, 'verify'));
    const p = ok(await act(w.owner, 'ra-bills', billId, 'approve'));
    expect(p.status).toBe('posted');
    const lines = await entryLines(w.db, p.journalEntryId);
    const r5310 = lines.filter((l) => l.code === '5310');
    expect(r5310).toHaveLength(2);
    expect(r5310.find((l) => l.projectId === w.projectId)!.credit).toBe(recs.here!.amountPaise + 2_000_00);
    expect(r5310.find((l) => l.projectId === w.otherProjectId)!.credit).toBe(recs.there!.amountPaise);
    // The wastage itself stays charged once (Dr 5610 at approval); the recovery posts nothing more.
    const rows = await w.db.select().from(contractorRecoveries).where(eq(contractorRecoveries.raBillId, billId));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ status: 'recovered', raBillRef: p.docNo, recoveredOn: '2026-12-07' });
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`)).recoveries).toEqual([]);
  });

  it('opens the recoveries again when the bill is cancelled', async () => {
    ok(await act(w.owner, 'ra-bills', billId, 'cancel', 'Wrong measurements'));
    const rows = await w.db.select().from(contractorRecoveries).where(eq(contractorRecoveries.contractorId, w.contractorId));
    expect(rows.every((r) => r.status === 'open' && r.raBillId === null && r.raBillRef === null)).toBe(true);
    const r = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`));
    expect(r.recoveries.map((x: { heldBy: unknown }) => x.heldBy)).toEqual([null, null]);
  });

  it('refuses a recovery already on another live bill, and one settled since it was put on a draft', async () => {
    const a = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: '2026-12-08', deductions: [{ kind: 'wastage', reason: 'Cement', amountPaise: 1, recoveryId: recs.here!.id }] }), 201);
    // Settled outside the bill (B's own endpoint) while the bill is a draft: submit re-checks.
    const jv = await setOffJournal(recs.here!.amountPaise, recs.here!.projectId);
    ok(await call(w.app, w.accountant, 'POST', `/api/wastage/recoveries/${recs.here!.id}/recover`, { voucherNo: jv }));
    expect(code(await act(w.accountant, 'ra-bills', a.id, 'submit'))).toBe('RECOVERY_NOT_OPEN');
    ok(await call(w.app, w.accountant, 'PATCH', `/api/ra-bills/${a.id}`, { deductions: [{ kind: 'wastage', reason: 'Cement', amountPaise: 1, recoveryId: recs.there!.id }] }));
    // A bill on another order of the same contractor cannot take it while this draft holds it.
    const wo = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${woId}`));
    const wo2 = ok(
      await call(w.app, w.accountant, 'POST', '/api/work-orders', {
        contractorId: w.contractorId,
        projectId: w.projectId,
        rateCardId: wo.rateCardId,
        contractModel: 'sqft_rate',
        title: 'Brickwork, Block B',
        woDate: '2026-12-01',
        retentionBps: 0,
        items: [{ rateItemId: wo.items[0].rateItemId, qty: '50' }],
      }),
      201,
    );
    ok(await act(w.accountant, 'work-orders', wo2.id, 'submit'));
    ok(await act(w.manager, 'work-orders', wo2.id, 'verify'));
    const issued = ok(await act(w.owner, 'work-orders', wo2.id, 'approve'));
    const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo2.id, mbDate: '2026-12-08', lines: [{ woItemId: issued.items[0].id, location: 'Block B', description: 'Wall', length: '5', breadth: '0.23', height: '3' }] }), 201);
    await photo(w.supervisor, 'measurement', mb.id);
    ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
    ok(await act(w.manager, 'measurements', mb.id, 'approve'));
    expect(code(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo2.id, billDate: '2026-12-08', deductions: [{ kind: 'wastage', reason: 'Cement', amountPaise: 1, recoveryId: recs.there!.id }] }))).toBe('RECOVERY_ON_OTHER_BILL');
    const held = ok(await call(w.app, w.accountant, 'GET', `/api/wastage/recoverable?contractorId=${w.contractorId}`)).recoveries;
    expect(held).toHaveLength(1);
    expect(held[0].heldBy).toMatchObject({ raBillId: a.id });
  });
});
