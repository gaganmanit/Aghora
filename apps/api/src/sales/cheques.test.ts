import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationTickets, notifications } from '../db/schema/alerts.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { bankStatementLines, bankStatements } from '../db/schema/bank.js';
import { bookingReceipts } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { demandWorld, ok, refused, type DemandWorld } from '../test/demands.js';
import { attachReceipt } from '../test/fixtures.js';

/**
 * Pass 13, 2.5 (research B3): cheques in hand, deposited, cleared and returned. The clock is
 * 28 Dec 2026, 10:30 IST. Fictional names, banks and figures.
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

let numbers = 100100;
const cheque = (bookingId: string, over: Record<string, unknown> = {}) =>
  w.go(w.accountant, 'POST', '/api/cheques', { bookingId, number: String(++numbers), drawnOn: 'State Bank of India (fictional)', chequeDate: '2026-12-26', amountPaise: 5_310_000, ...over });
const deposit = (id: string, depositedOn = '2026-12-28', over: Record<string, unknown> = {}) => w.go(w.accountant, 'POST', `/api/cheques/${id}/deposit`, { depositedOn, cashBankAccountId: w.bank, ...over });
const entryCount = async () => (await w.db.execute<{ n: number }>(sql`select count(*)::int as n from journal_entries`)).rows[0]!.n;
const listed = async (id: string) => (ok(await w.go(w.manager, 'GET', '/api/cheques')) as Array<{ id: string; status: string }>).find((c) => c.id === id)!;
const postVoucher = async (voucherId: string) => {
  await attachReceipt(w, voucherId);
  ok(await w.go(w.accountant, 'POST', `/api/vouchers/${voucherId}/submit`, {}));
  ok(await w.go(w.manager, 'POST', `/api/vouchers/${voucherId}/verify`, {}));
  ok(await w.go(w.owner, 'POST', `/api/vouchers/${voucherId}/approve`, {}));
};
/** A booked client with the Plinth demand (₹53,100 with GST) due 24 Dec 2026, posted. */
async function demanded() {
  const b = await w.booking(9_000_000);
  const invoiceId = await w.demand(b.id, b.stageIds[0]!, '2026-12-20', '2026-12-24');
  return { ...b, invoiceId };
}
const unpaidOf = async (invoiceId: string) => ok(await w.go(w.accountant, 'GET', `/api/sales-invoices/${invoiceId}/upi`)).unpaidPaise as number;

