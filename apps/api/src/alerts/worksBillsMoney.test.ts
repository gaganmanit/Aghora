import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { collections } from '../dashboard/collections.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { setSetting } from '../masters/settings.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { ok, PAINT_ONLY, postInvoice, verifiedSheet, wall, worksJob } from '../works/billFixture.js';
import { evaluateEscalations } from './escalations.js';
import { summaryText } from './text.js';

/**
 * Pass 12, 4.10: Group 2's works bills and reminders reach the cross-cutting reads. The WhatsApp
 * summary names the two works reminders (office only: they never reach a supervisor, 2.5); an unpaid
 * posted running bill is a client demand past due and an overdue line on design 9. Fictional names.
 */
let w: BillWorld;
const today = todayIst();
const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const summary = async (user: Signed) => ok(await go(user, 'GET', '/api/alerts/summary-text')).text as string;

let bookingId: string;
let invoiceId: string;

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'cash.receipt_limit_paise', 100_000_000_000);
  // Interior paint 1,000 sq ft at ₹12; 400 sq ft measured and billed (₹4,800 + 18% GST = ₹5,664).
  const j = await worksJob(w, PAINT_ONLY);
  bookingId = j.booking.id;
  ok(await go(w.manager, 'PUT', `/api/bookings/${bookingId}/billing-mode`, { mode: 'measurement' }));
  await verifiedSheet(w, bookingId, [wall(j.lines[0]!.id, '40')]);
  const bill = ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/running-bills`, { billDate: today, requestId: randomUUID(), unsignedReason: 'Client away, signs next visit' }), 201);
  invoiceId = bill.salesInvoiceId;
  await postInvoice(w, invoiceId);
  const since = new Date(`${today}T00:00:00+05:30`);
  // Tagged with the supervisor's own site on purpose: they still never reach him.
  await w.db.insert(escalationTickets).values([
    { source: 'works_measured_not_billed', entityType: 'booking', entityId: randomUUID(), title: 'Measured, not billed: Mrs A. Sharma (fictional), BK/1, measured on 20 Dec 2026', projectId: j.booking.projectId, since, level: 1 },
    { source: 'works_final_account_due', entityType: 'booking', entityId: randomUUID(), title: 'All measured, no final account: Mrs A. Sharma (fictional), BK/1', projectId: j.booking.projectId, since, level: 1 },
  ]);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('works bills and reminders in the shared reads (4.10)', () => {
  it('the summary names both works reminders', async () => {
    expect(summaryText([{ source: 'works_measured_not_billed', count: 2 }, { source: 'works_final_account_due', count: 1 }])).toBe('Measured, not billed: 2\nAll measured, no final account: 1');
    const text = await summary(w.owner);
    expect(text).toContain('Measured, not billed: 1');
    expect(text).toContain('All measured, no final account: 1');
    expect(text).not.toContain('Other alerts');
  });

  it('a supervisor never sees them, even on his own site', async () => {
    const text = await summary(w.supervisor);
    expect(text).not.toContain('Measured, not billed');
    expect(text).not.toContain('All measured, no final account');
    expect(text).not.toContain('Other alerts');
    expect(text).not.toContain('₹');
  });

  it('an unpaid posted running bill is a client demand past due', async () => {
    await evaluateEscalations(w.db, new Date(`${tomorrow}T06:00:00Z`));
    const [t] = await w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'demand_overdue'), eq(escalationTickets.entityId, invoiceId)));
    expect(t).toMatchObject({ status: 'open', entityType: 'sales_invoice', link: `/bookings/${bookingId}`, title: expect.stringContaining('Running bill 1') });
    expect(t!.title).toContain('₹5,664');
  });

  it('design 9 lists the running bill as overdue, as a bill', async () => {
    const read = await w.db.transaction((tx) => collections(tx, { today: tomorrow, role: 'owner' }));
    expect(read.overdue).toContainEqual(expect.objectContaining({ bookingId, kind: 'bill', name: 'Running bill 1', invoiceId, amountPaise: 566_400, unpaidPaise: 566_400, daysLate: 1 }));
  });
});
