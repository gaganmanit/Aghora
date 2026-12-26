import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  COMMISSION_EXPENSE_ACCOUNT,
  COMMISSION_PAYABLE_ACCOUNT,
  COMMISSION_PREFIX,
  COMMISSION_STATUSES,
  commissionPaySchema,
  ERROR_MESSAGES,
  formatINR,
  roundDiv,
  TDS_PAYABLE_ACCOUNT,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, reverseEntry, type Actor } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, channelPartners, commissions, units } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import type { VoucherLineRow } from '../db/schema/vouchers.js';
import { createVoucher, registerVoucherGuard, type VoucherDoc } from '../vouchers/service.js';
import { assertChecker, partnerMakers } from './partners.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ status: z.enum(COMMISSION_STATUSES).optional(), channelPartnerId: z.string().uuid().optional() });
const approveBody = z.object({ date: z.string().optional() }).strict();

/** 422 BAD_ACCOUNT unless the account is an active cash or bank ledger. */
export async function assertCashBank(db: DbOrTx, accountId: string): Promise<void> {
  const [a] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!a || !a.isCashBank || a.isGroup || !a.active) throw new DomainError('BAD_ACCOUNT', 422, 'Choose an active cash or bank account');
}

/**
 * Commission on a booking for its channel partner: the partner's rate or setting
 * `sales.commission_bps` on the agreement value, less TDS at `sales.commission_tds_bps`.
 * Accrued at pre-booking; eligible once the agreement is executed.
 */
export async function accrueCommission(tx: Tx, b: { id: string; channelPartnerId: string; agreementValuePaise: number; eligible: boolean }): Promise<void> {
  const [partner] = await tx.select({ commissionBps: channelPartners.commissionBps }).from(channelPartners).where(eq(channelPartners.id, b.channelPartnerId));
  const bps = partner?.commissionBps ?? (await getSetting<number>(tx, 'sales.commission_bps'));
  const tdsBps = await getSetting<number>(tx, 'sales.commission_tds_bps');
  const amountPaise = roundDiv(BigInt(b.agreementValuePaise) * BigInt(bps), 10000n);
  const tdsPaise = roundDiv(BigInt(amountPaise) * BigInt(tdsBps), 10000n);
  await tx.insert(commissions).values({
    bookingId: b.id,
    channelPartnerId: b.channelPartnerId,
    basePaise: b.agreementValuePaise,
    bps,
    amountPaise,
    tdsBps,
    tdsPaise,
    netPaise: amountPaise - tdsPaise,
    status: b.eligible ? 'eligible' : 'accrued',
  });
}

/**
 * The partner's party (vendor type), made from the KYC details on first use and kept in step
 * with them: the deductee of the TDS and the payee of the commission in the ledger.
 */
export async function partnerParty(tx: Tx, partnerId: string): Promise<string> {
  const [p] = await tx.select().from(channelPartners).where(eq(channelPartners.id, partnerId)).for('update');
  if (!p) throw notFound('Channel partner');
  const details = {
    name: p.firmName ?? p.name,
    pan: p.pan,
    gstin: p.gstin,
    stateCode: p.gstin ? p.gstin.slice(0, 2) : null,
    phone: p.phone,
    address: p.address,
    bank: p.bank,
    tradeName: p.firmName ? p.name : null,
  };
  if (p.partyId) {
    await tx.update(parties).set(details).where(eq(parties.id, p.partyId));
    return p.partyId;
  }
  const [row] = await tx.insert(parties).values({ type: 'vendor', ...details }).returning({ id: parties.id });
  await tx.update(channelPartners).set({ partyId: row!.id }).where(eq(channelPartners.id, partnerId));
  return row!.id;
}

/**
 * The payment voucher raised for a commission must pay exactly its net amount: Dr 2400 (the
 * partner) and Cr cash or bank. Checked at submit and approval, as the draft can be edited.
 */
async function assertCommissionVoucher(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]): Promise<void> {
  const [c] = await tx.select().from(commissions).where(eq(commissions.voucherId, doc.id));
  if (!c) return;
  await assertSignedCopyOnRecord(tx, c.bookingId);
  const [partner] = await tx.select({ name: channelPartners.name, partyId: channelPartners.partyId }).from(channelPartners).where(eq(channelPartners.id, c.channelPartnerId));
  const payable = (await systemAccount(tx, COMMISSION_PAYABLE_ACCOUNT)).id;
  const debits = lines.filter((l) => l.debitPaise > 0);
  const credits = lines.filter((l) => l.creditPaise > 0);
  const cashBank = credits.length > 0 ? await tx.select({ id: accounts.id }).from(accounts).where(and(inArray(accounts.id, credits.map((l) => l.accountId)), eq(accounts.isCashBank, true))) : [];
  const ok =
    debits.length === 1 &&
    debits[0]!.accountId === payable &&
    debits[0]!.debitPaise === c.netPaise &&
    (debits[0]!.partyId ?? null) === (partner!.partyId ?? null) &&
    credits.every((l) => cashBank.some((a) => a.id === l.accountId)) &&
    credits.reduce((s, l) => s + l.creditPaise, 0) === c.netPaise;
  if (!ok) {
    throw new DomainError('COMMISSION_VOUCHER_CHANGED', 422, `This voucher pays ${partner!.name}'s commission: it must debit 2400 with exactly ${formatINR(c.netPaise)} and credit cash or bank. Discard it and pay from the commission ledger again.`);
  }
}

