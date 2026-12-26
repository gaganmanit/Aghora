import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, like, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  fyRange,
  voucherCreateSchema,
  WIP_BILLED_AHEAD_ACCOUNT,
  WIP_NOTE,
  WIP_UNBILLED_ACCOUNT,
  wipEstimateSchema,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { transition } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { nextRevision } from '../db/revision.js';
import { approvalActions } from '../db/schema/documents.js';
import type { AuditInfo } from '../procurement/common.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { salesCreditNotes, salesInvoices } from '../db/schema/bills.js';
import { bookingExtras, bookingStages, wipWorksheets } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { createVoucher, registerVoucherGuard } from '../vouchers/service.js';
import { getBooking } from './bookings.js';
import { actorAndAudit } from './common.js';

type Code = keyof typeof ERROR_MESSAGES & string;
const refuse = (code: Code, status: number) => new DomainError(code, status, ERROR_MESSAGES[code] as string);
const REVENUE_ACCOUNT = '4100';

/** The figures a journal is made from, kept in `computed` so the guard can check its lines. */
interface WipComputed {
  bookingNo: string;
  projectId: string;
  projectCode: string;
  asOn: string;
  reversalOn: string;
  contractValuePaise: number;
  costToDatePaise: number;
  toFinishPaise: number;
  percentBps: number;
  earnedPaise: number;
  billedPaise: number;
  differencePaise: number;
}

/**
 * The year's work-in-progress worksheet of a turnkey booking (Pass 10, 2.5, research AN1): contract
 * value (agreed value plus agreed extras less agreed credits, before GST), cost to date (posted 5xxx
 * on the project to 31 March), the typed cost to finish, percent complete, earned, billed (posted
 * demands' taxable value less posted credit notes, to 31 March) and the difference. With no
 * estimate typed, percent, earned and the difference are null. It moves no profit by itself.
 */
export async function wipWorksheet(db: DbOrTx, fy: string, bookingId: string, toFinishPaise?: number | null) {
  const b = await getBooking(db, bookingId);
  if (b.kind !== 'turnkey') throw refuse('NOT_A_TURNKEY_BOOKING', 404);
  const { to: asOn } = fyRange(fy);
  const reversalOn = `${Number(asOn.slice(0, 4))}-04-01`;
  const [saved] = await db.select().from(wipWorksheets).where(and(eq(wipWorksheets.fy, fy), eq(wipWorksheets.bookingId, bookingId)));

  const [cost] = await db
    .select({ v: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.projectId, b.project.id), like(accounts.code, '5%'), lte(journalEntries.date, asOn)));
  const costToDatePaise = Number(cost?.v ?? 0);

  // Demands raised for the booking's stages and extras, posted and dated to 31 March.
  const invoiceIds = sql`(select ${bookingStages.salesInvoiceId} from ${bookingStages} where ${bookingStages.bookingId} = ${bookingId} and ${bookingStages.salesInvoiceId} is not null
    union all select ${bookingExtras.salesInvoiceId} from ${bookingExtras} where ${bookingExtras.bookingId} = ${bookingId} and ${bookingExtras.salesInvoiceId} is not null)`;
  const [invoiced] = await db
    .select({ v: sql<string>`coalesce(sum(${salesInvoices.taxablePaise}), 0)::text` })
    .from(salesInvoices)
    .where(and(eq(salesInvoices.status, 'posted'), lte(salesInvoices.invoiceDate, asOn), sql`${salesInvoices.id} in ${invoiceIds}`));
  const [credited] = await db
    .select({ v: sql<string>`coalesce(sum(${salesCreditNotes.taxablePaise}), 0)::text` })
    .from(salesCreditNotes)
    .where(and(eq(salesCreditNotes.status, 'posted'), lte(salesCreditNotes.noteDate, asOn), sql`${salesCreditNotes.invoiceId} in ${invoiceIds}`));
  const billedPaise = Number(invoiced?.v ?? 0) - Number(credited?.v ?? 0);

  const contractValuePaise = b.agreementValuePaise + b.extrasAgreedPaise - b.money.creditsAgreedPaise;
  const toFinish = toFinishPaise === undefined ? (saved?.toFinishPaise ?? null) : toFinishPaise;
  const whole = toFinish === null ? 0 : costToDatePaise + toFinish;
  const percentBps = toFinish === null || whole <= 0 ? null : Number((BigInt(Math.max(costToDatePaise, 0)) * 20000n + BigInt(whole)) / (BigInt(whole) * 2n));
  const earnedPaise = percentBps === null ? null : Number((BigInt(contractValuePaise) * BigInt(percentBps) * 2n + 10000n) / 20000n);
  const differencePaise = earnedPaise === null ? null : earnedPaise - billedPaise;

  let journal = null;
  if (saved?.voucherId && saved.reversalVoucherId) {
    const vs = await db.select({ id: vouchers.id, docNo: vouchers.docNo, status: vouchers.status }).from(vouchers).where(inArray(vouchers.id, [saved.voucherId, saved.reversalVoucherId]));
    const main = vs.find((v) => v.id === saved.voucherId)!;
    const rev = vs.find((v) => v.id === saved.reversalVoucherId)!;
    journal = {
      voucherId: main.id,
      voucherNo: main.docNo,
      status: main.status,
      reversalVoucherId: rev.id,
      reversalNo: rev.docNo,
      reversalStatus: rev.status,
      toFinishPaise: saved.toFinishPaise,
      computed: saved.computed as unknown as WipComputed,
    };
  }

  return {
    fy,
    asOn,
    reversalOn,
    note: WIP_NOTE,
    booking: { id: b.id, bookingNo: b.bookingNo, clientName: b.client.name, projectId: b.project.id, projectCode: b.project.code, projectName: b.project.name },
    agreedValuePaise: b.agreementValuePaise,
    extrasPaise: b.extrasAgreedPaise,
    creditsPaise: b.money.creditsAgreedPaise,
    contractValuePaise,
    costToDatePaise,
    toFinishPaise: toFinish,
    percentBps,
    earnedPaise,
    billedPaise,
    differencePaise,
    journal,
  };
}
export type WipWorksheet = Awaited<ReturnType<typeof wipWorksheet>>;

