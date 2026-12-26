import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { chequeCreateSchema, chequeDepositSchema, chequeReturnSchema, ERROR_MESSAGES, type ChequeCreateInput } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { registerEscalationSource } from '../alerts/escalations.js';
import { activeUsersWithRoles, notify } from '../alerts/notifications.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { todayIst, transition } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { journalEntries } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { bookingReceipts, bookings, receiptInstruments } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { conflict, DomainError, isUniqueViolation } from '../errors.js';
import { cashAccountIds } from '../vouchers/cashLimits.js';
import { registerVoucherGuard } from '../vouchers/service.js';
import { createBookingReceipt } from './bookings.js';
import { actorAndAudit, notFound, officeOnly, type AuditInfo } from './common.js';

/**
 * Pass 13, 2.5 (research B3): a client's cheques and demand drafts. Received: in hand, nothing
 * posted (Claude's call: money not in the bank is not received, so a cheque dated ahead waits in
 * hand). Deposited: the booking receipt (createBookingReceipt, a draft voucher dated the deposit
 * day, approved and posted as any receipt). Cleared: by the owner or accountant, or read as cleared
 * once its bank line is matched. Returned: recorded by the owner or accountant; the receipt voucher
 * is reversed through its own cancel step (the owner's, maker-checker), dated the day it came back.
 */

const today = () => todayIst();
/** "State  Bank of india " and "State Bank of India" are the same bank. */
const bankName = (s: string) => s.trim().replace(/\s+/g, ' ');
const kindWord = (k: 'cheque' | 'dd') => (k === 'dd' ? 'Demand draft' : 'Cheque');

export interface ChequeRow {
  id: string;
  bookingId: string | null;
  bookingNo: string | null;
  partyId: string;
  clientName: string;
  kind: 'cheque' | 'dd';
  number: string;
  drawnOn: string;
  chequeDate: string;
  amountPaise: number;
  /** As stored, except a deposited cheque whose bank line is matched reads cleared. */
  status: 'in_hand' | 'deposited' | 'cleared' | 'returned';
  voucherId: string | null;
  voucherNo: string | null;
  voucherStatus: string | null;
  depositedOn: string | null;
  returnedOn: string | null;
  returnReason: string | null;
  reversalEntryId: string | null;
  bankLineMatched: boolean;
  /** In hand and its date has come. */
  due: boolean;
  createdByName: string;
  createdAt: string;
}

/** Whether a bank statement line is matched to the bank line of this voucher's posting. */
const matchedSql = sql<boolean>`exists (select 1 from bank_statement_lines bl join journal_lines jl on jl.id = bl.journal_line_id
  where bl.status = 'matched' and jl.entry_id = ${vouchers.journalEntryId})`;

async function listCheques(db: DbOrTx, where?: { id?: string; status?: string }): Promise<ChequeRow[]> {
  const rows = await db
    .select({
      c: receiptInstruments,
      bookingNo: bookings.bookingNo,
      clientName: parties.name,
      voucherNo: vouchers.docNo,
      voucherStatus: vouchers.status,
      matched: matchedSql,
      createdByName: users.name,
    })
    .from(receiptInstruments)
    .innerJoin(parties, eq(parties.id, receiptInstruments.partyId))
    .innerJoin(users, eq(users.id, receiptInstruments.createdBy))
    .leftJoin(bookings, eq(bookings.id, receiptInstruments.bookingId))
    .leftJoin(vouchers, eq(vouchers.id, receiptInstruments.voucherId))
    .where(where?.id ? eq(receiptInstruments.id, where.id) : undefined)
    .orderBy(asc(sql`case ${receiptInstruments.status} when 'in_hand' then 0 when 'returned' then 1 else 2 end`), asc(receiptInstruments.chequeDate), desc(receiptInstruments.createdAt));
  const now = today();
  const out = rows.map(({ c, ...r }) => ({
    id: c.id,
    bookingId: c.bookingId,
    bookingNo: r.bookingNo,
    partyId: c.partyId,
    clientName: r.clientName,
    kind: c.kind,
    number: c.number,
    drawnOn: c.drawnOn,
    chequeDate: c.chequeDate,
    amountPaise: Number(c.amountPaise),
    status: c.status === 'deposited' && r.matched && r.voucherStatus === 'posted' ? ('cleared' as const) : c.status,
    voucherId: c.voucherId,
    voucherNo: r.voucherNo,
    voucherStatus: r.voucherStatus,
    depositedOn: c.depositedOn,
    returnedOn: c.returnedOn,
    returnReason: c.returnReason,
    reversalEntryId: c.reversalEntryId,
    bankLineMatched: !!r.matched,
    due: c.status === 'in_hand' && c.chequeDate <= now,
    createdByName: r.createdByName,
    createdAt: c.createdAt.toISOString(),
  }));
  return where?.status ? out.filter((c) => c.status === where.status) : out;
}

