import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CONTRACTOR_ADVANCES_ACCOUNT, ERROR_MESSAGES, OPENING_ADVANCE_DEFAULT_RECOVERY_BPS, openingAdvanceApplySchema, payablePaySchema, voucherCreateSchema, type OpeningAdvanceApply, type PayablePay } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { rupeesText } from '../alerts/text.js';
import { docNotFound, withPeople } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines, openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { workOrderOpeningAdvances, workOrders } from '../db/schema/contracts.js';
import { appliedByRow, openingApplied } from './openingApplied.js';
import { advanceRecovered } from './work-orders.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { cashWarningsFor } from '../vouchers/cashLimits.js';
import { createVoucher, registerVoucherGuard, type VoucherDoc } from '../vouchers/service.js';
import type { VoucherLineRow } from '../db/schema/vouchers.js';
import { actorAndAudit, type AuditInfo } from './common.js';

const idParams = z.object({ id: z.string().uuid() });
const linkBody = z.object({ workOrderId: z.string().uuid() }).strict();
const applyParams = z.object({ id: z.string().uuid(), applyId: z.string().uuid() });

/** The agreed advance of a work order: what is paid, what waits for approval, and what Pay advance would pay now. */
export interface AdvancePayable {
  agreedPaise: number;
  paidPaise: number;
  waitingPaise: number;
  payNowPaise: number;
  /** The contractor's advances on the site not made by any order's Pay advance (a warning). */
  unlinkedPaise: number;
}

interface AdvanceOrder {
  id: string;
  docNo: string | null;
  status: string;
  contractorId: string;
  projectId: string;
  advancePaise: number;
  advanceRecoveryBps?: number;
}

async function loadOrder(db: DbOrTx, id: string, lock = false): Promise<AdvanceOrder> {
  const q = db
    .select({ id: workOrders.id, docNo: workOrders.docNo, status: workOrders.status, contractorId: workOrders.contractorId, projectId: workOrders.projectId, advancePaise: workOrders.advancePaise, advanceRecoveryBps: workOrders.advanceRecoveryBps })
    .from(workOrders)
    .where(eq(workOrders.id, id));
  const [wo] = lock ? await q.for('update') : await q;
  if (!wo) throw docNotFound();
  return wo;
}

/**
 * Pass 9, 3.4: what of the order's agreed advance is paid and what can be paid now.
 * - Paid (review I-1): per order. The net Dr 1140 of posted payment vouchers linked to this order
 *   (`payable_kind = 'work_order_advance'`, `payable_id` = the order), less their reversals: a
 *   cancelled advance nets out, because its reversal keeps the voucher as its source. Another
 *   order's advance, a running bill's recovery or a hand journal on 1140 never changes it.
 * - Waiting: Dr 1140 on payment vouchers made with Pay advance on this order, not yet approved.
 * - Pay now: agreed less paid less waiting, never below 0.
 * - Not linked: the contractor's advances (1140) on the order's site that no work order's Pay
 *   advance made (older payments, hand entries), net, before running-bill recoveries. Shown as a
 *   warning so an advance paid the old way is not paid twice; it does not change Pay now.
 */