describe('cheques (Pass 13, 2.5)', () => {
  it('a cheque in hand posts nothing', async () => {
    const d = await demanded();
    const before = await entryCount();
    const requestId = randomUUID();
    const body = { bookingId: d.id, number: '200001', drawnOn: 'Bank of Baroda (fictional)', chequeDate: '2027-01-10', amountPaise: 5_310_000, requestId };
    const c = ok(await w.go(w.accountant, 'POST', '/api/cheques', body), 201);
    expect(c).toMatchObject({ status: 'in_hand', voucherId: null, clientName: expect.stringContaining('Mrs A. Sharma') });
    // A resend saves once; the same id with other details is refused.
    expect(ok(await w.go(w.accountant, 'POST', '/api/cheques', body), 200).id).toBe(c.id);
    refused(await w.go(w.accountant, 'POST', '/api/cheques', { ...body, amountPaise: 100 }), 409, 'CHEQUE_REQUEST_CHANGED');
    expect(await entryCount()).toBe(before);
    expect((await w.db.select().from(bookingReceipts).where(eq(bookingReceipts.bookingId, d.id))).length).toBe(0);
    expect(await unpaidOf(d.invoiceId)).toBe(5_310_000);
    // Claude's call: dated ahead, it waits in hand until that day.
    refused(await deposit(c.id), 422, 'CHEQUE_NOT_DUE');
    expect((await listed(c.id)).status).toBe('in_hand');
  });

  it('deposit posts one receipt on the deposit day', async () => {
    const d = await demanded();
    const c = ok(await cheque(d.id), 201);
    refused(await deposit(c.id, '2026-12-28', { cashBankAccountId: w.A['1110'] }), 422, 'CHEQUE_TO_BANK');
    const { voucherId } = ok(await deposit(c.id), 201);
    refused(await deposit(c.id), 409, 'CHEQUE_NOT_IN_HAND');
    const [v] = await w.db.select().from(vouchers).where(eq(vouchers.id, voucherId));
    expect(v).toMatchObject({ type: 'receipt', date: '2026-12-28', status: 'draft', instrumentRef: `Cheque ${c.number}` });
    expect(v!.narration).toContain('State Bank of India (fictional)');
    expect(await unpaidOf(d.invoiceId)).toBe(5_310_000);
    await postVoucher(voucherId);
    expect(await unpaidOf(d.invoiceId)).toBe(0);
    const receipts = await w.db.select().from(bookingReceipts).where(eq(bookingReceipts.bookingId, d.id));
    expect(receipts.map((r) => [r.kind, r.amountPaise, r.voucherId])).toEqual([['payment', 5_310_000, voucherId]]);
    expect(await listed(c.id)).toMatchObject({ status: 'deposited', depositedOn: '2026-12-28', voucherStatus: 'posted' });
    ok(await w.go(w.accountant, 'POST', `/api/cheques/${c.id}/cleared`, {}));
    expect((await listed(c.id)).status).toBe('cleared');
  });

  it('returned reverses that voucher once, in the return month', async () => {
    const d = await demanded();
    const c = ok(await cheque(d.id, { chequeDate: '2026-11-25' }), 201);
    const { voucherId } = ok(await deposit(c.id, '2026-11-28'), 201);
    await postVoucher(voucherId);
    // November is closed: the reversal goes in December, the month the cheque came back.
    ok(await w.go(w.owner, 'POST', '/api/periods/2026-11/lock'));
    // The accountant records it; the owner reverses the receipt (the voucher's own cancel step).
    refused(await w.go(w.accountant, 'POST', `/api/cheques/${c.id}/return`, { returnedOn: '2026-11-27', reason: 'Funds insufficient' }), 422, 'CHEQUE_RETURN_BEFORE_DEPOSIT');
    const r = ok(await w.go(w.accountant, 'POST', `/api/cheques/${c.id}/return`, { returnedOn: '2026-12-05', reason: 'Funds insufficient' }));
    expect(r).toMatchObject({ status: 'returned', returnedOn: '2026-12-05', reversalEntryId: null });
    const asked = await w.db.select().from(notifications).where(and(eq(notifications.kind, 'cheque_returned'), eq(notifications.entityId, c.id)));
    expect(asked.map((n) => n.userId)).toEqual([w.owner.id]);
    refused(await w.go(w.accountant, 'POST', `/api/cheques/${c.id}/reverse`, {}), 403, 'FORBIDDEN');
    const done = ok(await w.go(w.owner, 'POST', `/api/cheques/${c.id}/reverse`, {}));
    const [rev] = await w.db.select().from(journalEntries).where(eq(journalEntries.id, done.reversalEntryId));
    expect(rev!.date).toBe('2026-12-05');
    expect(rev!.entryNo).toMatch(/^REV\//);
    expect(rev!.narration).toContain(`Cheque ${c.number} returned on 5 Dec 2026: Funds insufficient`);
    const [v] = await w.db.select().from(vouchers).where(eq(vouchers.id, voucherId));
    expect(v!.status).toBe('cancelled');
    refused(await w.go(w.owner, 'POST', `/api/cheques/${c.id}/reverse`, {}), 409, 'CHEQUE_ALREADY_REVERSED');
    const reversals = await w.db.select().from(journalEntries).where(eq(journalEntries.reversalOf, v!.journalEntryId!));
    expect(reversals).toHaveLength(1);
    // The receipt still prints, saying the cheque came back.
    const [rec] = await w.db.select().from(bookingReceipts).where(eq(bookingReceipts.voucherId, voucherId));
    const print = ok(await w.go(w.accountant, 'GET', `/api/bookings/${d.id}/receipts/${rec!.id}`));
    expect(print.chequeReturnedOn).toBe('2026-12-05');
  });

  it('the owner records a return and it is reversed at once; the demand reads overdue again', async () => {
    const d = await demanded();
    const c = ok(await cheque(d.id, { chequeDate: '2026-12-22' }), 201);
    const { voucherId } = ok(await deposit(c.id, '2026-12-22'), 201);
    await postVoucher(voucherId);
    let board = ok(await w.go(w.accountant, 'GET', '/api/dashboard/collections'));
    expect(board.overdue.find((r: { invoiceId: string }) => r.invoiceId === d.invoiceId)).toBeUndefined();
    const r = ok(await w.go(w.owner, 'POST', `/api/cheques/${c.id}/return`, { returnedOn: '2026-12-27', reason: 'Signature differs' }));
    expect(r.reversalEntryId).toEqual(expect.any(String));
    expect(await unpaidOf(d.invoiceId)).toBe(5_310_000);
    board = ok(await w.go(w.accountant, 'GET', '/api/dashboard/collections'));
    expect(board.overdue.find((r: { invoiceId: string }) => r.invoiceId === d.invoiceId)).toMatchObject({ unpaidPaise: 5_310_000, daysLate: 4 });
  });

  it('the same cheque number from the same client and bank is refused', async () => {
    const d = await demanded();
    const c = ok(await cheque(d.id), 201);
    refused(await cheque(d.id, { number: c.number, drawnOn: '  state bank of INDIA (fictional) ' }), 409, 'CHEQUE_DUPLICATE');
    // Another bank's cheque with the same number is a different cheque.
    ok(await cheque(d.id, { number: c.number, drawnOn: 'Punjab National Bank (fictional)' }), 201);
  });

  it('a cheque dated today raises cheque_to_deposit', async () => {
    const d = await demanded();
    const today = ok(await cheque(d.id, { chequeDate: '2026-12-28' }), 201);
    const ahead = ok(await cheque(d.id, { chequeDate: '2026-12-30' }), 201);
    const open = (id: string) => w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, 'cheque_to_deposit'), eq(escalationTickets.entityId, id)));
    await evaluateEscalations(w.db, new Date('2026-12-28T05:00:00Z'));
    expect((await open(today.id)).map((t) => t.status)).toEqual(['open']);
    expect(await open(ahead.id)).toEqual([]);
    ok(await deposit(today.id), 201);
    await evaluateEscalations(w.db, new Date('2026-12-28T05:30:00Z'));
    expect((await open(today.id)).map((t) => t.status)).toEqual(['resolved']);
  });

  it('a matched line must be unmatched first', async () => {
    const d = await demanded();
    const c = ok(await cheque(d.id), 201);
    const { voucherId } = ok(await deposit(c.id), 201);
    await postVoucher(voucherId);
    const [v] = await w.db.select().from(vouchers).where(eq(vouchers.id, voucherId));
    const [bankLine] = await w.db.select().from(journalLines).where(and(eq(journalLines.entryId, v!.journalEntryId!), eq(journalLines.accountId, w.bank)));
    const [st] = await w.db
      .insert(bankStatements)
      .values({ accountId: w.bank, mapping: {}, fromDate: '2026-12-28', toDate: '2026-12-28', lineCount: 1, importedBy: w.accountant.id })
      .returning();
    const [line] = await w.db
      .insert(bankStatementLines)
      .values({ statementId: st!.id, accountId: w.bank, rowNo: 1, date: '2026-12-28', description: `CHQ ${c.number}`, amountPaise: 5_310_000, fingerprint: randomUUID(), status: 'matched', journalLineId: bankLine!.id, matchedBy: w.accountant.id, matchedAt: new Date(), matchMethod: 'manual' })
      .returning();
    expect((await listed(c.id)).status).toBe('cleared');
    refused(await w.go(w.owner, 'POST', `/api/cheques/${c.id}/return`, { returnedOn: '2026-12-28', reason: 'Funds insufficient' }), 409, 'CHEQUE_LINE_MATCHED');
    await w.db.update(bankStatementLines).set({ status: 'unmatched', journalLineId: null, matchMethod: null, matchedBy: null, matchedAt: null }).where(eq(bankStatementLines.id, line!.id));
    ok(await w.go(w.owner, 'POST', `/api/cheques/${c.id}/return`, { returnedOn: '2026-12-28', reason: 'Funds insufficient' }));
  });

  it('the site cannot see or enter cheques', async () => {
    const d = await demanded();
    refused(await w.go(w.supervisor, 'GET', '/api/cheques'), 403, 'FORBIDDEN');
    refused(await w.go(w.supervisor, 'POST', '/api/cheques', { bookingId: d.id, number: '300001', drawnOn: 'Fictional bank', chequeDate: '2026-12-28', amountPaise: 100 }), 403, 'FORBIDDEN');
  });
});