async function one(db: DbOrTx, id: string): Promise<ChequeRow> {
  const [c] = await listCheques(db, { id });
  if (!c) throw notFound('Cheque');
  return c;
}

async function lockCheque(tx: Tx, id: string) {
  const [c] = await tx.select().from(receiptInstruments).where(eq(receiptInstruments.id, id)).for('update');
  if (!c) throw notFound('Cheque');
  return c;
}

function fingerprint(actor: string, b: ChequeCreateInput): string {
  return createHash('sha256')
    .update(JSON.stringify({ actor, bookingId: b.bookingId.toLowerCase(), kind: b.kind, number: b.number, drawnOn: bankName(b.drawnOn), chequeDate: b.chequeDate, amountPaise: b.amountPaise }))
    .digest('hex');
}

export async function receiveCheque(tx: Tx, body: ChequeCreateInput, actor: Actor, audit: AuditInfo): Promise<{ id: string; replayed: boolean }> {
  const requestFingerprint = body.requestId ? fingerprint(actor.id, body) : null;
  if (body.requestId) {
    const [prev] = await tx
      .select({ id: receiptInstruments.id, fp: receiptInstruments.requestFingerprint })
      .from(receiptInstruments)
      .where(and(eq(receiptInstruments.createdBy, actor.id), eq(receiptInstruments.requestId, body.requestId)));
    if (prev) {
      if (prev.fp !== requestFingerprint) throw conflict('CHEQUE_REQUEST_CHANGED');
      return { id: prev.id, replayed: true };
    }
  }
  const [b] = await tx.select({ id: bookings.id, clientPartyId: bookings.clientPartyId, stage: bookings.stage }).from(bookings).where(eq(bookings.id, body.bookingId)).for('update');
  if (!b) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown booking');
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  const drawnOn = bankName(body.drawnOn);
  const duplicate = () => new DomainError('CHEQUE_DUPLICATE', 409, ERROR_MESSAGES.CHEQUE_DUPLICATE(body.number));
  const [same] = await tx
    .select({ id: receiptInstruments.id })
    .from(receiptInstruments)
    .where(and(eq(receiptInstruments.partyId, b.clientPartyId), eq(receiptInstruments.number, body.number), sql`lower(${receiptInstruments.drawnOn}) = lower(${drawnOn})`));
  if (same) throw duplicate();
  try {
    const [row] = await tx
      .insert(receiptInstruments)
      .values({
        bookingId: b.id,
        partyId: b.clientPartyId,
        kind: body.kind,
        number: body.number,
        drawnOn,
        chequeDate: body.chequeDate,
        amountPaise: body.amountPaise,
        requestId: body.requestId ?? null,
        requestFingerprint,
        createdBy: actor.id,
      })
      .returning({ id: receiptInstruments.id });
    await writeAudit(tx, { actor, ...audit, action: 'cheque_received', entity: 'receipt_instruments', entityId: row!.id, after: { ...body, drawnOn } });
    return { id: row!.id, replayed: false };
  } catch (err) {
    if (isUniqueViolation(err, 'receipt_instruments_number_unique')) throw duplicate();
    throw err;
  }
}

