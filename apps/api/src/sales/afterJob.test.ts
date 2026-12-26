import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { escalationTickets, notifications } from '../db/schema/alerts.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties } from '../db/schema/masters.js';
import { handovers } from '../db/schema/quality.js';
import { afterJobAsks, bookings } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, PAINT_ONLY, postInvoice, verifiedSheet, wall, worksJob } from '../test/worksBills.js';
import { bookedTurnkey } from '../test/worksJobs.js';
import { addDays } from './common.js';

/**
 * Pass 13, 2.6 (research B4): a week after a job, thank the client and ask for a referral. Interior
 * paint, 1,000 sq ft at ₹12 (₹12,000 before GST at 18%). Fictional names, papers and links.
 */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const at = (date: string) => new Date(`${date}T05:00:00Z`);

async function paper(projectId: string) {
  const [doc] = await w.db.insert(dmsDocuments).values({ title: 'Final account signed by both sides (fictional)', category: 'project', projectId, createdBy: w.manager.id }).returning({ id: dmsDocuments.id });
  return doc!.id;
}

/** A works job billed by stages, measured, signed and paid in full: Settled. */
async function settledJob() {
  const j = await worksJob(w, PAINT_ONLY);
  ok(await go(w.manager, 'PUT', `/api/bookings/${j.booking.id}/billing-mode`, { mode: 'stages' }));
  const stages = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ id: string }>;
  for (const s of stages) ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/stages/${s.id}/demand`, { invoiceDate: today, earlyReason: 'Client asked for the bill now (fictional)' }), 201);
  const demanded = ok(await go(w.accountant, 'GET', `/api/bookings/${j.booking.id}`)).stages as Array<{ invoiceId: string }>;
  for (const s of demanded) await postInvoice(w, s.invoiceId);
  await verifiedSheet(w, j.booking.id, [wall(j.lines[0]!.id, '100')]);
  ok(await go(w.manager, 'POST', `/api/bookings/${j.booking.id}/works-final-account/sign`, { signedDocumentId: await paper(j.booking.projectId), signedOn: today }));
  const { voucherId } = ok(await go(w.accountant, 'POST', `/api/bookings/${j.booking.id}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise: 1_416_000 }), 201);
  await attachReceipt(w, voucherId);
  ok(await go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
  return j;
}
const askOf = async (bookingId: string) => (await w.db.select().from(afterJobAsks).where(eq(afterJobAsks.bookingId, bookingId)))[0];
const tickets = (bookingId: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'after_job_follow_up'), eq(escalationTickets.entityId, bookingId)));

