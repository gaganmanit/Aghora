import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { ticketVisibility } from '../alerts/visibility.js';
import { todayIst } from '../approvals/workflow.js';
import { escalationRules, escalationTickets, notifications } from '../db/schema/alerts.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { ok, PAINT_ONLY, postInvoice, verifiedSheet, wall, worksJob } from '../test/worksBills.js';

/** Pass 12, 2.5 (research D2): measured and not billed, and all measured with no final account. Fictional names. */
let w: VoucherWorld;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
/** `days` after the start of today (IST), at 11:00. */
const after = (days: number) => new Date(Date.parse(`${today}T11:00:00+05:30`) + days * 86_400_000);
const tickets = (source: string, bookingId: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.entityId, bookingId)));
const bill = (bookingId: string) => go(w.accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('the two billing reminders (2.5)', () => {
  let measured: Awaited<ReturnType<typeof worksJob>>;
  let complete: Awaited<ReturnType<typeof worksJob>>;

  it('ships two rules: a week to the manager, then the owner', async () => {
    const rules = await w.db.select().from(escalationRules);
    expect(rules.find((r) => r.source === 'works_measured_not_billed')).toMatchObject({ name: 'Measured, not billed', level1Hours: 168, level2Hours: 240, level3Hours: 336, level1Role: 'manager', level2Role: 'owner', level3Role: 'owner' });
    expect(rules.find((r) => r.source === 'works_final_account_due')).toMatchObject({ name: 'All measured, no final account', level1Hours: 336, level2Hours: 408, level3Hours: 504, level1Role: 'manager' });
  });

  it('a sheet verified 8 days ago and not billed raises one ticket to the manager', async () => {
    measured = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, measured.booking.id, [wall(measured.lines[0]!.id, '40')]);
    await evaluateEscalations(w.db, after(6));
    expect(await tickets('works_measured_not_billed', measured.booking.id)).toHaveLength(0);
    await evaluateEscalations(w.db, after(8));
    await evaluateEscalations(w.db, after(8.1));
    const open = await tickets('works_measured_not_billed', measured.booking.id);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ status: 'open', level: 1, projectId: null, link: `/bookings/${measured.booking.id}/running-bill` });
    const client = ok(await go(w.accountant, 'GET', `/api/bookings/${measured.booking.id}`)).client.name as string;
    expect(open[0]!.title.startsWith(`Measured, not billed: ${client}, ${measured.booking.bookingNo}, measured on `)).toBe(true);
    expect(open[0]!.title).toMatch(/, measured on \d{1,2} [A-Z][a-z]{2} \d{4}$/);
    const told = await w.db.select().from(notifications).where(and(eq(notifications.kind, 'escalation'), eq(notifications.link, `/bookings/${measured.booking.id}/running-bill`)));
    expect(told.map((n) => n.userId).sort()).toEqual([w.manager.id, w.manager2.id].sort());
  });

  it('a draft bill does not clear it; posting the bill does', async () => {
    const b = ok(await bill(measured.booking.id), 201);
    await evaluateEscalations(w.db, after(8.2));
    expect((await tickets('works_measured_not_billed', measured.booking.id))[0]!.status).toBe('open');
    await postInvoice(w, b.salesInvoiceId);
    await evaluateEscalations(w.db, after(8.3));
    expect((await tickets('works_measured_not_billed', measured.booking.id))[0]!.status).toBe('resolved');
  });

  it('all lines measured and no final account raises one ticket after 14 days, and signing clears it', async () => {
    complete = await worksJob(w, PAINT_ONLY);
    await verifiedSheet(w, complete.booking.id, [wall(complete.lines[0]!.id, '100')]);
    await evaluateEscalations(w.db, after(13));
    expect(await tickets('works_final_account_due', complete.booking.id)).toHaveLength(0);
    await evaluateEscalations(w.db, after(15));
    const open = await tickets('works_final_account_due', complete.booking.id);
    expect(open).toHaveLength(1);
    const client = ok(await go(w.accountant, 'GET', `/api/bookings/${complete.booking.id}`)).client.name as string;
    expect(open[0]).toMatchObject({ status: 'open', projectId: null, link: `/bookings/${complete.booking.id}`, title: `All measured, no final account: ${client}, ${complete.booking.bookingNo}` });
    const [doc] = await w.db.insert(dmsDocuments).values({ title: 'Final account signed (fictional)', category: 'project', projectId: complete.booking.projectId, createdBy: w.manager.id }).returning({ id: dmsDocuments.id });
    ok(await go(w.manager, 'POST', `/api/bookings/${complete.booking.id}/works-final-account/sign`, { signedDocumentId: doc!.id, signedOn: today }));
    await evaluateEscalations(w.db, after(15.1));
    expect((await tickets('works_final_account_due', complete.booking.id))[0]!.status).toBe('resolved');
  });

  it('the titles carry no ₹ and no project', async () => {
    const all = [...(await w.db.select().from(escalationTickets).where(eq(escalationTickets.source, 'works_measured_not_billed'))), ...(await w.db.select().from(escalationTickets).where(eq(escalationTickets.source, 'works_final_account_due')))];
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const t of all) {
      expect(t.title).not.toContain('₹');
      expect(t.projectId).toBeNull();
    }
  });

  it('a supervisor never sees them', async () => {
    for (const source of ['works_measured_not_billed', 'works_final_account_due']) {
      expect(await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), ticketVisibility(w.supervisor.id)))).toHaveLength(0);
      expect((await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), ticketVisibility(w.manager.id)))).length).toBeGreaterThan(0);
    }
    const sup = await w.db.select().from(notifications).where(and(eq(notifications.kind, 'escalation'), eq(notifications.userId, w.supervisor.id)));
    expect(sup.filter((n) => n.title.startsWith('Measured, not billed') || n.title.startsWith('All measured'))).toEqual([]);
  });
});