/** The lines of the 31 March journal (or, `reversal`, of its 1 April reversal). */
async function journalLinesOf(db: DbOrTx, c: WipComputed, reversal: boolean) {
  const amount = Math.abs(c.differencePaise);
  const revenue = (await systemAccount(db, REVENUE_ACCOUNT)).id;
  const other = (await systemAccount(db, c.differencePaise > 0 ? WIP_UNBILLED_ACCOUNT : WIP_BILLED_AHEAD_ACCOUNT)).id;
  // Earned ahead of billing: Dr 1196, Cr 4100. Billed ahead of the work: Dr 4100, Cr 2180.
  const [dr, cr] = c.differencePaise > 0 ? [other, revenue] : [revenue, other];
  const [first, second] = reversal ? [cr, dr] : [dr, cr];
  return [
    { accountId: first, projectId: c.projectId, debitPaise: amount },
    { accountId: second, projectId: c.projectId, creditPaise: amount },
  ];
}

/** Locks a voucher's row until the transaction ends and returns its status (null if it is gone). */
async function lockVoucher(tx: Tx, voucherId: string) {
  const [v] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, voucherId)).for('update');
  return v?.status ?? null;
}

/**
 * Review I-4: cancels a voucher of the pair that never posted (draft, submitted or verified), with
 * the step and the audit row a discard writes. Nothing was posted, so nothing is reversed.
 */
async function cancelUnposted(tx: Tx, voucherId: string, actor: Actor, comment: string) {
  const status = await lockVoucher(tx, voucherId);
  if (!status || status === 'cancelled' || status === 'posted') return;
  await tx.update(vouchers).set({ status: 'cancelled', updatedAt: nextRevision(vouchers.updatedAt) }).where(eq(vouchers.id, voucherId));
  await tx.insert(approvalActions).values({ docType: 'voucher', docId: voucherId, action: 'discard', fromStatus: status, toStatus: 'cancelled', actorId: actor.id, comment });
  await writeAudit(tx, { actor, action: 'discard', entity: 'vouchers', entityId: voucherId, before: { status }, after: { status: 'cancelled', comment } });
}

/**
 * Drafts the journal dated 31 March and its reversal dated 1 April, with the project, as vouchers
 * the owner approves like any other. One pair per year and booking: 409 WIP_JOURNAL_EXISTS while
 * the 31 March journal is not cancelled (review I-4). The pair stands or falls together: the
 * reversal posts only after its 31 March journal (422 WIP_MAIN_FIRST); cancelling or discarding
 * the 31 March journal cancels the reversal with it; the reversal of a posted journal cannot be
 * discarded or cancelled on its own (409 WIP_PAIR_POSTED), and discarding a reversal whose journal
 * has not posted discards that journal too.
 */
