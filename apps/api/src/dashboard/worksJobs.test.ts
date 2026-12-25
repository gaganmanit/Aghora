import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WORKS_BOARD_TEXT, WORKS_NEXT_LABEL } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { userProjects } from '../db/schema/identity.js';
import { bookings, jobLines } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, billWorld, call, multipart, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
import { ok, PAINT_ONLY, postInvoice, verifiedSheet, wall, worksJob } from '../works/billFixture.js';
import { bookedTurnkey } from '../works/jobFixture.js';

// One figure can be made to fail for one project, to show that its cell reads Cannot check and its
// counter leaves that job out.
const failing = vi.hoisted(() => ({ projectId: null as string | null }));
vi.mock('../labour/wages.js', async (orig) => {
  const real = await orig<typeof import('../labour/wages.js')>();
  return {
    ...real,
    unpaidWageSheets: async (...args: Parameters<typeof real.unpaidWageSheets>) => {
      if (failing.projectId && args[1]?.projectId === failing.projectId) throw new Error('forced failure (test)');
      return real.unpaidWageSheets(...args);
    },
  };
});

/**
 * Pass 12, 4.9: design 12, "Works jobs" (docs/research/dashboards/pass-12.md), one test per check
 * before release in the research. Interior paint only, 1,000 sq ft at ₹12 (₹12,000 before GST at
 * 18%; two stages of ₹6,000). Fictional names and papers.
 */
let w: BillWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
type Cell = { state: 'ok' | 'not_yet' | 'cannot'; paise: number | null; text: string | null; pct?: number | null; note?: string | null };
type Job = {
  bookingId: string; bookingNo: string; clientName: string; status: string; trades: string[];
  quoted: Cell; measured: Cell; billed: Cell; received: Cell; toCollect: Cell; toBill: Cell; labourDue: Cell; cost: Cell;
  margin?: Cell & { kind: 'estimate' | 'actual' };
  next: { id: string; label: string; link: string };
  link: string;
};
type Counter = { paise: number; jobs: number; leftOut: number; leftOutText: string | null };
type Board = {
  view: 'office'; date: string; jobs: Job[]; waitingQuotations: number; waitingText: string | null; limits: string[];
  counters: { running: { count: number }; toBill: Counter; toCollect: Counter; toPayLabour: Counter };
  empty: { text: string; link: string | null } | null;
};
const board = async (user: Signed = w.owner, query = '') => ok(await go(user, 'GET', `/api/dashboard/works-jobs${query}`)) as Board;
const row = (b: Board, bookingId: string) => b.jobs.find((j) => j.bookingId === bookingId)!;

async function demandBoth(bookingId: string, post = true) {
  ok(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/billing-mode`, { mode: 'stages' }));
  const stages = ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`)).stages as Array<{ id: string }>;
  const ids: string[] = [];
  for (const s of stages) ids.push(ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${s.id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201).invoiceId);
  if (post) for (const id of ids) await postInvoice(w, id);
  return ids;
}

async function receipt(bookingId: string, amountPaise: number, post = true) {
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await attachReceipt(w, voucherId);
  if (!post) return voucherId as string;
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
  return voucherId as string;
}

