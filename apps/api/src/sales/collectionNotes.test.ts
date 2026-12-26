import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationTickets, notifications } from '../db/schema/alerts.js';
import { demandWorld, ok, refused, type DemandWorld } from '../test/demands.js';

/**
 * Pass 13, 2.4 (research B2): call notes and promised dates on overdue demands. The clock is
 * 28 Dec 2026, 10:30 IST; the evaluator is run at later times. Fictional names and figures.
 */
let w: DemandWorld;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T05:00:00Z') });
  w = (await demandWorld()) as DemandWorld;
}, 60_000);
afterAll(async () => {
  vi.useRealTimers();
  await w?.ctx.close();
});

const at = (iso: string) => new Date(`${iso}T05:00:00Z`);
const PROMISE = { note: 'Mr Sharma says the bank loan comes on 3 January.', promisedOn: '2027-01-05', promisedPaise: 5_000_000, nextCallOn: '2027-01-06' };

/** A booking with its Plinth demand (₹45,000 + 18% GST = ₹53,100) due 24 Dec 2026, posted. */
async function overdue() {
  const b = await w.booking(9_000_000);
  const invoiceId = await w.demand(b.id, b.stageIds[0]!, '2026-12-20', '2026-12-24');
  return { ...b, invoiceId };
}
const logCall = (invoiceId: string, body: Record<string, unknown>, user = w.accountant) => w.go(user, 'POST', `/api/sales-invoices/${invoiceId}/collection-notes`, body);
const reminders = (noteId: string) => w.db.select().from(notifications).where(and(eq(notifications.kind, 'promise_to_pay_due'), eq(notifications.entityId, noteId)));
const tickets = (noteId: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'promise_to_pay_due'), eq(escalationTickets.entityId, noteId)));

describe('call notes and promises (Pass 13, 2.4)', () => {
  it('a promise of ₹50,000 by 5 January shows on the demand', async () => {
    const d = await overdue();
    const requestId = randomUUID();
    const note = ok(await logCall(d.invoiceId, { ...PROMISE, requestId }), 201);
    expect(note).toMatchObject({ note: PROMISE.note, promisedOn: '2027-01-05', promisedPaise: 5_000_000, nextCallOn: '2027-01-06', byName: expect.any(String) });
    // The same request again (a dropped connection) saves once; a changed one is refused.
    expect(ok(await logCall(d.invoiceId, { ...PROMISE, requestId }), 200).id).toBe(note.id);
    refused(await logCall(d.invoiceId, { ...PROMISE, promisedPaise: 4_000_000, requestId }), 409, 'COLLECTION_NOTE_REQUEST_CHANGED');

    const read = ok(await w.go(w.accountant, 'GET', '/api/dashboard/collections'));
    const row = read.overdue.find((r: { invoiceId: string }) => r.invoiceId === d.invoiceId);
    expect(row.lastCall).toMatchObject({ note: PROMISE.note, on: '2026-12-28', promisedOn: '2027-01-05', promisedPaise: 5_000_000, nextCallOn: '2027-01-06' });
    const list = ok(await w.go(w.manager, 'GET', `/api/sales-invoices/${d.invoiceId}/collection-notes`));
    expect(list).toHaveLength(1);
  });

  it('nothing received: a reminder on 6 January to the one who logged it', async () => {
    const d = await overdue();
    const note = ok(await logCall(d.invoiceId, PROMISE), 201);
    await evaluateEscalations(w.db, at('2027-01-05'));
    expect(await reminders(note.id)).toHaveLength(0);
    await evaluateEscalations(w.db, at('2027-01-06'));
    const sent = await reminders(note.id);
    expect(sent.map((n) => n.userId)).toEqual([w.accountant.id]);
    expect(sent[0]!.title).toContain('Promised payment not received');
    expect(sent[0]!.title).toContain('₹50,000 by 5 Jan 2027');
    // Once only.
    await evaluateEscalations(w.db, at('2027-01-06'));
    expect(await reminders(note.id)).toHaveLength(1);
    // Then the usual levels: the accountants after two days.
    await evaluateEscalations(w.db, new Date('2027-01-08T00:00:00+05:30'));
    expect((await tickets(note.id)).map((t) => t.status)).toEqual(['open']);
  });

  it('a receipt of ₹50,000 resolves it', async () => {
    const d = await overdue();
    const note = ok(await logCall(d.invoiceId, PROMISE), 201);
    await evaluateEscalations(w.db, new Date('2027-01-08T00:00:00+05:30'));
    expect((await tickets(note.id)).map((t) => t.status)).toEqual(['open']);
    await w.receive(d.id, 5_000_000, '2026-12-28');
    await evaluateEscalations(w.db, new Date('2027-01-08T01:00:00+05:30'));
    expect((await tickets(note.id)).map((t) => t.status)).toEqual(['resolved']);
  });

  it('a part receipt keeps it; a new note supersedes it', async () => {
    const d = await overdue();
    const note = ok(await logCall(d.invoiceId, PROMISE), 201);
    await w.receive(d.id, 2_000_000, '2026-12-28');
    await evaluateEscalations(w.db, at('2027-01-06'));
    expect(await reminders(note.id)).toHaveLength(1);
    expect((await reminders(note.id))[0]!.body).toContain('₹20,000 received since the call');
    vi.setSystemTime(new Date('2026-12-28T05:01:00Z'));
    ok(await logCall(d.invoiceId, { note: 'Client asked for the measurement sheet first; sent it.' }), 201);
    await evaluateEscalations(w.db, new Date('2027-01-08T00:00:00+05:30'));
    expect(await tickets(note.id)).toEqual([]);
  });

  it('a promise above the unpaid amount is refused', async () => {
    const d = await overdue();
    refused(await logCall(d.invoiceId, { ...PROMISE, promisedPaise: 5_310_001 }), 422, 'PROMISE_ABOVE_UNPAID');
    ok(await logCall(d.invoiceId, { ...PROMISE, promisedPaise: 5_310_000 }), 201);
    // A date without an amount, or a date already gone, is refused too.
    expect((await logCall(d.invoiceId, { note: 'Will pay', promisedOn: '2027-01-05' })).statusCode).toBe(400);
    refused(await logCall(d.invoiceId, { ...PROMISE, promisedOn: '2026-12-27' }), 422, 'PROMISE_DATE_PAST');
    // A paid demand has no call to log.
    await w.receive(d.id, 5_310_000, '2026-12-28');
    refused(await logCall(d.invoiceId, { note: 'Thanked them' }), 409, 'NOTHING_UNPAID');
  });

  it('a supervisor gets 403', async () => {
    const d = await overdue();
    refused(await logCall(d.invoiceId, PROMISE, w.supervisor), 403, 'FORBIDDEN');
    refused(await w.go(w.supervisor, 'GET', `/api/sales-invoices/${d.invoiceId}/collection-notes`), 403, 'FORBIDDEN');
  });

  it('the rule is there once, for the office', async () => {
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from escalation_rules where source = 'promise_to_pay_due'`);
    expect(rows.rows[0]!.n).toBe(1);
  });
});
