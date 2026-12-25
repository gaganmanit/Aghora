import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { systemAccount } from '../accounting/accounts.js';
import { openBills } from '../analytics/outstanding.js';
import { accounts } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { billWorld, call, SAMPLE, upload, type BillWorld } from '../test/fixtures.js';
import { backendPid, waitForBlocked } from '../test/locks.js';
import { contractor, issuedWorkOrder, verifiedMeasurement } from '../test/workOrders.js';

/**
 * Pass 11 re-review N-1: an old bill must not be counted twice, whichever comes first. A bill that
 * is in the app (not cancelled) and also in the opening's party dues stops the opening's approval
 * (409, naming the bills). A bill that reached the app while the opening was being approved is
 * refused at its own approval (409 BILL_IN_OPENING). Names are fictional.
 */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

interface World {
  w: BillWorld;
  bank: string;
  verma: string;
  mistri: string;
  partner: string;
  wo: { id: string; itemId: string };
}

async function world(): Promise<World> {
  const w = await billWorld();
  const group = await systemAccount(w.db, '1120');
  const [b] = await w.db
    .insert(accounts)
    .values({ code: '1121', name: 'HDFC Bank ••4321 (fictional)', kind: 'asset', parentId: group.id, isCashBank: true })
    .returning({ id: accounts.id });
  const [v] = await w.db.insert(parties).values({ type: 'vendor', name: 'Verma Traders (fictional)', stateCode: '23' }).returning({ id: parties.id });
  const mistri = await contractor(w, 'Ramesh Mistri (fictional)', 'ABCPR1234K');
  const partner = ok(await call(w.app, w.owner, 'POST', '/api/parties', { type: 'partner', name: 'Mrs A. Sharma (fictional)', profitShareBps: 10_000 }), 201).id;
  const wo = await issuedWorkOrder(w, mistri, 'Brickwork', { woDate: '2026-11-10' });
  await verifiedMeasurement(w, wo, '2026-11-18', '10');
  return { w, bank: b!.id, verma: v!.id, mistri, partner, wo };
}

const steps = [['accountant', 'submit'], ['manager', 'verify'], ['owner', 'approve']] as const;

/** Submits and verifies; returns the approval's answer (or the first step that failed). */
async function chain(x: World, path: string, id: string, upTo: 'verify' | 'approve' = 'approve') {
  for (const [user, action] of steps) {
    const res = await call(x.w.app, x.w[user], 'POST', `/api/${path}/${id}/${action}`, {});
    if (res.statusCode !== 200 || action === upTo) return res;
  }
  throw new Error('unreachable');
}