registerVoucherGuard({ beforeSubmit: assertCommissionVoucher, beforeApprove: assertCommissionVoucher });

/**
 * A booking whose last signed copy was withdrawn is back to waiting (pre_booking). Its
 * approved commission keeps its journal, but no money goes out until a signed copy is on
 * record again (Pass 7, 2.1).
 */
async function assertSignedCopyOnRecord(tx: Tx, bookingId: string): Promise<void> {
  const [b] = await tx.select({ stage: bookings.stage }).from(bookings).where(eq(bookings.id, bookingId));
  if (b?.stage === 'pre_booking') throw new DomainError('SIGNED_COPY_REQUIRED', 409, ERROR_MESSAGES.SIGNED_COPY_REQUIRED);
}

/**
 * The booking's last signed copy is withdrawn (Pass 7, 2.1). The caller holds the booking lock.
 * A payment voucher in progress refuses the withdrawal; an eligible commission goes back to
 * accrued; an approved one stays approved, journal and all. A paid one is never reversed here.
 * Returns the paid commission, if any, so the caller can flag it.
 */
export async function undoEligibility(tx: Tx, bookingId: string): Promise<{ netPaise: number; partnerName: string } | null> {
  const c = await lockedCommission(tx, eq(commissions.bookingId, bookingId));
  if (!c) return null;
  if (c.status === 'approved' && c.voucherId) throw new DomainError('COMMISSION_PAYMENT_PENDING', 409, ERROR_MESSAGES.COMMISSION_PAYMENT_PENDING);
  if (c.status === 'eligible') await tx.update(commissions).set({ status: 'accrued', updatedAt: new Date() }).where(eq(commissions.id, c.id));
  if (c.status !== 'paid') return null;
  const [partner] = await tx.select({ name: channelPartners.name }).from(channelPartners).where(eq(channelPartners.id, c.channelPartnerId));
  return { netPaise: c.netPaise, partnerName: partner!.name };
}

/** The agreement is executed: an accrued commission becomes eligible for approval. */
export async function makeEligible(tx: Tx, bookingId: string): Promise<void> {
  await tx.update(commissions).set({ status: 'eligible', updatedAt: new Date() }).where(and(eq(commissions.bookingId, bookingId), eq(commissions.status, 'accrued')));
}

/**
 * The booking is cancelled: commission not yet booked is cancelled; approved but unpaid
 * commission is reversed in the ledger and cancelled. Paid commission stays (recover it by voucher).
 * Returns the reversal entry number, if one was posted.
 */
export async function cancelCommission(tx: Tx, bookingId: string, actor: Actor, reason: string): Promise<string | null> {
  const c = await lockedCommission(tx, eq(commissions.bookingId, bookingId));
  if (!c || c.status === 'cancelled' || c.status === 'paid') return null;
  if (c.status === 'approved' && c.voucherId) {
    throw new DomainError('COMMISSION_PAYMENT_PENDING', 409, 'A commission payment voucher is in progress; discard it before cancelling the booking');
  }
  let reversal: string | null = null;
  if (c.status === 'approved' && c.journalEntryId) {
    reversal = (await reverseEntry(tx, c.journalEntryId, { date: todayIst(), reason: `Booking cancelled: ${reason}` }, actor)).entryNo;
  }
  await tx.update(commissions).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(commissions.id, c.id));
  return reversal;
}

// Voucher posting and reversal can happen between two visits to the ledger.
// Read the same effective settlement in every view. GETs must never change
// the commission or clear the only reference to a cancelled payment.
const released = sql`${commissions.status} in ('approved', 'paid') and ${vouchers.status} = 'cancelled'`;
export const settlement = {
  status: sql<typeof commissions.$inferSelect.status>`case
    when ${commissions.status} = 'approved' and ${vouchers.status} = 'posted' then 'paid'
    when ${released} then 'approved'
    else ${commissions.status} end`,
  voucherId: sql<string | null>`case when ${released} then null else ${commissions.voucherId} end`,
  cancelledVoucherId: sql<string | null>`case when ${released} then ${commissions.voucherId} end`,
};

