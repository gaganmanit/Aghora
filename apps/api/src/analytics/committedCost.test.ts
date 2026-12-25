import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { postEntry, type PostLine } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { rateCards, raBills, workOrders } from '../db/schema/contracts.js';
import { projects } from '../db/schema/masters.js';
import { items, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { bookings } from '../db/schema/sales.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { budgetVsActual } from './analytics.js';

let w: BillWorld;
let itemId: string;
let rateCardId: string;
let serial = 0;
const date = '2026-12-10';

beforeAll(async () => {
  w = await billWorld();
  [{ id: itemId }] = (await w.db.insert(items).values({ code: 'CEM-COMMIT', name: 'Fictional cement', category: 'material', uom: 'bag', gstBps: 2800 }).returning({ id: items.id })) as [{ id: string }];
  [{ id: rateCardId }] = (await w.db.insert(rateCards).values({ contractorId: w.contractorId, title: 'Fictional rates', validFrom: date, createdBy: w.owner.id }).returning({ id: rateCards.id })) as [{ id: string }];
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

async function project() {
  const [p] = await w.db.insert(projects).values({ code: `COM-${++serial}`, name: `Fictional committed site ${serial}`, type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' }).returning({ id: projects.id });
  return p!.id;
}
const row = async (projectId: string) => (await budgetVsActual(w.db, { projectId, to: '2026-12-31' }))[0]!;
const head = (r: Awaited<ReturnType<typeof row>>, name: string) => r.heads.find((h) => h.head === name)!;

async function journal(lines: PostLine[]) {
  return w.db.transaction((tx) => postEntry(tx, { date, narration: 'Fictional cost', sourceType: 'committed_fixture', sourceId: randomUUID(), prefix: 'JV', lines }, { id: w.owner.id, role: 'owner' }));
}
/** A posted PO for 100 bags at ₹380 with 40 received (GST left out of the commitment). */
async function cementOrder(projectId: string, over: Partial<typeof purchaseOrders.$inferInsert> = {}) {
  const [po] = await w.db.insert(purchaseOrders).values({
    docNo: `PO/TEST/${++serial}`, vendorId: w.vendorId, projectId, poDate: date, placeOfSupply: '23', interState: false,
    taxablePaise: 3_800_000, cgstPaise: 532_000, sgstPaise: 532_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 4_864_000,
    status: 'posted', receiptStatus: 'partial', createdBy: w.owner.id, ...over,
  }).returning({ id: purchaseOrders.id });
  await w.db.insert(purchaseOrderLines).values({
    poId: po!.id, lineNo: 1, itemId, description: 'Cement', unit: 'bag', qty: '100', ratePaise: 38_000, gstBps: 2800,
    taxablePaise: 3_800_000, cgstPaise: 532_000, sgstPaise: 532_000, igstPaise: 0, receivedQty: '40',
  });
  return po!.id;
}
/** An issued work order of 50 cum at ₹1,200 with one posted running bill of ₹24,000 gross. */
async function workOrder(projectId: string) {
  const [wo] = await w.db.insert(workOrders).values({
    docNo: `WO/TEST/${++serial}`, contractorId: w.contractorId, projectId, rateCardId, contractModel: 'labour_only', title: 'Fictional RCC labour',
    woDate: date, retentionBps: 0, valuePaise: 6_000_000, status: 'posted', createdBy: w.owner.id,
  }).returning({ id: workOrders.id });
  const entry = await journal([
    { accountId: (await systemAccount(w.db, '5300')).id, projectId, debitPaise: 2_400_000 },
    { accountId: w.A['2110']!, partyId: w.contractorId, creditPaise: 2_400_000 },
  ]);
  await w.db.insert(raBills).values({
    workOrderId: wo!.id, contractorId: w.contractorId, projectId, raSeq: 1, billDate: date, postingDate: date, fy: '2026-27', placeOfSupply: '23', interState: false, gstRegistered: true,
    retentionBps: 0, previousGrossPaise: 0, grossPaise: 2_400_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 2_400_000,
    retentionPaise: 0, tdsPaise: 0, advanceRecoveryPaise: 0, deductionsPaise: 0, netPayablePaise: 2_400_000,
    status: 'posted', docNo: `RA/TEST/${serial}`, journalEntryId: entry.entryId, createdBy: w.owner.id,
  });
  return wo!.id;
}

describe('Committed cost and expected margin', () => {
  let site: string;

  it('open PO balance is committed', async () => {
    site = await project();
    await cementOrder(site);
    const r = await row(site);
    expect(r.committedMaterialPaise).toBe(2_280_000);
    expect(head(r, 'material').committedPaise).toBe(2_280_000);
  });

  it('short-closed PO commits nothing', async () => {
    const other = await project();
    await cementOrder(other, { receiptStatus: 'short_closed', shortCloseReason: 'Fictional rest not needed' });
    await cementOrder(other, { status: 'cancelled', docNo: null });
    expect((await row(other)).committedMaterialPaise).toBe(0);
  });

  it('unbilled work order value is committed', async () => {
    await workOrder(site);
    const r = await row(site);
    expect(r.committedSubcontractPaise).toBe(3_600_000);
    expect(head(r, 'subcontract').committedPaise).toBe(3_600_000);
  });

  it('a closed work order commits nothing', async () => {
    const other = await project();
    const wo = await workOrder(other);
    await w.db.update(workOrders).set({ workStatus: 'closed', closeReason: 'Fictional finish', closedAt: new Date() }).where(eq(workOrders.id, wo));
    expect((await row(other)).committedSubcontractPaise).toBe(0);
  });

  it('expected margin from the booking', async () => {
    // ₹24,000 of the actual cost is the posted running bill; the rest is site expenses.
    await journal([
      { accountId: (await systemAccount(w.db, '5100')).id, projectId: site, debitPaise: 37_600_000 },
      { accountId: w.A['1110']!, creditPaise: 37_600_000 },
    ]);
    await w.db.insert(bookings).values({ bookingNo: 'BK/COM/1', kind: 'turnkey', projectId: site, clientPartyId: w.clientId, bookingDate: date, agreementValuePaise: 300_000_000, gstBps: 500, createdBy: w.owner.id });
    await w.db.insert(bookings).values({ bookingNo: 'BK/COM/2', kind: 'turnkey', projectId: site, clientPartyId: w.clientId, bookingDate: date, agreementValuePaise: 99_000_000, gstBps: 500, stage: 'cancelled', cancelledAt: new Date(), createdBy: w.owner.id });
    const r = await row(site);
    expect(r.actualPaise).toBe(40_000_000);
    expect(r.contractValuePaise).toBe(300_000_000);
    expect(r.projectedCostPaise).toBe(45_880_000);
    expect(r.expectedMarginPaise).toBe(254_120_000);
  });

  it('no booking means no margin', async () => {
    const other = await project();
    const r = await row(other);
    expect(r.contractValuePaise).toBeNull();
    expect(r.expectedMarginPaise).toBeNull();
    expect(r.projectedCostPaise).toBe(0);
  });

  it('the budgets screen gets the new figures', async () => {
    const res = await call(w.app, w.accountant, 'GET', '/api/analytics/budgets');
    expect(res.statusCode).toBe(200);
    expect(res.json().find((p: { projectId: string }) => p.projectId === site)).toMatchObject({ committedMaterialPaise: 2_280_000, expectedMarginPaise: 254_120_000 });
  });
});