let first: Awaited<ReturnType<typeof settledJob>>;
beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  await w.db.update(parties).set({ phone: '9826012345' }).where(eq(parties.id, w.clientId));
  first = await settledJob();
}, 240_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('a follow-up after the job (Pass 13, 2.6)', () => {
  it('settling a job makes one ask due 7 days later', async () => {
    await evaluateEscalations(w.db);
    const ask = await askOf(first.booking.id);
    expect(ask).toMatchObject({ partyId: w.clientId, dueOn: addDays(today, 7), doneAt: null, skippedReason: null });
    // Not before its day; on its day the manager is told.
    await evaluateEscalations(w.db, at(addDays(today, 6)));
    expect(await tickets(first.booking.id)).toEqual([]);
    await evaluateEscalations(w.db, at(addDays(today, 7)));
    const [t] = await tickets(first.booking.id);
    expect(t).toMatchObject({ status: 'open', link: `/bookings/${first.booking.id}` });
    const told = await w.db.select().from(notifications).where(eq(notifications.entityId, t!.id));
    expect(told.map((n) => n.userId)).toContain(w.manager.id);
    expect(told.map((n) => n.userId)).not.toContain(w.supervisor.id);
    // Evaluating again makes no second ask.
    await evaluateEscalations(w.db);
    expect((await w.db.select().from(afterJobAsks).where(eq(afterJobAsks.bookingId, first.booking.id))).length).toBe(1);
  });

  it('the WhatsApp text thanks, asks for a referral and adds the review link when set, in Hindi too', async () => {
    let s = ok(await go(w.manager, 'GET', `/api/bookings/${first.booking.id}/after-job`));
    expect(s.phone).toBe('9826012345');
    expect(s.text).toContain('thank you for choosing Aghora Buildcon for your painting work');
    expect(s.text).toContain('please share our number');
    expect(s.text).not.toContain('review');
    await setSetting(w.db, 'company.google_review_url', 'https://g.page/r/fictional-aghora/review');
    s = ok(await go(w.manager, 'GET', `/api/bookings/${first.booking.id}/after-job`));
    expect(s.text).toContain('A short Google review would help us too: https://g.page/r/fictional-aghora/review');
    const hi = ok(await go(w.manager, 'GET', `/api/bookings/${first.booking.id}/after-job?lang=hi`));
    expect(hi.lang).toBe('hi');
    expect(hi.text).toContain('धन्यवाद');
    expect(hi.text).toContain('https://g.page/r/fictional-aghora/review');
    expect(hi.text.toLowerCase()).not.toContain('theka');
  });

  it('a second job within 6 months makes none', async () => {
    const second = await settledJob();
    await evaluateEscalations(w.db);
    const ask = await askOf(second.booking.id);
    expect(ask!.skippedReason).toContain('Asked within 6 months');
    await evaluateEscalations(w.db, at(addDays(today, 8)));
    expect(await tickets(second.booking.id)).toEqual([]);
    expect(ok(await go(w.manager, 'GET', `/api/bookings/${second.booking.id}/after-job`)).ask.skippedReason).toContain('Asked within 6 months');
  });

  it('Done resolves it', async () => {
    refusedSupervisor(await go(w.supervisor, 'POST', `/api/bookings/${first.booking.id}/after-job/done`, {}));
    ok(await go(w.manager, 'POST', `/api/bookings/${first.booking.id}/after-job/done`, {}));
    ok(await go(w.manager, 'POST', `/api/bookings/${first.booking.id}/after-job/done`, {}));
    await evaluateEscalations(w.db, at(addDays(today, 8)));
    const after = await tickets(first.booking.id);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((t) => t.status === 'open')).toEqual([]);
    expect((await askOf(first.booking.id))!.doneBy).toBe(w.manager.id);
  });

  it('a turnkey house handed over makes an ask 7 days after the handover', async () => {
    const villa = await bookedTurnkey(w, 'Mr C. Rao (fictional)', '9826077001');
    // Another client, so the 6 months do not hold it back.
    const [client] = await w.db.insert(parties).values({ type: 'client', name: 'Mr C. Rao (fictional)', phone: '9826077001', stateCode: '23' }).returning({ id: parties.id });
    await w.db.update(bookings).set({ clientPartyId: client!.id }).where(eq(bookings.id, villa.booking.id));
    await w.db.insert(handovers).values({
      docNo: `HO/FIX/${randomUUID().slice(0, 6)}`, projectId: villa.booking.projectId, unit: 'House', unitKey: 'house', handoverDate: '2026-12-20', receivedBy: 'Mr C. Rao (fictional)',
      dlpMonths: 12, dlpEndsOn: '2027-12-20', checklist: [], status: 'posted', createdBy: w.manager.id, bookingId: villa.booking.id,
    });
    await evaluateEscalations(w.db);
    expect(await askOf(villa.booking.id)).toMatchObject({ dueOn: '2026-12-27', skippedReason: null });
    const s = ok(await go(w.accountant, 'GET', `/api/bookings/${villa.booking.id}/after-job`));
    expect(s.text).toContain('for your house');
  });
});

function refusedSupervisor(res: { statusCode: number }) {
  expect(res.statusCode).toBe(403);
}