/** Deposit: the booking receipt through the existing path, dated the deposit day. */
export async function depositCheque(tx: Tx, id: string, body: z.infer<typeof chequeDepositSchema>, actor: Actor, audit: AuditInfo) {
  const [peek] = await tx.select({ bookingId: receiptInstruments.bookingId }).from(receiptInstruments).where(eq(receiptInstruments.id, id));
  if (!peek) throw notFound('Cheque');
  // The booking first, then the cheque: the order every booking receipt takes.
  if (peek.bookingId) await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, peek.bookingId)).for('update');
  const c = await lockCheque(tx, id);
  if (c.status !== 'in_hand') {
    const [v] = c.voucherId ? await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, c.voucherId)) : [];
    // A resend of the same deposit finds its receipt.
    if (body.requestId && c.voucherId) {
      const [r] = await tx
        .select({ id: bookingReceipts.id })
        .from(bookingReceipts)
        .where(and(eq(bookingReceipts.voucherId, c.voucherId), eq(bookingReceipts.createdBy, actor.id), eq(bookingReceipts.requestId, body.requestId)));
      if (r) return { voucherId: c.voucherId, replayed: true };
    }
    // A receipt discarded (or reversed for another reason) leaves the cheque to deposit again.
    if (!(c.status === 'deposited' && v?.status === 'cancelled')) throw new DomainError('CHEQUE_NOT_IN_HAND', 409, ERROR_MESSAGES.CHEQUE_NOT_IN_HAND);
  }
  if (!c.bookingId) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown booking');
  if (body.depositedOn < c.chequeDate) throw new DomainError('CHEQUE_NOT_DUE', 422, ERROR_MESSAGES.CHEQUE_NOT_DUE(dateText(c.chequeDate)));
  if ((await cashAccountIds(tx)).includes(body.cashBankAccountId)) throw new DomainError('CHEQUE_TO_BANK', 422, ERROR_MESSAGES.CHEQUE_TO_BANK);
  const [b] = await tx.select({ bookingNo: bookings.bookingNo }).from(bookings).where(eq(bookings.id, c.bookingId));
  const [client] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, c.partyId));
  const out = await createBookingReceipt(
    tx,
    c.bookingId,
    {
      kind: body.kind,
      date: body.depositedOn,
      cashBankAccountId: body.cashBankAccountId,
      amountPaise: Number(c.amountPaise),
      instrumentRef: `${kindWord(c.kind)} ${c.number}`.slice(0, 40),
      narration: `${body.kind === 'token' ? 'Token' : 'Stage payment'} from ${client!.name} for ${b!.bookingNo}: ${kindWord(c.kind).toLowerCase()} ${c.number} of ${c.drawnOn}, dated ${dateText(c.chequeDate)}`.slice(0, 300),
      ...(body.requestId ? { requestId: body.requestId, expectedOperatorId: actor.id } : {}),
    },
    actor,
    audit,
  );
  await tx.update(receiptInstruments).set({ status: 'deposited', voucherId: out.voucherId, depositedOn: body.depositedOn }).where(eq(receiptInstruments.id, id));
  await writeAudit(tx, { actor, ...audit, action: 'cheque_deposited', entity: 'receipt_instruments', entityId: id, before: { status: c.status }, after: { status: 'deposited', voucherId: out.voucherId, depositedOn: body.depositedOn } });
  return { voucherId: out.voucherId, replayed: false };
}

async function postedVoucher(tx: Tx, voucherId: string | null) {
  if (!voucherId) return null;
  const [v] = await tx.select({ id: vouchers.id, status: vouchers.status, journalEntryId: vouchers.journalEntryId }).from(vouchers).where(eq(vouchers.id, voucherId));
  return v?.status === 'posted' ? v : null;
}

async function assertLineNotMatched(tx: Tx, journalEntryId: string | null) {
  if (!journalEntryId) return;
  const rows = await tx.execute<{ n: number }>(sql`select count(*)::int as n from bank_statement_lines bl join journal_lines jl on jl.id = bl.journal_line_id
    where bl.status = 'matched' and jl.entry_id = ${journalEntryId}`);
  if ((rows.rows[0]?.n ?? 0) > 0) throw new DomainError('CHEQUE_LINE_MATCHED', 409, ERROR_MESSAGES.CHEQUE_LINE_MATCHED);
}

