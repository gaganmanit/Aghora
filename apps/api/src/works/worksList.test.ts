import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_STATUS_LABEL } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { attended, daysAgo, ok, PAINT_ONLY, postInvoice, verifiedSheet, wall, worksJob } from '../test/worksBills.js';
import { bookedTurnkey } from '../test/worksJobs.js';

/**
 * Pass 12, 4.8 (research AN3, U11): the list of trade works jobs, by a status read from records.
 * Interior paint only, 1,000 sq ft at ₹12 (₹12,000 before GST at 18%). Fictional names and papers.
 */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
type Row = { bookingId: string; bookingNo: string; status: string; statusLabel: string; trades: string[]; daysRunning: number | null; quotedPaise: number; measuredPaise: number; billedPaise: number; receivedPaise: number; toCollectPaise: number; supervisors: Array<{ id: string; name: string }> };
const list = async (query = '', user: Signed = w.accountant) => ok(await go(user, 'GET', `/api/works-jobs${query}`)) as Row[];
const ids = (rows: Row[]) => rows.map((r) => r.bookingId);

async function paper(projectId: string) {
  const [doc] = await w.db.insert(dmsDocuments).values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w.manager.id }).returning({ id: dmsDocuments.id });
  return doc!.id;
}
const sign = async (bookingId: string, projectId: string) => ok(await go(w.manager, 'POST', `/api/bookings/${bookingId}/works-final-account/sign`, { signedDocumentId: await paper(projectId), signedOn: today }));

/** Both stages (₹6,000 each) demanded and posted, and `sqft` measured and verified. */
async function stageBilled(sqft: number) {
  const j = await worksJob(w, PAINT_ONLY);
  ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
  const stages = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ id: string }>;
  for (const s of stages) ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${s.id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
  const demanded = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ invoiceId: string }>;
  for (const s of demanded) await postInvoice(w, s.invoiceId);
  await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, String(sqft / 10))]);
  return j;
}

async function receive(bookingId: string, amountPaise: number) {
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise }), 201);
  await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
}

let running: Awaited<ReturnType<typeof worksJob>>;
let finished: Awaited<ReturnType<typeof stageBilled>>;
let villa: { booking: { id: string } };

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  running = await worksJob(w, PAINT_ONLY);
  await attended(w, running.booking.projectId, daysAgo(4));
  finished = await stageBilled(1000);
  villa = await bookedTurnkey(w, 'Mr C. Rao (fictional)', '9826077001');
}, 180_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the list of trade works jobs (4.8)', () => {
  it('Trade works, running shows only those', async () => {
    const rows = await list('?status=running');
    expect(ids(rows)).toContain(running.booking.id);
    expect(ids(rows)).not.toContain(finished.booking.id);
    const r = rows.find((x) => x.bookingId === running.booking.id)!;
    expect(r).toMatchObject({ status: 'running', statusLabel: JOB_STATUS_LABEL.running, trades: ['painting'], daysRunning: 5, quotedPaise: 1_200_000, measuredPaise: 0, billedPaise: 0, receivedPaise: 0, toCollectPaise: 0 });
    expect(r.supervisors.map((s) => s.id)).toEqual([w.supervisor.id]);
    expect(ids(await list(`?status=running&trade=flooring_tiling`))).not.toContain(running.booking.id);
    expect(ids(await list(`?q=${encodeURIComponent(running.booking.bookingNo as string)}`))).toEqual([running.booking.id]);
    expect(ids(await list(`?supervisorId=${w.manager.id}`))).toEqual([]);
    expect((await go(w.supervisor, 'GET', '/api/works-jobs')).statusCode).toBe(403);
  });

  it('all measured and no final account is Finished, not billed', async () => {
    const r = (await list()).find((x) => x.bookingId === finished.booking.id)!;
    expect(r).toMatchObject({ status: 'finished_not_billed', statusLabel: 'Finished, not billed', measuredPaise: 1_200_000, billedPaise: 1_416_000, receivedPaise: 0, toCollectPaise: 1_416_000 });
  });

  it('signed with a balance is Awaiting payment', async () => {
    const j = await stageBilled(1000);
    await sign(j.booking.id, j.booking.projectId);
    expect((await list('?status=awaiting_payment')).map((r) => r.bookingId)).toContain(j.booking.id);
  });

  it('signed, posted and paid is Settled', async () => {
    const j = await stageBilled(1000);
    await sign(j.booking.id, j.booking.projectId);
    await receive(j.booking.id, 1_416_000);
    const r = (await list('?status=settled')).find((x) => x.bookingId === j.booking.id);
    expect(r).toMatchObject({ status: 'settled', statusLabel: 'Settled', toCollectPaise: 0 });
  });

  it('a closed job appears only when asked', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(projects).set({ status: 'closed' }).where(eq(projects.id, j.booking.projectId));
    expect(ids(await list())).not.toContain(j.booking.id);
    expect((await list('?status=closed')).find((r) => r.bookingId === j.booking.id)).toMatchObject({ status: 'closed', statusLabel: 'Closed' });
    expect(ids(await list('?status=all'))).toContain(j.booking.id);
  });

  it('a turnkey villa is not listed', async () => {
    expect(ids(await list('?status=all'))).not.toContain(villa.booking.id);
  });

  it('a cancelled booking is not listed', async () => {
    const j = await worksJob(w, PAINT_ONLY);
    await w.db.update(bookings).set({ stage: 'cancelled', cancelledAt: new Date() }).where(eq(bookings.id, j.booking.id));
    expect(ids(await list('?status=all'))).not.toContain(j.booking.id);
  });
});