export async function makeWipJournal(tx: Tx, fy: string, bookingId: string, toFinishPaise: number, actor: Actor, audit: AuditInfo = {}) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wip:${fy}:${bookingId}`}))`);
  const s = await wipWorksheet(tx, fy, bookingId, toFinishPaise);
  if (s.journal && s.journal.status !== 'cancelled') throw refuse('WIP_JOURNAL_EXISTS', 409);
  if (s.journal && s.journal.reversalStatus === 'posted') throw refuse('WIP_REVERSAL_POSTED', 409);
  if (!s.differencePaise) throw refuse('WIP_NOTHING_TO_POST', 422);
  // A reversal left waiting from before this fix goes with its cancelled journal.
  if (s.journal && s.journal.reversalStatus !== 'cancelled') await cancelUnposted(tx, s.journal.reversalVoucherId, actor, 'Its 31 March journal was cancelled');
  const computed: WipComputed = {
    bookingNo: s.booking.bookingNo,
    projectId: s.booking.projectId,
    projectCode: s.booking.projectCode,
    asOn: s.asOn,
    reversalOn: s.reversalOn,
    contractValuePaise: s.contractValuePaise,
    costToDatePaise: s.costToDatePaise,
    toFinishPaise,
    percentBps: s.percentBps!,
    earnedPaise: s.earnedPaise!,
    billedPaise: s.billedPaise,
    differencePaise: s.differencePaise,
  };
  const what = `${s.booking.bookingNo}, ${s.booking.projectCode}`;
  const main = await createVoucher(
    tx,
    voucherCreateSchema.parse({ type: 'journal', date: s.asOn, projectId: s.booking.projectId, narration: `Work in progress at 31 March: ${what}. ${WIP_NOTE}`, lines: await journalLinesOf(tx, computed, false) }),
    actor,
    audit,
  );
  const reversal = await createVoucher(
    tx,
    voucherCreateSchema.parse({ type: 'journal', date: s.reversalOn, projectId: s.booking.projectId, narration: `Reversal on 1 April of the work in progress at 31 March: ${what}.`, lines: await journalLinesOf(tx, computed, true) }),
    actor,
    audit,
  );
  const values = { toFinishPaise, computed: computed as unknown as Record<string, unknown>, voucherId: main.id, reversalVoucherId: reversal.id, createdBy: actor.id };
  await tx
    .insert(wipWorksheets)
    .values({ fy, bookingId, ...values })
    .onConflictDoUpdate({ target: [wipWorksheets.fy, wipWorksheets.bookingId], set: { ...values, createdAt: new Date() } });
  return wipWorksheet(tx, fy, bookingId);
}

/** The journal and its reversal keep the lines, date and project they were made with. */
async function assertWipJournalAsMade(
  tx: Tx,
  doc: { id: string; date: string; projectId: string | null },
  lines: ReadonlyArray<{ accountId: string; partyId: string | null; projectId: string | null; debitPaise: number; creditPaise: number }>,
) {
  const [row] = await tx
    .select({ computed: wipWorksheets.computed, voucherId: wipWorksheets.voucherId })
    .from(wipWorksheets)
    .where(or(eq(wipWorksheets.voucherId, doc.id), eq(wipWorksheets.reversalVoucherId, doc.id)));
  if (!row) return;
  const c = row.computed as unknown as WipComputed;
  const reversal = row.voucherId !== doc.id;
  const changed = () => refuse('WIP_JOURNAL_CHANGED', 422);
  if (doc.date !== (reversal ? c.reversalOn : c.asOn) || doc.projectId !== c.projectId) throw changed();
  const key = (l: { accountId: string; partyId?: string | null; projectId?: string | null; debitPaise?: number; creditPaise?: number }) =>
    [l.accountId, l.partyId ?? '', l.projectId ?? '', l.debitPaise ?? 0, l.creditPaise ?? 0].join('|');
  const made = (await journalLinesOf(tx, c, reversal)).map(key).sort();
  const now = lines.map(key).sort();
  if (made.length !== now.length || made.some((k, i) => k !== now[i])) throw changed();
}