/** Only a payment or cancellation may settle its own locked commission. */
async function lockedCommission(tx: Tx, where: SQL) {
  const [current] = await tx.select().from(commissions).where(where).for('update');
  if (!current) return;
  if (!current.voucherId) return { ...current, cancelledVoucherId: null };
  const [effective] = await tx.select(settlement).from(commissions)
    .leftJoin(vouchers, eq(vouchers.id, commissions.voucherId)).where(eq(commissions.id, current.id));
  if (!effective) throw notFound('Commission');
  if (current.status === effective.status && current.voucherId === effective.voucherId) return { ...current, ...effective };
  const [updated] = await tx.update(commissions)
    .set({ status: effective.status, voucherId: effective.voucherId, updatedAt: new Date() })
    .where(eq(commissions.id, current.id)).returning();
  return updated && { ...updated, cancelledVoucherId: effective.cancelledVoucherId };
}

/** Commission ledger rows with booking, client, project and payment voucher. */
export async function listCommissions(db: DbOrTx, f: z.infer<typeof listQuery>) {
  return db
    .select({
      id: commissions.id,
      bookingId: commissions.bookingId,
      bookingNo: bookings.bookingNo,
      bookingStage: bookings.stage,
      projectId: bookings.projectId,
      projectCode: projects.code,
      unitNo: units.unitNo,
      clientName: parties.name,
      channelPartnerId: commissions.channelPartnerId,
      partnerName: channelPartners.name,
      partnerKyc: channelPartners.status,
      basePaise: commissions.basePaise,
      bps: commissions.bps,
      amountPaise: commissions.amountPaise,
      tdsBps: commissions.tdsBps,
      tdsPaise: commissions.tdsPaise,
      netPaise: commissions.netPaise,
      ...settlement,
      entryNo: commissions.entryNo,
      journalEntryId: commissions.journalEntryId,
      approvedAt: commissions.approvedAt,
      voucherNo: sql<string | null>`case when ${released} then null else ${vouchers.docNo} end`,
      voucherStatus: sql<typeof vouchers.$inferSelect.status | null>`case when ${released} then null else ${vouchers.status} end`,
      createdAt: commissions.createdAt,
    })
    .from(commissions)
    .innerJoin(bookings, eq(bookings.id, commissions.bookingId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .innerJoin(channelPartners, eq(channelPartners.id, commissions.channelPartnerId))
    .leftJoin(units, eq(units.id, bookings.unitId))
    .leftJoin(vouchers, eq(vouchers.id, commissions.voucherId))
    .where(and(f.status ? eq(settlement.status, f.status) : undefined, f.channelPartnerId ? eq(commissions.channelPartnerId, f.channelPartnerId) : undefined))
    .orderBy(desc(commissions.createdAt));
}

/**
 * Channel partner commission: the office reads the ledger; an owner or manager approves an
 * eligible commission (partner KYC verified), which posts Dr 5710 brokerage (the booking's
 * project), Cr 2400 commission payable (net) and Cr 2140 TDS payable; the accountant then
 * raises the payment voucher (Dr 2400, Cr bank) that pays it once released.
 */
export async function commissionRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/commissions', { preHandler: officeOnly(app) }, async (req) => listCommissions(app.db, listQuery.parse(req.query)));

  app.post('/api/commissions/:id/approve', { preHandler: [app.authenticate, requirePermission('bookings.approve')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = approveBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [c] = await tx.select().from(commissions).where(eq(commissions.id, id)).for('update');
      if (!c) throw notFound('Commission');
      if (c.status !== 'eligible') {
        throw new DomainError('NOT_ELIGIBLE', 409, c.status === 'accrued' ? 'Commission becomes eligible once the booking agreement is executed' : `This commission is already ${c.status}`);
      }
      const [partner] = await tx.select().from(channelPartners).where(eq(channelPartners.id, c.channelPartnerId));
      if (partner!.status !== 'posted') throw new DomainError('KYC_PENDING', 422, `${partner!.name}'s KYC is not verified yet`);
      const [b] = await tx.select({ bookingNo: bookings.bookingNo, projectId: bookings.projectId, createdBy: bookings.createdBy }).from(bookings).where(eq(bookings.id, c.bookingId));
      // Maker-checker: whoever entered the partner (or its terms) or the booking does not approve the payout.
      const makers = await partnerMakers(tx, c.channelPartnerId);
      makers.add(b!.createdBy);
      await assertChecker(tx, makers, actor, 'Someone other than the person who entered this partner or booking approves the commission');
      // The partner is the deductee of the TDS (194H) and the payee on 2400.
      const partyId = await partnerParty(tx, c.channelPartnerId);
      const lines = [
        { accountId: (await systemAccount(tx, COMMISSION_EXPENSE_ACCOUNT)).id, projectId: b!.projectId, debitPaise: c.amountPaise },
        { accountId: (await systemAccount(tx, COMMISSION_PAYABLE_ACCOUNT)).id, partyId, creditPaise: c.netPaise },
        ...(c.tdsPaise > 0 ? [{ accountId: (await systemAccount(tx, TDS_PAYABLE_ACCOUNT)).id, partyId, creditPaise: c.tdsPaise }] : []),
      ];
      const posted = await postEntry(
        tx,
        { date: body.date ?? todayIst(), narration: `Commission to ${partner!.name} on booking ${b!.bookingNo}`, sourceType: 'commission', sourceId: c.id, prefix: COMMISSION_PREFIX, lines },
        actor,
      );
      await tx
        .update(commissions)
        .set({ status: 'approved', journalEntryId: posted.entryId, entryNo: posted.entryNo, approvedAt: new Date(), approvedBy: actor.id, updatedAt: new Date() })
        .where(eq(commissions.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'approve', entity: 'commissions', entityId: id, before: { status: c.status }, after: { status: 'approved', entryNo: posted.entryNo } });
      return (await listCommissions(tx, {})).find((r) => r.id === id)!;
    });
  });

  app.post('/api/commissions/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = commissionPaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const c = await lockedCommission(tx, eq(commissions.id, id));
      if (!c) throw notFound('Commission');
      if (c.status !== 'approved') throw new DomainError('NOT_APPROVED', 409, c.status === 'paid' ? 'This commission is paid' : 'Approve the commission before paying it');
      if (c.voucherId) throw new DomainError('PAYMENT_IN_PROGRESS', 409, 'A payment voucher for this commission already exists');
      await assertSignedCopyOnRecord(tx, c.bookingId);
      const [b] = await tx.select({ bookingNo: bookings.bookingNo, projectId: bookings.projectId, stage: bookings.stage })
        .from(bookings).where(eq(bookings.id, c.bookingId));
      if (!b) throw notFound('Booking');
      const { expected } = body;
      const reviewed = expected
        ? expected.operatorId === actor.id && expected.bookingId === c.bookingId && expected.bookingStage === b.stage
          && expected.netPaise === c.netPaise && expected.cancelledVoucherId === c.cancelledVoucherId
        : b.stage !== 'cancelled';
      if (!reviewed) {
        throw conflict('COMMISSION_CHANGED');
      }
      await assertCashBank(tx, body.cashBankAccountId);
      const [partner] = await tx.select({ name: channelPartners.name, partyId: channelPartners.partyId }).from(channelPartners).where(eq(channelPartners.id, c.channelPartnerId));
      const v = await createVoucher(
        tx,
        {
          type: 'payment',
          date: body.date,
          narration: `Commission to ${partner!.name} on booking ${b.bookingNo} (net of TDS)`,
          projectId: b.projectId,
          lines: [
            { accountId: (await systemAccount(tx, COMMISSION_PAYABLE_ACCOUNT)).id, partyId: partner!.partyId, debitPaise: c.netPaise },
            { accountId: body.cashBankAccountId, creditPaise: c.netPaise },
          ],
        },
        actor,
        audit,
      );
      await tx.update(commissions).set({ voucherId: v.id, updatedAt: new Date() }).where(eq(commissions.id, id));
      return { commissionId: id, voucherId: v.id };
    });
    return reply.status(201).send(out);
  });
}

/** Approved-unpaid (net) and eligible commission totals, for the sales summary. */
export async function commissionTotals(db: DbOrTx) {
  const effectiveStatus = settlement.status;
  const rows = await db
    .select({
      status: effectiveStatus,
      amount: sql<number>`sum(${commissions.amountPaise})::bigint`.mapWith(Number),
      net: sql<number>`sum(${commissions.netPaise})::bigint`.mapWith(Number),
    })
    .from(commissions)
    .leftJoin(vouchers, eq(vouchers.id, commissions.voucherId))
    .where(inArray(commissions.status, ['accrued', 'eligible', 'approved', 'paid']))
    .groupBy(effectiveStatus);
  const of = (s: string) => rows.find((r) => r.status === s);
  return {
    accruedPaise: of('accrued')?.amount ?? 0,
    eligiblePaise: of('eligible')?.amount ?? 0,
    payablePaise: of('approved')?.net ?? 0,
    paidPaise: of('paid')?.net ?? 0,
  };
}