export async function advancePayable(db: DbOrTx, wo: AdvanceOrder): Promise<AdvancePayable> {
  const advances = await systemAccount(db, CONTRACTOR_ADVANCES_ACCOUNT);
  const net = sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text`;
  const linkedTo = (orderId?: string) =>
    sql`${journalEntries.sourceType} = 'payment_voucher' and ${journalEntries.sourceId} in (
      select v.id from vouchers v where v.payable_kind = 'work_order_advance'${orderId ? sql` and v.payable_id = ${orderId}` : sql``})`;
  const [paid] = await db
    .select({ v: net })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.accountId, advances.id), eq(journalLines.partyId, wo.contractorId), linkedTo(wo.id)));
  const [unlinked] = await db
    .select({ v: net })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.accountId, advances.id), eq(journalLines.partyId, wo.contractorId), eq(journalLines.projectId, wo.projectId), ne(journalEntries.sourceType, 'ra_bill'), sql`not (${linkedTo()})`));
  const [waiting] = await db
    .select({ v: sql<string>`coalesce(sum(${voucherLines.debitPaise} - ${voucherLines.creditPaise}), 0)::text` })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .where(
      and(
        eq(vouchers.payableKind, 'work_order_advance'),
        eq(vouchers.payableId, wo.id),
        inArray(vouchers.status, ['draft', 'submitted', 'verified']),
        eq(voucherLines.accountId, advances.id),
      ),
    );
  // Pass 12, 4.3: an opening advance applied to this order counts as agreed and paid on it; one
  // applied to any order of the contractor on this site no longer counts as not linked.
  const { appliedPaise } = await openingApplied(db, wo.id);
  const [onSite] = await db
    .select({ v: sql<string>`coalesce(sum(${workOrderOpeningAdvances.amountPaise}), 0)::text` })
    .from(workOrderOpeningAdvances)
    .innerJoin(openingBalanceRows, eq(openingBalanceRows.id, workOrderOpeningAdvances.openingRowId))
    .where(and(eq(openingBalanceRows.partyId, wo.contractorId), eq(openingBalanceRows.projectId, wo.projectId)));
  const paidPaise = Math.max(0, Number(paid?.v ?? 0)) + appliedPaise;
  const waitingPaise = Math.max(0, Number(waiting?.v ?? 0));
  const agreedPaise = wo.advancePaise + appliedPaise;
  return {
    agreedPaise,
    paidPaise,
    waitingPaise,
    payNowPaise: Math.max(0, agreedPaise - paidPaise - waitingPaise),
    unlinkedPaise: Math.max(0, Number(unlinked?.v ?? 0) - Number(onSite?.v ?? 0)),
  };
}

// --- Pass 12, 4.3: an opening contractor advance applied to a work order --------------------------

/** An advance to the contractor in the posted opening, with what is applied to orders and what is left. */
export interface OpeningAdvanceRow {
  openingRowId: string;
  openingNo: string | null;
  asOf: string;
  projectId: string | null;
  amountPaise: number;
  appliedPaise: number;
  leftPaise: number;
}

/**
 * The rows of the posted opening that are advances paid (1140) to `contractorId`, on `projectId` or
 * on no project, each with what is left: the row's amount less what is applied to any work order.
 */
export async function openingAdvancesOf(db: DbOrTx, contractorId: string, projectId: string): Promise<OpeningAdvanceRow[]> {
  const advances = await systemAccount(db, CONTRACTOR_ADVANCES_ACCOUNT);
  const rows = await db
    .select({ id: openingBalanceRows.id, docNo: openingBalances.docNo, asOf: openingBalances.asOf, projectId: openingBalanceRows.projectId, amount: sql<number>`(${openingBalanceRows.debitPaise} - ${openingBalanceRows.creditPaise})`.mapWith(Number) })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .where(
      and(
        eq(openingBalances.status, 'posted'),
        eq(openingBalanceRows.partyId, contractorId),
        sql`(${openingBalanceRows.projectId} is null or ${openingBalanceRows.projectId} = ${projectId})`,
        sql`((${openingBalanceRows.section} = 'party_dues' and ${openingBalanceRows.ref}->>'kind' = 'advance_paid') or ${openingBalanceRows.accountId} = ${advances.id})`,
        sql`${openingBalanceRows.debitPaise} > ${openingBalanceRows.creditPaise}`,
      ),
    )
    .orderBy(asc(openingBalanceRows.lineNo));
  const applied = await appliedByRow(db, rows.map((r) => r.id));
  return rows.map((r) => {
    const a = applied.get(r.id) ?? 0;
    return { openingRowId: r.id, openingNo: r.docNo, asOf: r.asOf, projectId: r.projectId, amountPaise: r.amount, appliedPaise: a, leftPaise: Math.max(0, r.amount - a) };
  });
}

/**
 * Applies part or all of an opening advance to an issued work order (owner or accountant). The order
 * and the opening row are locked; the row must be an advance of the order's contractor in the posted
 * opening, on the order's site or none (ADVANCE_LINK_NOT_ADVANCE), and the amount not above what is
 * left (OPENING_ADVANCE_MORE_THAN_LEFT). The voucher, the opening and its entry are not changed.
 */
export async function applyOpeningAdvance(tx: Tx, woId: string, input: OpeningAdvanceApply, actor: Actor, audit: AuditInfo = {}) {
  const wo = await loadOrder(tx, woId, true);
  if (wo.status !== 'posted') throw new DomainError('ADVANCE_NOT_ISSUED', 409, ERROR_MESSAGES.ADVANCE_NOT_ISSUED);
  const [locked] = await tx.select({ id: openingBalanceRows.id }).from(openingBalanceRows).where(eq(openingBalanceRows.id, input.openingRowId)).for('update');
  const row = locked ? (await openingAdvancesOf(tx, wo.contractorId, wo.projectId)).find((r) => r.openingRowId === locked.id) : undefined;
  if (!row) throw new DomainError('ADVANCE_LINK_NOT_ADVANCE', 422, ERROR_MESSAGES.ADVANCE_LINK_NOT_ADVANCE);
  if (input.amountPaise > row.leftPaise) throw new DomainError('OPENING_ADVANCE_MORE_THAN_LEFT', 422, ERROR_MESSAGES.OPENING_ADVANCE_MORE_THAN_LEFT(rupeesText(row.leftPaise)));
  const recoveryBps = input.recoveryBps ?? (wo.advanceRecoveryBps ? wo.advanceRecoveryBps : OPENING_ADVANCE_DEFAULT_RECOVERY_BPS);
  const [made] = await tx.insert(workOrderOpeningAdvances).values({ workOrderId: wo.id, openingRowId: row.openingRowId, amountPaise: input.amountPaise, recoveryBps, appliedBy: actor.id }).returning();
  await writeAudit(tx, { actor, ...audit, action: 'apply_opening_advance', entity: 'work_orders', entityId: wo.id, after: { ...made, workOrderNo: wo.docNo, openingNo: row.openingNo } });
  return { applied: made!, payable: await advancePayable(tx, wo) };
}

/**
 * Takes an applied opening advance off the order (owner), only while none of it is recovered: the
 * order's recoveries must still fit in what is paid on it without this amount (OPENING_ADVANCE_RECOVERED).
 */
export async function removeOpeningAdvance(tx: Tx, woId: string, applyId: string, actor: Actor, audit: AuditInfo = {}) {
  const wo = await loadOrder(tx, woId, true);
  const [a] = await tx.select().from(workOrderOpeningAdvances).where(and(eq(workOrderOpeningAdvances.id, applyId), eq(workOrderOpeningAdvances.workOrderId, wo.id)));
  if (!a) throw docNotFound();
  const due = await advancePayable(tx, wo);
  if ((await advanceRecovered(tx, wo.id)) > due.paidPaise - a.amountPaise) throw new DomainError('OPENING_ADVANCE_RECOVERED', 409, ERROR_MESSAGES.OPENING_ADVANCE_RECOVERED);
  await tx.delete(workOrderOpeningAdvances).where(eq(workOrderOpeningAdvances.id, a.id));
  await writeAudit(tx, { actor, ...audit, action: 'remove_opening_advance', entity: 'work_orders', entityId: wo.id, before: a });
  return advancePayable(tx, wo);
}

/** A posted payment of an advance to the order's contractor on its site that names no work order. */
export interface UnlinkedAdvancePayment {
  voucherId: string;
  docNo: string;
  date: string;
  narration: string;
  amountPaise: number;
}

/**
 * Re-review (the owner's ruling on advances paid the old way): the contractor's posted payment
 * vouchers on the order's site that pay an advance (net Dr 1140) and name no work order. Only a
 * voucher whose every 1140 line is for this contractor on this site is listed: it can be linked.
 */
export async function unlinkedAdvancePayments(db: DbOrTx, wo: AdvanceOrder): Promise<UnlinkedAdvancePayment[]> {
  const advances = await systemAccount(db, CONTRACTOR_ADVANCES_ACCOUNT);
  const rows = await db
    .select({
      voucherId: vouchers.id,
      docNo: vouchers.docNo,
      date: vouchers.date,
      narration: vouchers.narration,
      amount: sql<string>`sum(${journalLines.debitPaise} - ${journalLines.creditPaise})::text`,
    })
    .from(vouchers)
    .innerJoin(journalLines, and(eq(journalLines.entryId, vouchers.journalEntryId), eq(journalLines.accountId, advances.id)))
    .where(and(eq(vouchers.type, 'payment'), eq(vouchers.status, 'posted'), isNull(vouchers.payableKind)))
    .groupBy(vouchers.id, vouchers.docNo, vouchers.date, vouchers.narration)
    .having(
      and(
        sql`bool_and(${journalLines.partyId} is not distinct from ${wo.contractorId}::uuid and ${journalLines.projectId} is not distinct from ${wo.projectId}::uuid)`,
        sql`sum(${journalLines.debitPaise} - ${journalLines.creditPaise}) > 0`,
      ),
    )
    .orderBy(asc(vouchers.date), asc(vouchers.docNo));
  return rows.map((r) => ({ voucherId: r.voucherId, docNo: r.docNo!, date: r.date, narration: r.narration, amountPaise: Number(r.amount) }));
}

/**
 * Re-review: the office links an advance paid the old way to the work order it was paid for
 * (owner or accountant). The order is locked first, as Pay advance does; the payment must be one
 * `unlinkedAdvancePayments` lists, and must fit in what is left of the order's agreed advance. The
 * voucher and its ledger entry are not changed, only the voucher's link; it is audited.
 */
export async function linkAdvancePayment(tx: Tx, voucherId: string, workOrderId: string, actor: Actor, audit: AuditInfo = {}): Promise<AdvancePayable> {
  const wo = await loadOrder(tx, workOrderId, true);
  if (wo.status !== 'posted') throw new DomainError('ADVANCE_NOT_ISSUED', 409, ERROR_MESSAGES.ADVANCE_NOT_ISSUED);
  const [v] = await tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.id, voucherId)).for('update');
  if (!v) throw docNotFound();
  const payment = (await unlinkedAdvancePayments(tx, wo)).find((p) => p.voucherId === v.id);
  if (!payment) throw new DomainError('ADVANCE_LINK_NOT_ADVANCE', 422, ERROR_MESSAGES.ADVANCE_LINK_NOT_ADVANCE);
  const due = await advancePayable(tx, wo);
  const left = Math.max(0, wo.advancePaise - due.paidPaise - due.waitingPaise);
  if (payment.amountPaise > left) throw new DomainError('ADVANCE_LINK_MORE_THAN_AGREED', 422, ERROR_MESSAGES.ADVANCE_LINK_MORE_THAN_AGREED(rupeesText(left)));
  await tx.update(vouchers).set({ payableKind: 'work_order_advance', payableId: wo.id }).where(and(eq(vouchers.id, v.id), isNull(vouchers.payableKind)));
  await writeAudit(tx, {
    actor, ...audit, action: 'link_work_order_advance', entity: 'vouchers', entityId: v.id,
    before: { payableKind: null, payableId: null },
    after: { payableKind: 'work_order_advance', payableId: wo.id, workOrderNo: wo.docNo, amountPaise: payment.amountPaise },
  });
  return advancePayable(tx, wo);
}

/** Re-review: Pay advance refuses while the contractor has advances on the site that name no order. */
function assertNothingUnlinked(due: AdvancePayable): void {
  if (due.unlinkedPaise > 0) throw new DomainError('ADVANCE_UNLINKED', 409, ERROR_MESSAGES.ADVANCE_UNLINKED(rupeesText(due.unlinkedPaise)));
}

/**
 * Pass 9, 3.4: drafts the payment voucher for the order's agreed advance, as Pay does for a bill
 * (Pass 8, 1.2): Dr 1140 Contractor Advances for the contractor and the order's site, Cr the cash
 * or bank account, narration "Advance against {WO no}", linked to the order. The order row is
 * locked first, so a second press waits and then sees the first voucher waiting. No TDS is
 * deducted on the advance (CA to confirm; TDS is deducted on the running bills). 409
 * NOTHING_LEFT_TO_PAY when nothing is left; 422 PAY_MORE_THAN_DUE above what is. Re-review: 409
 * ADVANCE_UNLINKED while the contractor has advances on the site that name no work order, so an
 * advance paid the old way is never offered again in full.
 */
export async function payAdvance(tx: Tx, id: string, input: PayablePay, actor: Actor, audit: AuditInfo = {}) {
  const wo = await loadOrder(tx, id, true);
  if (wo.status !== 'posted') throw new DomainError('ADVANCE_NOT_ISSUED', 409, ERROR_MESSAGES.ADVANCE_NOT_ISSUED);
  const [cash] = await tx.select({ isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.cashBankAccountId));
  if (!cash?.isCashBank) throw new DomainError('PAYMENT_ACCOUNT', 422, ERROR_MESSAGES.WAGE_PAYMENT_ACCOUNT);
  const due = await advancePayable(tx, wo);
  assertNothingUnlinked(due);
  if (due.payNowPaise === 0) throw new DomainError('NOTHING_LEFT_TO_PAY', 409, ERROR_MESSAGES.ADVANCE_NOTHING_LEFT);
  const amount = input.amountPaise ?? due.payNowPaise;
  if (amount > due.payNowPaise) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.ADVANCE_MORE_THAN_DUE(rupeesText(due.payNowPaise)));
  const advances = await systemAccount(tx, CONTRACTOR_ADVANCES_ACCOUNT);
  return createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'payment',
      date: input.date,
      narration: `Advance against ${wo.docNo ?? 'work order'}`,
      projectId: wo.projectId,
      instrumentRef: input.instrumentRef ?? null,
      lines: [
        { accountId: advances.id, partyId: wo.contractorId, projectId: wo.projectId, debitPaise: amount },
        { accountId: input.cashBankAccountId, creditPaise: amount },
      ],
    }),
    actor,
    audit,
    { kind: 'work_order_advance', id: wo.id },
  );
}

/**
 * Review M-1: a voucher made by Pay advance keeps to the agreed advance. When it is sent for
 * approval, and again at approval, its Dr 1140 for the contractor must not be more than the agreed
 * advance less what is paid and less other vouchers waiting on the order (PAY_MORE_THAN_DUE).
 */
async function assertAdvanceWithinAgreed(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]): Promise<void> {
  const [v] = await tx.select({ kind: vouchers.payableKind, id: vouchers.payableId }).from(vouchers).where(eq(vouchers.id, doc.id));
  if (v?.kind !== 'work_order_advance' || !v.id) return;
  const wo = await loadOrder(tx, v.id, true);
  const advances = await systemAccount(tx, CONTRACTOR_ADVANCES_ACCOUNT);
  const own = lines.filter((l) => l.accountId === advances.id && l.partyId === wo.contractorId).reduce((s, l) => s + l.debitPaise - l.creditPaise, 0);
  if (own <= 0) return;
  const due = await advancePayable(tx, wo);
  assertNothingUnlinked(due);
  const ownWaiting = ['draft', 'submitted', 'verified'].includes(doc.status) ? own : 0;
  const limit = Math.max(0, wo.advancePaise - due.paidPaise - (due.waitingPaise - ownWaiting));
  if (own > limit) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.ADVANCE_MORE_THAN_DUE(rupeesText(limit)));
}

registerVoucherGuard({ beforeSubmit: assertAdvanceWithinAgreed, beforeApprove: assertAdvanceWithinAgreed });

/** The office reads it; owner and accountant (vouchers.create) pay it. Never supervisors. */
export async function advancePayRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/work-orders/:id/advance-payable', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return advancePayable(app.db, await loadOrder(app.db, id));
  });

  app.get('/api/work-orders/:id/unlinked-advances', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return unlinkedAdvancePayments(app.db, await loadOrder(app.db, id));
  });

  /** Pass 12, 4.3: the contractor's advances from before the ERP that this order can take (left above 0). */
  app.get('/api/work-orders/:id/opening-advances', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const wo = await loadOrder(app.db, idParams.parse(req.params).id);
    return (await openingAdvancesOf(app.db, wo.contractorId, wo.projectId)).filter((r) => r.leftPaise > 0);
  });

  app.post('/api/work-orders/:id/opening-advance', { preHandler: [app.authenticate, requireRole('owner', 'accountant')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = openingAdvanceApplySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return reply.status(201).send(await app.db.transaction((tx) => applyOpeningAdvance(tx, id, body, actor, audit)));
  });

  app.delete('/api/work-orders/:id/opening-advance/:applyId', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id, applyId } = applyParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction((tx) => removeOpeningAdvance(tx, id, applyId, actor, audit));
  });

  /** Re-review: "Link to work order" on an advance paid the old way (owner and accountant). */
  app.post('/api/vouchers/:id/link-work-order', { preHandler: [app.authenticate, requireRole('owner', 'accountant')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { workOrderId } = linkBody.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction((tx) => linkAdvancePayment(tx, id, workOrderId, actor, audit));
  });

  app.post('/api/work-orders/:id/pay-advance', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = payablePaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => payAdvance(tx, id, body, actor, audit));
    // Group 1's cash limit (Pass 9, 1.2): a warning only, never a refusal.
    return reply.status(201).send({ ...(await withPeople(app.db, voucher)), cashWarnings: await cashWarningsFor(app.db, voucher) });
  });
}