/** The voucher's own cancel step (the owner's), dated the day the cheque came back. */
async function reverseReceipt(tx: Tx, c: typeof receiptInstruments.$inferSelect, actor: Actor, audit: AuditInfo) {
  if (c.status !== 'returned' || !c.returnedOn || !c.returnReason) throw new DomainError('CHEQUE_NOT_RETURNED', 409, ERROR_MESSAGES.CHEQUE_NOT_RETURNED);
  if (c.reversalEntryId) throw new DomainError('CHEQUE_ALREADY_REVERSED', 409, ERROR_MESSAGES.CHEQUE_ALREADY_REVERSED);
  const v = await postedVoucher(tx, c.voucherId);
  if (!v) throw new DomainError('CHEQUE_NOT_DEPOSITED', 409, ERROR_MESSAGES.CHEQUE_NOT_DEPOSITED);
  await assertLineNotMatched(tx, v.journalEntryId);
  const reason = `${kindWord(c.kind)} ${c.number} returned on ${dateText(c.returnedOn)}: ${c.returnReason}`;
  const done = await transition(tx, 'voucher', v.id, 'cancel', actor, reason, { date: c.returnedOn, audit });
  await tx.update(receiptInstruments).set({ reversalEntryId: done.entryId! }).where(eq(receiptInstruments.id, c.id));
  return done.entryId!;
}

export async function returnCheque(tx: Tx, id: string, body: z.infer<typeof chequeReturnSchema>, actor: Actor, audit: AuditInfo) {
  const c = await lockCheque(tx, id);
  if (c.status === 'returned') {
    if (c.returnedOn === body.returnedOn && c.returnReason === body.reason) {
      if (actor.role === 'owner' && !c.reversalEntryId) await reverseReceipt(tx, c, actor, audit);
      return;
    }
    throw new DomainError('CHEQUE_NOT_DEPOSITED', 409, ERROR_MESSAGES.CHEQUE_NOT_DEPOSITED);
  }
  const v = await postedVoucher(tx, c.voucherId);
  if ((c.status !== 'deposited' && c.status !== 'cleared') || !v) throw new DomainError('CHEQUE_NOT_DEPOSITED', 409, ERROR_MESSAGES.CHEQUE_NOT_DEPOSITED);
  if (body.returnedOn < (c.depositedOn ?? c.chequeDate)) throw new DomainError('CHEQUE_RETURN_BEFORE_DEPOSIT', 422, ERROR_MESSAGES.CHEQUE_RETURN_BEFORE_DEPOSIT);
  if (body.returnedOn > today()) throw new DomainError('CHEQUE_RETURN_FUTURE', 422, ERROR_MESSAGES.CHEQUE_RETURN_FUTURE);
  await assertLineNotMatched(tx, v.journalEntryId);
  const [after] = await tx
    .update(receiptInstruments)
    .set({ status: 'returned', returnedOn: body.returnedOn, returnReason: body.reason })
    .where(eq(receiptInstruments.id, id))
    .returning();
  await writeAudit(tx, { actor, ...audit, action: 'cheque_returned', entity: 'receipt_instruments', entityId: id, before: { status: c.status }, after: { status: 'returned', returnedOn: body.returnedOn, reason: body.reason } });
  if (actor.role === 'owner') {
    await reverseReceipt(tx, after!, actor, audit);
    return;
  }
  // The accountant made the record; reversing the posted receipt is the owner's step.
  const [client] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, c.partyId));
  await notify(tx, await activeUsersWithRoles(tx, ['owner']), {
    kind: 'cheque_returned',
    severity: 'warning',
    title: `Cheque returned: ${client!.name}, ${kindWord(c.kind).toLowerCase()} ${c.number}, ${rupeesText(Number(c.amountPaise))}`,
    body: `Came back on ${dateText(body.returnedOn)}: ${body.reason}. Reverse its receipt from the cheque list.`,
    link: '/cheques',
    entityType: 'receipt_instrument',
    entityId: id,
    dedupeKey: `cheque-returned:${id}`,
  });
}