/** Verma's supplier bill with the bill photo, as a draft. */
async function supplierBill(x: World, billNo: string, billDate: string, postingDate?: string): Promise<string> {
  const created = ok(await call(x.w.app, x.w.accountant, 'POST', '/api/purchase-bills', {
    partyId: x.verma, billNo, billDate, ...(postingDate ? { postingDate } : {}), projectId: x.w.projectId, placeOfSupply: '23', openGrnNote: 'Direct purchase',
    lines: [{ description: 'Cement', accountId: x.w.A['5100'], qty: '1', unit: 'bag', ratePaise: 4_000_000, gstBps: 0 }],
  }), 201);
  ok(await upload(x.w.app, x.w.accountant, { docType: 'purchase_bill', docId: created.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  return created.id;
}

/** The mistri's RA bill on the work order, with his own bill number, as a draft. */
async function raBill(x: World, contractorBillNo: string): Promise<string> {
  return ok(await call(x.w.app, x.w.accountant, 'POST', '/api/ra-bills', { workOrderId: x.wo.id, billDate: '2026-11-20', postingDate: '2026-12-01', contractorBillNo, deductions: [] }), 201).id;
}

/** A verified opening as on 1 Dec 2026 with the given old bills owed (credit) and the bank and capital to balance. */
async function verifiedOpening(x: World, dues: Array<{ partyId: string; docNo: string; docDate: string; paise: number }>): Promise<string> {
  const id = ok(await call(x.w.app, x.w.accountant, 'POST', '/api/opening-balances', { asOf: '2026-12-01', requestId: randomUUID() }), 201).opening.id;
  const put = async (section: string, rows: unknown[]) => {
    const current = ok(await call(x.w.app, x.w.accountant, 'GET', '/api/opening-balances/current'));
    ok(await call(x.w.app, x.w.accountant, 'PUT', `/api/opening-balances/${id}/sections/${section}`, { rows, expectedRevision: current.opening.updatedAt }));
  };
  const owed = dues.reduce((s, d) => s + d.paise, 0);
  await put('cash_bank', [{ accountId: x.bank, debitPaise: owed + 10_000_000 }]);
  await put('party_dues', dues.map((d) => ({ partyId: d.partyId, creditPaise: d.paise, docNo: d.docNo, docDate: d.docDate, ref: { kind: 'bill' } })));
  await put('partners', [{ partyId: x.partner, creditPaise: 10_000_000, ref: { ledger: 'capital' } }]);
  ok(await chain(x, 'opening-balances', id, 'verify'));
  return id;
}

const approveOpening = (x: World, id: string) => call(x.w.app, x.w.owner, 'POST', `/api/opening-balances/${id}/approve`, {});

describe('a bill waiting in approval when the opening is approved (the re-review probe)', () => {
  let x: World;
  beforeAll(async () => {
    x = await world();
  }, 180_000);
  afterAll(async () => {
    await x?.w.ctx.close();
  });

  it("refuses the opening while Verma's OLD-30 waits in approval, naming the bill", async () => {
    // 1. OLD-30 of 20 Nov, posting on 1 Dec, submitted and verified.
    const bill = await supplierBill(x, 'OLD-30', '2026-11-20', '2026-12-01');
    ok(await chain(x, 'purchase-bills', bill, 'verify'));
    // A draft bill of the year before with a number the opening also lists is another bill.
    await supplierBill(x, 'OLD-31', '2026-03-10');
    // 2. The opening as on 1 Dec lists OLD-30 of 20 Nov, ₹40,000, and OLD-31 of 2 Nov.
    const opening = await verifiedOpening(x, [
      { partyId: x.verma, docNo: 'OLD-30', docDate: '2026-11-20', paise: 4_000_000 },
      { partyId: x.verma, docNo: 'OLD-31', docDate: '2026-11-02', paise: 1_000_000 },
    ]);
    const refused = await approveOpening(x, opening);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe('OPENING_BILLS_IN_APP');
    expect(refused.json().message).toContain('OLD-30 of Verma Traders (fictional)');
    expect(refused.json().message).not.toContain('OLD-31');

    // Sent back and discarded, the bill no longer stops the opening, and Verma owes OLD-30 once.
    ok(await call(x.w.app, x.w.owner, 'POST', `/api/purchase-bills/${bill}/reject`, { comment: 'It is in the opening balances' }));
    ok(await call(x.w.app, x.w.accountant, 'POST', `/api/purchase-bills/${bill}/discard`, {}));
    ok(await approveOpening(x, opening));
    const open = (await openBills(x.w.db)).filter((b) => b.partyId === x.verma);
    expect(open.filter((b) => b.docNo === 'OLD-30').map((b) => b.outstandingPaise)).toEqual([4_000_000]);
  });
});

describe('a bill already posted when the opening is approved', () => {
  let x: World;
  beforeAll(async () => {
    x = await world();
  }, 180_000);
  afterAll(async () => {
    await x?.w.ctx.close();
  });

  it('refuses the opening when a posted supplier bill and a posted RA bill are in its party dues', async () => {
    // The natural Pass 10 late bills: dated before the start day, posted on it.
    const bill = await supplierBill(x, 'OLD-40', '2026-11-20', '2026-12-01');
    ok(await chain(x, 'purchase-bills', bill));
    const ra = await raBill(x, 'RA-OLD-9');
    ok(await chain(x, 'ra-bills', ra));

    const opening = await verifiedOpening(x, [
      { partyId: x.verma, docNo: 'old 40', docDate: '2026-11-20', paise: 4_000_000 },
      { partyId: x.mistri, docNo: 'RA/OLD/9', docDate: '2026-11-20', paise: 1_200_000 },
    ]);
    const refused = await approveOpening(x, opening);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe('OPENING_BILLS_IN_APP');
    expect(refused.json().message).toContain('OLD-40 of Verma Traders (fictional)');
    expect(refused.json().message).toContain('RA-OLD-9 of Ramesh Mistri (fictional)');
    const posted = await x.w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries where source_type = 'opening_balance'`);
    expect(posted.rows[0]!.n).toBe(0);
  });
});

describe('a bill entered while the opening was being approved', () => {
  let x: World;
  beforeAll(async () => {
    x = await world();
  }, 180_000);
  afterAll(async () => {
    await x?.w.ctx.close();
  });

  it('is refused at its own approval: a supplier bill and an RA bill', async () => {
    const opening = await verifiedOpening(x, [
      { partyId: x.verma, docNo: 'OLD-50', docDate: '2026-11-20', paise: 4_000_000 },
      { partyId: x.mistri, docNo: 'RA-OLD-11', docDate: '2026-11-20', paise: 1_200_000 },
    ]);
    // Hold December's month lock, so the opening's approval stops after its own checks, before it posts.
    let entered!: () => void;
    let release!: () => void;
    let holder = 0;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const hold = new Promise<void>((resolve) => (release = resolve));
    const holding = x.w.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fiscal_periods'), 202612)`);
      holder = await backendPid(tx);
      entered();
      await hold;
    });
    await inside;
    const approving = approveOpening(x, opening);
    let bill: string;
    let ra: string;
    try {
      await waitForBlocked(x.w.db, { by: holder, what: "The opening's approval" });
      // Meanwhile the old bills are entered and checked: the opening is not posted yet.
      bill = await supplierBill(x, 'OLD-50', '2026-11-20', '2026-12-01');
      ok(await chain(x, 'purchase-bills', bill, 'verify'));
      ra = await raBill(x, 'RA-OLD-11');
      ok(await chain(x, 'ra-bills', ra, 'verify'));
    } finally {
      release();
      await holding;
    }
    ok(await approving);

    for (const [path, id] of [['purchase-bills', bill], ['ra-bills', ra]] as const) {
      const res = await call(x.w.app, x.w.owner, 'POST', `/api/${path}/${id}/approve`, {});
      expect(res.statusCode, `${path} ${res.body}`).toBe(409);
      expect(res.json().code).toBe('BILL_IN_OPENING');
    }
    const open = (await openBills(x.w.db)).filter((b) => b.partyId === x.verma);
    expect(open.filter((b) => b.docNo === 'OLD-50')).toHaveLength(1);
  });
});