/** The pair a journal voucher belongs to, with both statuses; null for any other voucher. */
async function wipPairOf(tx: Tx, voucherId: string) {
  const [row] = await tx
    .select({ voucherId: wipWorksheets.voucherId, reversalVoucherId: wipWorksheets.reversalVoucherId })
    .from(wipWorksheets)
    .where(or(eq(wipWorksheets.voucherId, voucherId), eq(wipWorksheets.reversalVoucherId, voucherId)));
  if (!row?.voucherId || !row.reversalVoucherId) return null;
  const vs = await tx.select({ id: vouchers.id, status: vouchers.status }).from(vouchers).where(inArray(vouchers.id, [row.voucherId, row.reversalVoucherId]));
  return {
    isReversal: row.reversalVoucherId === voucherId,
    mainId: row.voucherId,
    reversalId: row.reversalVoucherId,
    mainStatus: vs.find((v) => v.id === row.voucherId)!.status,
    reversalStatus: vs.find((v) => v.id === row.reversalVoucherId)!.status,
  };
}

/**
 * Review N-1: the 1 April reversal goes with its cancelled 31 March journal. Its row is locked
 * and read again here: a reversal that posted meanwhile is cancelled through `transition`, so
 * it is reversed; one that never posted is cancelled as a discard.
 */
async function cancelReversal(tx: Tx, reversalId: string, actor: Actor) {
  const comment = 'Its 31 March journal was cancelled';
  if ((await lockVoucher(tx, reversalId)) === 'posted') await transition(tx, 'voucher', reversalId, 'cancel', actor, comment);
  else await cancelUnposted(tx, reversalId, actor, comment);
}

registerVoucherGuard({
  /**
   * Review N-1: every step on a 1 April reversal locks its 31 March journal first. A step on the
   * journal locks the journal, then (on cancel or discard) the reversal, so the pair is always
   * locked in the same order: an approve of the reversal and a cancel of the journal queue one
   * behind the other and cannot deadlock or split the pair.
   */
  async lockBefore(tx, voucherId) {
    const [row] = await tx.select({ mainId: wipWorksheets.voucherId }).from(wipWorksheets).where(eq(wipWorksheets.reversalVoucherId, voucherId));
    if (row?.mainId) await lockVoucher(tx, row.mainId);
  },
  async beforeSubmit(tx, doc, lines) {
    if (doc.type === 'journal') await assertWipJournalAsMade(tx, doc, lines);
  },
  async beforeApprove(tx, doc, lines) {
    if (doc.type !== 'journal') return;
    await assertWipJournalAsMade(tx, doc, lines);
    // Review I-4: the 1 April reversal posts only after its 31 March journal.
    const pair = await wipPairOf(tx, doc.id);
    // Review N-1: the journal's row is locked (already, by lockBefore) and its status read under the lock.
    if (pair?.isReversal && (await lockVoucher(tx, pair.mainId)) !== 'posted') throw refuse('WIP_MAIN_FIRST', 422);
  },
  async beforeCancel(tx, doc) {
    if (doc.type !== 'journal') return;
    const pair = await wipPairOf(tx, doc.id);
    if (pair?.isReversal && pair.mainStatus === 'posted') throw refuse('WIP_PAIR_POSTED', 409);
  },
  async onCancelled(tx, doc, actor) {
    if (doc.type !== 'journal') return;
    const pair = await wipPairOf(tx, doc.id);
    if (!pair) return;
    if (!pair.isReversal) {
      // The 31 March journal is gone: its reversal goes with it (reversed too if it had posted).
      await cancelReversal(tx, pair.reversalId, actor);
      return;
    }
    if (pair.mainStatus === 'posted') throw refuse('WIP_PAIR_POSTED', 409);
    await cancelUnposted(tx, pair.mainId, actor, 'Its 1 April reversal was discarded');
  },
});

const params = z.object({ fy: z.string(), bookingId: z.string().uuid() });
const query = z.object({ toFinishPaise: z.coerce.number().int().min(0).optional() });

function checkFy(fy: string): string {
  try {
    fyRange(fy);
  } catch {
    throw new DomainError('VALIDATION', 422, 'Choose a financial year such as 26-27');
  }
  return fy;
}

export async function wipRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/wip/:fy/:bookingId', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req) => {
    const { fy, bookingId } = params.parse(req.params);
    const { toFinishPaise } = query.parse(req.query);
    return wipWorksheet(app.db, checkFy(fy), bookingId, toFinishPaise);
  });

  app.post('/api/wip/:fy/:bookingId/journal', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { fy, bookingId } = params.parse(req.params);
    const { toFinishPaise } = wipEstimateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    checkFy(fy);
    const s = await app.db.transaction((tx) => makeWipJournal(tx, fy, bookingId, toFinishPaise, actor, audit));
    return reply.code(201).send(s);
  });
}