async function signedChange(projectId: string) {
  const body = multipart({ meta: JSON.stringify({ title: 'Signed change (fictional)', category: 'project', projectId }) }, { filename: 'change.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
}, 180_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('design 12, Works jobs (4.9)', () => {
  it('no jobs: the empty state', async () => {
    const b = await board(w.owner);
    expect(b).toMatchObject({ view: 'office', date: today, jobs: [], empty: { text: WORKS_BOARD_TEXT.empty, link: '/quotations' }, waitingQuotations: 0, waitingText: null });
    expect(b.counters).toEqual({
      running: { count: 0 },
      toBill: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null },
      toCollect: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null },
      toPayLabour: { paise: 0, jobs: 0, leftOut: 0, leftOutText: null },
    });
    expect(b.limits).toEqual([...WORKS_BOARD_TEXT.limits]);
    const s = ok(await go(w.supervisor, 'GET', '/api/dashboard/works-jobs'));
    expect(s).toMatchObject({ view: 'supervisor', title: WORKS_BOARD_TEXT.myJobs, jobs: [], empty: { text: WORKS_BOARD_TEXT.empty, ask: WORKS_BOARD_TEXT.askOffice } });
  });

  it('a works job with no receipts', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await demandBoth(j.booking.id);
    const r = row(await board(), j.booking.id);
    expect(r.quoted).toMatchObject({ state: 'ok', paise: 1_200_000 });
    expect(r.measured).toMatchObject({ state: 'not_yet', paise: null, text: WORKS_BOARD_TEXT.notYet, pct: null });
    expect(r.billed).toMatchObject({ state: 'ok', paise: 1_200_000, pct: 100 });
    expect(r.received).toMatchObject({ state: 'ok', paise: 0 });
    expect(r.toCollect).toMatchObject({ state: 'ok', paise: 1_416_000 });
    expect(r.link).toBe(`/jobs/${j.booking.id}/money`);
  });

  it('a receipt voucher still in draft is not counted', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await demandBoth(j.booking.id);
    await receipt(j.booking.id, 500_000, false);
    const r = row(await board(), j.booking.id);
    expect(r.received.paise).toBe(0);
    expect(r.toCollect.paise).toBe(1_416_000);
  });

  it('a cancelled invoice is not counted', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const [first] = await demandBoth(j.booking.id);
    ok(await go(w.owner, 'POST', `/api/sales-invoices/${first}/cancel`, { comment: 'Raised on the wrong date (fictional)' }));
    const r = row(await board(), j.booking.id);
    expect(r.billed.paise).toBe(600_000);
    expect(r.toCollect.paise).toBe(708_000);
  });

  it('a demand net of a credit', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    // Credits come after the signed agreement.
    await w.db.update(bookings).set({ stage: 'booked', agreementDate: today }).where(eq(bookings.id, j.booking.id));
    const credit = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/credits`, { description: 'Store room left unpainted (fictional)', amountPaise: 100_000 }), 201);
    ok(await go(w.manager, 'POST', `/api/booking-credits/${credit.id}/agree`, { agreedDocumentId: await signedChange(j.booking.projectId) }));
    await demandBoth(j.booking.id);
    const r = row(await board(), j.booking.id);
    // ₹6,000 and ₹5,000 (the last stage less the credit): below the stages, before GST.
    expect(r.billed.paise).toBe(1_100_000);
    expect(r.toCollect.paise).toBe(1_298_000);
  });

  it('an advance larger than billed', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await receipt(j.booking.id, 500_000);
    const r = row(await board(), j.booking.id);
    expect(r.billed.paise).toBe(0);
    expect(r.received.paise).toBe(500_000);
    expect(r.toCollect).toMatchObject({ state: 'ok', paise: 0 });
  });

  it('a cancelled booking is not listed', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(bookings).set({ stage: 'cancelled', cancelledAt: new Date() }).where(eq(bookings.id, j.booking.id));
    expect((await board(w.owner, '?status=all')).jobs.map((x) => x.bookingId)).not.toContain(j.booking.id);
  });

  it('a turnkey villa is not listed', async () => {
    const villa = await bookedTurnkey(w, 'Mr C. Rao (fictional)', '9826088001');
    expect((await board(w.owner, '?status=all')).jobs.map((x) => x.bookingId)).not.toContain(villa.booking.id);
  });

  it('two jobs for one client are two rows', async () => {
    const a = await worksJob(w, PAINT_ONLY);
    const b = await worksJob(w, PAINT_ONLY);
    const jobs = (await board()).jobs;
    const one = row({ jobs } as Board, a.booking.id);
    const two = row({ jobs } as Board, b.booking.id);
    expect(one.clientName).toBe(two.clientName);
    expect(jobs.filter((x) => x.bookingId === a.booking.id)).toHaveLength(1);
    expect(jobs.filter((x) => x.bookingId === b.booking.id)).toHaveLength(1);
  });

  it('a line with no cost rate makes the margin Cannot check', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    expect(row(await board(), j.booking.id).margin).toMatchObject({ kind: 'estimate', state: 'cannot', paise: null, text: WORKS_BOARD_TEXT.noCostRate });
    await w.db.update(jobLines).set({ costRatePaise: 900 }).where(eq(jobLines.id, j.lines[0]!.id));
    // ₹12,000 quoted less 1,000 sq ft at our ₹9: ₹3,000, 25%.
    expect(row(await board(w.manager), j.booking.id).margin).toMatchObject({ kind: 'estimate', state: 'ok', paise: 300_000, pct: 25, text: WORKS_BOARD_TEXT.estimate });
  });

  it("cost with no trade is Not assigned, and the job's figures add up to the ledger", async () => {
    const j = await worksJob(w, PAINT_ONLY);
    // ₹750 of material booked to the site with no trade.
    const material = (await systemAccount(w.db, '5100')).id;
    await w.db.transaction((tx) => postEntry(tx, { date: today, prefix: 'JV', sourceType: 'works_board_fixture', sourceId: randomUUID(), narration: 'Sand for the site (fictional)', lines: [{ accountId: material, projectId: j.booking.projectId, debitPaise: 75_000 }, { accountId: w.A['1110']!, creditPaise: 75_000 }] }, w.owner));
    const money = ok(await go(w.owner, 'GET', `/api/bookings/${j.booking.id}/money`));
    const r = row(await board(), j.booking.id);
    expect(r.cost).toMatchObject({ state: 'ok', paise: 75_000 });
    expect(money).toMatchObject({ ledgerPaise: 75_000, notAssignedPaise: 75_000 });
    const traded = (money.trades as Array<{ costPaise: number }>).reduce((s, t) => s + t.costPaise, 0);
    expect(traded + money.notAssignedPaise).toBe(r.cost.paise);
  });

  it("each role's body", async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(jobLines).set({ costRatePaise: 900 }).where(eq(jobLines.id, j.lines[0]!.id));
    await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '20')]);
    const owner = row(await board(w.owner), j.booking.id);
    expect(owner.margin).toBeDefined();
    const accountant = await board(w.accountant);
    const a = row(accountant, j.booking.id);
    expect(a.margin).toBeUndefined();
    expect(a.cost.state).toBe('ok');
    expect(JSON.stringify(accountant)).not.toMatch(/costRate|margin|estimate/i);
    const raw = await go(w.supervisor, 'GET', '/api/dashboard/works-jobs');
    expect(raw.headers['cache-control']).toBe('no-store');
    const s = ok(raw);
    expect(s.view).toBe('supervisor');
    const mine = (s.jobs as Array<{ bookingId: string; lines: Array<{ text: string }>; buttons: Array<{ label: string; link: string }> }>).find((x) => x.bookingId === j.booking.id)!;
    expect(mine.lines.map((l) => l.text)).toEqual(['Interior paint 200 of 1,000 sq ft']);
    expect(mine.buttons.map((b) => b.label)).toEqual(['Measure', 'Attendance', 'Report']);
    expect(mine.buttons[0]!.link).toBe(`/jobs/${j.booking.id}/measure`);
    // No money anywhere in his body: the server leaves it out.
    const keys: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (keys.push(k), walk(x));
    };
    walk(s);
    expect(keys.filter((k) => /paise|rate|amount|cost|margin/i.test(k))).toEqual([]);
    expect(JSON.stringify(s)).not.toContain('₹');
    // Not his site: not on his list.
    await w.db.delete(userProjects).where(and(eq(userProjects.userId, w.supervisor.id), eq(userProjects.projectId, j.booking.projectId)));
    const after = ok(await go(w.supervisor, 'GET', '/api/dashboard/works-jobs'));
    expect((after.jobs as Array<{ bookingId: string }>).map((x) => x.bookingId)).not.toContain(j.booking.id);
  });

  it('Next follows the order', async () => {
    // No supervisor on the site.
    const lone = await worksJob(w, PAINT_ONLY);
    await w.db.delete(userProjects).where(eq(userProjects.projectId, lone.booking.projectId));
    expect(row(await board(), lone.booking.id).next).toMatchObject({ id: 'assign_supervisor', label: WORKS_NEXT_LABEL.assign_supervisor, link: '/users' });
    // Nothing measured yet.
    const fresh = await worksJob(w, PAINT_ONLY);
    expect(row(await board(), fresh.booking.id).next).toMatchObject({ id: 'measure', link: `/jobs/${fresh.booking.id}/measure` });
    // Measured and not billed.
    const measured = await worksJob(w, PAINT_ONLY);
    ok(await go(w.manager, 'PUT', `/api/bookings/${measured.booking.id}/billing-mode`, { mode: 'measurement' }));
    await verifiedSheet(w, measured.booking.id, [wall(measured.lines[0]!.id, '40')]);
    const m = row(await board(), measured.booking.id);
    expect(m.next).toMatchObject({ id: 'bill', label: 'Bill', link: `/bookings/${measured.booking.id}/running-bill` });
    expect(m.measured).toMatchObject({ state: 'ok', paise: 480_000, pct: 40 });
    expect(m.toBill).toMatchObject({ state: 'ok', paise: 480_000 });
    // Settled: signed, posted and paid.
    const done = await worksJob(w, PAINT_ONLY);
    await demandBoth(done.booking.id);
    await verifiedSheet(w, done.booking.id, [wall(done.lines[0]!.id, '100')]);
    const [paper] = await w.db.insert(dmsDocuments).values({ title: 'Final account signed (fictional)', category: 'project', projectId: done.booking.projectId, createdBy: w.manager.id }).returning({ id: dmsDocuments.id });
    ok(await go(w.manager, 'POST', `/api/bookings/${done.booking.id}/works-final-account/sign`, { signedDocumentId: paper!.id, signedOn: today }));
    await receipt(done.booking.id, 1_416_000);
    const d = row(await board(), done.booking.id);
    expect(d.status).toBe('settled');
    expect(d.next).toMatchObject({ id: 'close_project', label: WORKS_NEXT_LABEL.close_project });
    expect(d.margin).toMatchObject({ kind: 'actual' });
  });

  it('one figure forced to fail reads Cannot check and its counter leaves that job out', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    const before = await board();
    failing.projectId = j.booking.projectId;
    try {
      const b = await board();
      const r = row(b, j.booking.id);
      expect(r.labourDue).toMatchObject({ state: 'cannot', paise: null, text: WORKS_BOARD_TEXT.failed });
      // The rest of the job still reads.
      expect(r.quoted).toMatchObject({ state: 'ok', paise: 1_200_000 });
      expect(b.counters.toPayLabour).toMatchObject({ leftOut: 1, leftOutText: WORKS_BOARD_TEXT.leavesOut(1) });
      expect(b.counters.toCollect).toEqual(before.counters.toCollect);
    } finally {
      failing.projectId = null;
    }
  });

  it('accepted works quotations waiting to be booked are counted under the counters', async () => {
    const { addDays } = await import('../sales/common.js');
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr D. Khan (fictional)', phone: '9826088002', source: 'referral', location: 'Bhopal' }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), siteLocation: 'Bhopal', lines: PAINT_ONLY, stages: [{ name: 'On completion', bps: 10000 }] }), 201);
    for (const [u, step] of [[w.accountant, 'submit'], [w.owner, 'approve'], [w.accountant, 'send'], [w.accountant, 'accept']] as const) ok(await go(u, 'POST', `/api/quotations/${q.id}/${step}`, {}));
    const b = await board();
    expect(b.waitingQuotations).toBe(1);
    expect(b.waitingText).toBe(WORKS_BOARD_TEXT.waiting(1));
  });
});
