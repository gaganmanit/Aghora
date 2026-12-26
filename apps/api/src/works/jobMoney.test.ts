import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_MONEY_TEXT } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { bookings, jobLines } from '../db/schema/sales.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';
import { bookedWorks, onSite, photo } from '../test/worksJobs.js';

/**
 * Pass 12, 4.7 (research AN1): one job's money, by line and trade. Every cost is from posted journal
 * lines on 5100 to 5699 for the job's project, so the trades and Not assigned add up to the books.
 * Fictional names and rates.
 */
let w: BillWorld;
let phone = 9826055000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** Interior paint 1,000 sq ft (our cost ₹12), floor tiles 600 sq ft (₹30), skirting 100 rft (no cost). */
const LINES = [
  { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 2_800 },
  { trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600', ratePaise: 4_500 },
  { trade: 'flooring_tiling', description: 'Tile skirting', unit: 'rft', qty: '100', ratePaise: 6_000 },
];

let painter: string;
let card: { id: string; items: Array<{ id: string; description: string }> };
let putty: string, adhesive: string;
let n = 0;

async function job() {
  ++phone;
  const { booking } = await bookedWorks(w, `Mrs B. Verma ${phone} (fictional)`, String(phone), LINES);
  await onSite(w, w.supervisor.id, booking.projectId);
  const lines = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`)) as Array<{ id: string; lineNo: number }>;
  await w.db.update(jobLines).set({ costRatePaise: 1_200 }).where(eq(jobLines.id, lines[0]!.id));
  await w.db.update(jobLines).set({ costRatePaise: 3_000 }).where(eq(jobLines.id, lines[1]!.id));
  return { booking, lines, projectId: booking.projectId as string };
}

async function labourer(rate: number) {
  const [p] = await w.db.insert(parties).values({ type: 'labour', name: `Ramesh ${++n} (fictional)`, dailyRatePaise: rate }).returning({ id: parties.id });
  return p!.id;
}

/** One day of wages on each of two trades (₹800 painting, ₹600 tiling), posted. */
async function wages(projectId: string, post = true) {
  const tasks = ok(await go(w.supervisor, 'GET', `/api/projects/${projectId}/tasks`)) as Array<{ id: string; trade: string }>;
  const paint = tasks.find((t) => t.trade === 'painting')!.id;
  const tile = tasks.find((t) => t.trade === 'flooring_tiling')!.id;
  const [a, b] = [await labourer(80_000), await labourer(60_000)];
  ok(await go(w.manager, 'PUT', `/api/projects/${projectId}/attendance/2026-12-01`, { entries: [{ partyId: a, status: 'P', otHours: '0', taskId: paint }, { partyId: b, status: 'P', otHours: '0', taskId: tile }] }));
  const sheet = ok(await go(w.accountant, 'POST', '/api/wage-sheets', { projectId, from: '2026-12-01', to: '2026-12-01' }), 201);
  if (!post) return sheet;
  ok(await go(w.accountant, 'POST', `/api/wage-sheets/${sheet.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/wage-sheets/${sheet.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/wage-sheets/${sheet.id}/approve`, {}));
}

/** His order for 100 sq ft of painting on line 1, measured and billed (₹1,000). */
async function contractorBill(j: Awaited<ReturnType<typeof job>>, post = true) {
  const wo = ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/work-order`, {
    contractorId: painter, contractModel: 'labour_only', title: 'Paint (fictional)', woDate: today, retentionBps: 500,
    lines: [{ jobLineId: j.lines[0]!.id, rateItemId: card.items[0]!.id, qty: '1000' }],
  }), 201);
  ok(await go(w.manager, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  const issued = ok(await go(w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  const mb = ok(await go(w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: today, lines: [{ woItemId: issued.items[0].id, location: 'Hall', description: 'Two coats', nos: '1', length: '10', breadth: '10' }] }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await go(w.supervisor, 'POST', `/api/measurements/${mb.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/measurements/${mb.id}/approve`, {}));
  const ra = ok(await go(w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: today, deductions: [] }), 201);
  if (!post) return ra;
  ok(await go(w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
  return ok(await go(w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
}

const issue = (projectId: string, itemId: string, qty: string, trade: string | null) =>
  go(w.manager, 'POST', '/api/stock/issues', { projectId, itemId, date: today, qty, trade, requestId: randomUUID(), expectedOperatorId: w.manager.id });

async function cashSpend(projectId: string, approve = true) {
  const s = ok(await go(w.supervisor, 'POST', '/api/site-cash', { projectId, date: today, kind: 'spend', accountId: w.A['5100'], amountPaise: 85_000, note: 'Putty from the hardware shop', itemId: putty, itemQty: '20', trade: 'painting' }), 201);
  if (!approve) return s;
  await photo(w, w.supervisor, 'site_cash', s.id);
  ok(await go(w.supervisor, 'POST', `/api/site-cash/${s.id}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/site-cash/${s.id}/verify`, {}));
  return ok(await go(w.accountant, 'POST', `/api/site-cash/${s.id}/approve`, {}));
}

/** The project's cost in the books: 5100 to 5699, debit less credit. */
async function booksCost(projectId: string) {
  const [r] = await w.db
    .select({ paise: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.projectId, projectId), sql`${accounts.code} between '5100' and '5699'`));
  return r!.paise;
}

const money = (u: Signed, bookingId: string) => go(u, 'GET', `/api/bookings/${bookingId}/money`);
type Trade = { trade: string; labourPaise: number | null; contractorPaise: number | null; materialPaise: number | null; costPaise: number | null; costNote: string | null; lines: Array<Record<string, unknown>> };

beforeAll(async () => {
  w = await billWorld();
  w.A['5100'] = (await systemAccount(w.db, '5100')).id;
  painter = await contractor(w, 'Sunil Painting Labour (fictional)', 'AAAPS6666S');
  card = ok(await go(w.accountant, 'POST', '/api/rate-cards', {
    contractorId: painter, title: 'Painting rates (fictional)', validFrom: '2026-11-01',
    items: [{ description: 'Emulsion two coats', uom: 'sqft', measureType: 'area', ratePaise: 1_000, gstBps: 0, trade: 'painting' }],
  }), 201);
  const [p] = await w.db.insert(items).values({ code: 'PUTTY-JM', name: 'Wall putty (fictional)', category: 'material', uom: 'kg', gstBps: 1800 }).returning({ id: items.id });
  const [a] = await w.db.insert(items).values({ code: 'ADH-JM', name: 'Tile adhesive (fictional)', category: 'material', uom: 'bag', gstBps: 1800 }).returning({ id: items.id });
  putty = p!.id;
  adhesive = a!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe("one job's money (4.7)", () => {
  let full: Awaited<ReturnType<typeof job>>;

  it("trade costs plus Not assigned equal the ledger's project cost", async () => {
    full = await job();
    const p = full.projectId;
    await wages(p);
    await contractorBill(full);
    await w.db.insert(stockMovements).values({ projectId: p, itemId: adhesive, date: '2026-11-30', type: 'GRN_IN', qty: '20', unitCostPaise: 40_000, valuePaise: 800_000, sourceType: 'test', createdBy: w.owner.id });
    ok(await issue(p, adhesive, '5', 'flooring_tiling'), 201);
    ok(await issue(p, adhesive, '2', null), 201);
    const imprest = (await systemAccount(w.db, '1160')).id;
    await w.db.transaction((tx) => postEntry(tx, { date: '2026-11-30', prefix: 'CV', sourceType: 'imprest_fixture', sourceId: randomUUID(), narration: 'Imprest to site', lines: [{ accountId: imprest, projectId: p, debitPaise: 500_000 }, { accountId: w.A['1110']!, creditPaise: 500_000 }] }, w.owner));
    await cashSpend(p);

    const m = ok(await money(w.owner, full.booking.id));
    const t = Object.fromEntries((m.trades as Trade[]).map((x) => [x.trade, x]));
    expect(t.painting).toMatchObject({ labourPaise: 80_000, contractorPaise: 100_000, materialPaise: 85_000, costPaise: 265_000, costNote: null });
    expect(t.flooring_tiling).toMatchObject({ labourPaise: 60_000, contractorPaise: 0, materialPaise: 200_000, costPaise: 260_000 });
    expect(m.notAssignedPaise).toBe(80_000);
    const ledger = await booksCost(p);
    expect(m.ledgerPaise).toBe(ledger);
    expect(265_000 + 260_000 + 80_000).toBe(ledger);
    expect(m.booksText).toBe(`${JOB_MONEY_TEXT.matchesBooks} ₹6,050.00`);
    // Lines sit under their trade, with what was quoted and our estimated margin.
    expect(t.painting!.lines[0]).toMatchObject({ lineNo: 1, agreedQty: '1000.000', quotedPaise: 2_800_000, costRatePaise: 1_200, marginPaise: 1_600_000 });
    expect(m.soFar).toBe(true);
  });

  it('a line with no cost rate reads Cannot check for its margin', async () => {
    const m = ok(await money(w.manager, full.booking.id));
    const skirting = (m.trades as Trade[]).find((x) => x.trade === 'flooring_tiling')!.lines.find((l) => l.lineNo === 3)!;
    expect(skirting).toMatchObject({ costRatePaise: null, marginPaise: null, marginNote: JOB_MONEY_TEXT.cannotCheck });
  });

  it("the accountant's body has no cost rate and no estimated margin", async () => {
    const m = ok(await money(w.accountant, full.booking.id));
    const body = JSON.stringify(m);
    expect(body).not.toContain('costRatePaise');
    expect(body).not.toContain('marginPaise');
    expect(body).not.toContain('marginNote');
    // Cost by trade and what the books say are his to see.
    expect(m.ledgerPaise).toBe(await booksCost(full.projectId));
    expect((m.trades as Trade[]).find((x) => x.trade === 'painting')!.costPaise).toBe(265_000);
  });

  it('a supervisor gets 403', async () => {
    expect((await money(w.supervisor, full.booking.id)).statusCode).toBe(403);
  });

  it('draft documents are not counted', async () => {
    const j = await job();
    await wages(j.projectId, false);
    await contractorBill(j, false);
    await cashSpend(j.projectId, false);
    const m = ok(await money(w.owner, j.booking.id));
    expect(m.ledgerPaise).toBe(0);
    for (const t of m.trades as Trade[]) expect(t.costPaise).toBe(0);
    expect(m.notAssignedPaise).toBe(0);
  });

  it('review M-5: site cash is never spent on wages, so a cash spend never counts as labour or material wrongly', async () => {
    const j = await job();
    const wages5200 = (await systemAccount(w.db, '5200')).id;
    const res = await go(w.supervisor, 'POST', '/api/site-cash', { projectId: j.projectId, date: today, kind: 'spend', accountId: wages5200, amountPaise: 50_000, note: 'Casual helper for the day (fictional)', trade: 'painting' });
    expect(res.statusCode, res.body).toBe(422);
    expect(JSON.parse(res.body).code).toBe('SITE_CASH_HEAD');
  });

  it('two live bookings on one project read Shared, not split', async () => {
    const j = await job();
    await wages(j.projectId);
    const [b] = await w.db.select().from(bookings).where(eq(bookings.id, j.booking.id));
    await w.db.insert(bookings).values({ ...b!, id: randomUUID(), bookingNo: `BK/SH/${randomUUID().slice(0, 8)}`, createdAt: new Date(), updatedAt: new Date() });
    const m = ok(await money(w.owner, j.booking.id));
    expect(m.shared).toBe(true);
    for (const t of m.trades as Trade[]) expect(t).toMatchObject({ labourPaise: null, contractorPaise: null, materialPaise: null, costPaise: null, costNote: JOB_MONEY_TEXT.shared });
    expect(m.ledgerPaise).toBe(await booksCost(j.projectId));
  });
});