export async function chequeRoutes(app: FastifyInstance): Promise<void> {
  const params = z.object({ id: z.string().uuid() });
  const ownerOrAccountant = [app.authenticate, requireRole('owner', 'accountant')];

  app.get('/api/cheques', { preHandler: officeOnly(app) }, async (req) => {
    const q = z.object({ status: z.enum(['in_hand', 'deposited', 'cleared', 'returned']).optional() }).parse(req.query ?? {});
    return listCheques(app.db, { status: q.status });
  });

  app.post('/api/cheques', { preHandler: officeOnly(app) }, async (req, reply) => {
    const body = chequeCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const { id, replayed } = await app.db.transaction((tx) => receiveCheque(tx, body, actor, audit));
    return reply.status(replayed ? 200 : 201).send(await one(app.db, id));
  });

  app.post('/api/cheques/:id/deposit', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = params.parse(req.params);
    const body = chequeDepositSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction((tx) => depositCheque(tx, id, body, actor, audit));
    return reply.status(out.replayed ? 200 : 201).send({ voucherId: out.voucherId, cheque: await one(app.db, id) });
  });

  app.post('/api/cheques/:id/cleared', { preHandler: ownerOrAccountant }, async (req) => {
    const { id } = params.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const c = await lockCheque(tx, id);
      if (c.status === 'cleared') return;
      if (c.status !== 'deposited' || !(await postedVoucher(tx, c.voucherId))) throw new DomainError('CHEQUE_NOT_DEPOSITED', 409, ERROR_MESSAGES.CHEQUE_NOT_DEPOSITED);
      await tx.update(receiptInstruments).set({ status: 'cleared' }).where(eq(receiptInstruments.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'cheque_cleared', entity: 'receipt_instruments', entityId: id, before: { status: c.status }, after: { status: 'cleared', on: today() } });
    });
    return one(app.db, id);
  });

  app.post('/api/cheques/:id/return', { preHandler: ownerOrAccountant }, async (req) => {
    const { id } = params.parse(req.params);
    const body = chequeReturnSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => returnCheque(tx, id, body, actor, audit));
    return one(app.db, id);
  });

  app.post('/api/cheques/:id/reverse', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = params.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => reverseReceipt(tx, await lockCheque(tx, id), actor, audit));
    return one(app.db, id);
  });
}

/**
 * The cheque before its receipt voucher in every voucher step (one lock order), and a returned
 * cheque's receipt cancelled from the voucher page keeps its reversal on the cheque too.
 */
registerVoucherGuard({
  async lockBefore(tx, voucherId) {
    await tx.select({ id: receiptInstruments.id }).from(receiptInstruments).where(eq(receiptInstruments.voucherId, voucherId)).for('update');
  },
  async onCancelled(tx, doc) {
    if (!doc.journalEntryId) return;
    const [rev] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.reversalOf, doc.journalEntryId));
    if (!rev) return;
    await tx
      .update(receiptInstruments)
      .set({ reversalEntryId: rev.id })
      .where(and(eq(receiptInstruments.voucherId, doc.id), eq(receiptInstruments.status, 'returned'), sql`${receiptInstruments.reversalEntryId} is null`));
  },
});

/** Source cheque_to_deposit: a cheque in hand whose date has come, from the start of that day (IST). */
registerEscalationSource('cheque_to_deposit', {
  label: 'Cheque to deposit',
  async list(db, _rule, now) {
    const rows = await db
      .select({ c: receiptInstruments, client: parties.name, projectId: bookings.projectId })
      .from(receiptInstruments)
      .innerJoin(parties, eq(parties.id, receiptInstruments.partyId))
      .leftJoin(bookings, eq(bookings.id, receiptInstruments.bookingId))
      .where(and(eq(receiptInstruments.status, 'in_hand'), sql`${receiptInstruments.chequeDate} <= ${todayIst(now)}`));
    return rows.map(({ c, client, projectId }) => ({
      entityType: 'receipt_instrument',
      entityId: c.id,
      title: `Cheque to deposit: ${client}, ${kindWord(c.kind).toLowerCase()} ${c.number} of ${c.drawnOn}, ${rupeesText(Number(c.amountPaise))}, dated ${dateText(c.chequeDate)}`,
      link: '/cheques',
      projectId: projectId ?? null,
      since: new Date(Date.parse(`${c.chequeDate}T00:00:00+05:30`)),
    }));
  },
});
