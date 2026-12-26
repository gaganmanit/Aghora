import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  AUTHORITY_STATUS_LABEL,
  can,
  daysBetween,
  DEFAULT_JV_APPROVALS,
  ERROR_MESSAGES,
  fyOf,
  JV_AGREEMENT_PREFIX,
  JV_ADVANCE_ACCOUNT,
  JV_APPROVAL_KINDS,
  JV_APPROVAL_LABEL,
  JV_DEPOSIT_ACCOUNT,
  JV_SIGNOFF_PREFIX,
  LANDOWNER_TDS_NOTE,
  jvApprovalCreateSchema,
  jvApprovalPatchSchema,
  jvCreateSchema,
  jvPatchSchema,
  trancheInputSchema,
  tranchePaySchema,
  trancheState,
  type JvApprovalKind,
  type JvCreate,
  type TrancheInput,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  hasAttachment,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { approvalActions } from '../db/schema/documents.js';
import { jvAgreements, jvApprovals, jvLandowners, jvTranchePayments, jvTranches } from '../db/schema/jv.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { bookingReceipts, bookings, units } from '../db/schema/sales.js';
import { accounts } from '../db/schema/accounting.js';
import { vouchers, type VoucherLineRow } from '../db/schema/vouchers.js';
import { DomainError, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { assertCashBank } from '../sales/commissions.js';
import { actorAndAudit, areaOut, notFound, officeOnly, type AuditInfo } from '../sales/common.js';
import { createVoucher, registerVoucherGuard, type VoucherDoc } from '../vouchers/service.js';
import { assertPaymentOperator, findPaymentRequest, paymentRequestFields, registerPaymentRequestLookup } from './paymentRequest.js';
import { reraRoutes } from './rera.js';
import './trancheEscalation.js';
import { tranchesBeforeErp } from './beforeErp.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';

const DOC_TYPE = 'jv_approval';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
function approvalExpectation(req: FastifyRequest) {
  const revision = req.headers['if-match'], operator = req.headers['x-expected-operator-id'];
  if (revision === undefined && operator === undefined) return {};
  const operatorId = z.string().uuid().parse(operator).toLowerCase();
  const stamp = ifMatchRevision.parse(revision);
  if (operatorId !== req.user.id.toLowerCase()) throw conflict('JV_OPERATOR_CHANGED');
  return { revision: stamp };
}
async function reviewedApproval(tx: Tx, id: string, req: FastifyRequest, expected: ReturnType<typeof approvalExpectation>, editing = false) {
  const [reference] = await tx.select({ agreementId: jvApprovals.agreementId }).from(jvApprovals).where(eq(jvApprovals.id, id));
  if (!reference) throw docNotFound();
  await lockAgreement(tx, reference.agreementId);
  const [approval] = await tx.select().from(jvApprovals).where(eq(jvApprovals.id, id)).for('update');
  if (!approval) throw docNotFound();
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, req.user.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (current.role === 'supervisor' || (editing && !can(current.role, 'jv.manage'))) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to change this approval.');
  if (revisionChanged(expected.revision, approval.updatedAt)) throw conflict('JV_APPROVAL_CHANGED');
  return { approval, actor: { id: req.user.id, role: current.role } };
}


async function assertProject(db: DbOrTx, projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  const [p] = await db.select({ type: projects.type }).from(projects).where(eq(projects.id, projectId));
  if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (p.type !== 'development') throw new DomainError('NOT_A_DEVELOPMENT', 422, 'A JV parcel links to a development project');
}

async function insertTranches(tx: Tx, agreementId: string, list: readonly TrancheInput[], startAt = 1): Promise<void> {
  if (!list.length) return;
  await tx.insert(jvTranches).values(list.map((t, i) => ({ agreementId, lineNo: startAt + i, name: t.name, kind: t.kind, amountPaise: t.amountPaise, dueDate: t.dueDate ?? null, requires: [...new Set(t.requires)] })));
}

/** Tranches with what is paid (posted vouchers) and in approval, their state on `today` and whether their gate is open. */
async function tranchesOf(db: DbOrTx, agreementIds: string[], today: string) {
  if (!agreementIds.length) return [];
  const rows = await db.select().from(jvTranches).where(inArray(jvTranches.agreementId, agreementIds)).orderBy(asc(jvTranches.agreementId), asc(jvTranches.lineNo));
  const pays = rows.length
    ? await db
        .select({ trancheId: jvTranchePayments.trancheId, amountPaise: jvTranchePayments.amountPaise, voucherId: vouchers.id, voucherNo: vouchers.docNo, status: vouchers.status, date: vouchers.date })
        .from(jvTranchePayments)
        .innerJoin(vouchers, eq(vouchers.id, jvTranchePayments.voucherId))
        .where(inArray(jvTranchePayments.trancheId, rows.map((r) => r.id)))
        .orderBy(asc(vouchers.date))
    : [];
  const signed = await db
    .select({ agreementId: jvApprovals.agreementId, kind: jvApprovals.kind, status: jvApprovals.status })
    .from(jvApprovals)
    .where(inArray(jvApprovals.agreementId, agreementIds));
  // Pass 11, 2.6: a land payment made before the ERP is paid once its opening posts, and in approval until then.
  const before = await tranchesBeforeErp(db, rows.map((r) => r.id));
  return rows.map((t) => {
    const mine = pays.filter((p) => p.trancheId === t.id);
    const old = before.find((b) => b.trancheId === t.id);
    const paidPaise = mine.filter((p) => p.status === 'posted').reduce((s, p) => s + p.amountPaise, 0) + (old?.posted ? old.amountPaise : 0);
    const pendingPaise = mine.filter((p) => ['draft', 'submitted', 'verified'].includes(p.status)).reduce((s, p) => s + p.amountPaise, 0) + (old && !old.posted ? old.amountPaise : 0);
    const blockedBy = (t.requires as JvApprovalKind[]).filter((k) => !signed.some((a) => a.agreementId === t.agreementId && a.kind === k && a.status === 'posted'));
    return {
      ...t,
      paidPaise,
      pendingPaise,
      payments: mine,
      /** Pass 11, 2.6: the payment made before the ERP, from the opening (null when none). */
      beforeErp: old ? { amountPaise: old.amountPaise, paidOn: old.paidOn, reference: old.reference, openingNo: old.openingNo, posted: old.posted } : null,
      state: trancheState({ dueDate: t.dueDate, amountPaise: t.amountPaise, paidPaise }, today),
      /** Approvals still to be signed off before a payout. */
      blockedBy,
    };
  });
}

/** Checklist rows with expiry flags (expiring within setting `jv.expiry_alert_days`). */
async function approvalsOf(db: DbOrTx, agreementIds: string[], today: string) {
  if (!agreementIds.length) return [];
  const alertDays = await getSetting<number>(db, 'jv.expiry_alert_days');
  const rows = await db
    .select({
      id: jvApprovals.id,
      agreementId: jvApprovals.agreementId,
      kind: jvApprovals.kind,
      label: jvApprovals.label,
      authorityStatus: jvApprovals.authorityStatus,
      authority: jvApprovals.authority,
      refNo: jvApprovals.refNo,
      appliedOn: jvApprovals.appliedOn,
      grantedOn: jvApprovals.grantedOn,
      validUntil: jvApprovals.validUntil,
      notes: jvApprovals.notes,
      status: jvApprovals.status,
      docNo: jvApprovals.docNo,
      updatedAt: jvApprovals.updatedAt,
      fileCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'jv_approval' and a.doc_id = "jv_approvals"."id")`,
    })
    .from(jvApprovals)
    .where(inArray(jvApprovals.agreementId, agreementIds))
    .orderBy(asc(jvApprovals.createdAt), asc(jvApprovals.label));
  // The checklist in the order a parcel is cleared (title first, building permission last); extras after.
  const rank = (k: string) => (JV_APPROVAL_KINDS as readonly string[]).indexOf(k);
  rows.sort((a, b) => rank(a.kind) - rank(b.kind));
  return rows.map((r) => {
    const daysLeft = r.validUntil ? daysBetween(today, r.validUntil) : null;
    return { ...r, daysLeft, expired: daysLeft !== null && daysLeft < 0, expiring: daysLeft !== null && daysLeft >= 0 && daysLeft <= alertDays };
  });
}

const agreementColumns = {
  id: jvAgreements.id,
  code: jvAgreements.code,
  name: jvAgreements.name,
  village: jvAgreements.village,
  tehsil: jvAgreements.tehsil,
  district: jvAgreements.district,
  khasraNos: jvAgreements.khasraNos,
  areaSqft: jvAgreements.areaSqft,
  shareModel: jvAgreements.shareModel,
  ownerShareBps: jvAgreements.ownerShareBps,
  depositPaise: jvAgreements.depositPaise,
  advancePaise: jvAgreements.advancePaise,
  agreementDate: jvAgreements.agreementDate,
  status: jvAgreements.status,
  projectId: jvAgreements.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  notes: jvAgreements.notes,
  createdBy: jvAgreements.createdBy,
  createdAt: jvAgreements.createdAt,
  updatedAt: jvAgreements.updatedAt,
};

/** Parcels with roll-ups: scheduled / paid money, tranche flags and approval progress. */
export async function listAgreements(db: DbOrTx, today = todayIst()) {
  const rows = await db.select(agreementColumns).from(jvAgreements).leftJoin(projects, eq(projects.id, jvAgreements.projectId)).orderBy(desc(jvAgreements.createdAt));
  const ids = rows.map((r) => r.id);
  const tranches = await tranchesOf(db, ids, today);
  const approvals = await approvalsOf(db, ids, today);
  const owners = ids.length ? await db.select({ agreementId: jvLandowners.agreementId, name: jvLandowners.name }).from(jvLandowners).where(inArray(jvLandowners.agreementId, ids)).orderBy(asc(jvLandowners.lineNo)) : [];
  return rows.map((r) => {
    const t = tranches.filter((x) => x.agreementId === r.id);
    const a = approvals.filter((x) => x.agreementId === r.id);
    return {
      ...r,
      areaSqft: areaOut(r.areaSqft)!,
      landowners: owners.filter((o) => o.agreementId === r.id).map((o) => o.name),
      scheduledPaise: t.reduce((s, x) => s + x.amountPaise, 0),
      paidPaise: t.reduce((s, x) => s + x.paidPaise, 0),
      overdueTranches: t.filter((x) => x.state === 'overdue').length,
      dueTranches: t.filter((x) => x.state === 'due').length,
      nextDue: t.filter((x) => x.state !== 'paid' && x.dueDate).sort((x, y) => x.dueDate!.localeCompare(y.dueDate!))[0] ?? null,
      approvalsTotal: a.filter((x) => x.authorityStatus !== 'not_required' || x.status === 'posted').length,
      approvalsSigned: a.filter((x) => x.status === 'posted').length,
      approvalsExpiring: a.filter((x) => x.expiring && x.status !== 'cancelled').length,
      approvalsExpired: a.filter((x) => x.expired && x.status !== 'cancelled').length,
    };
  });
}

/**
 * Pass 7, 2.7: for an area-share JV, the landowners' units on the linked project against the
 * area agreed (round(total saleable × owner share)). Null for a revenue share or no project.
 */
async function landownerArea(db: DbOrTx, row: { shareModel: string; ownerShareBps: number; projectId: string | null }) {
  if (row.shareModel !== 'area' || !row.projectId) return { landownerAreaSqft: null, targetAreaSqft: null, totalSaleableSqft: null };
  const [sum] = await db
    .select({
      total: sql<string>`coalesce(sum(${units.areaSqft}), 0)`,
      landowner: sql<string>`coalesce(sum(${units.areaSqft}) filter (where ${units.share} = 'landowner'), 0)`,
    })
    .from(units)
    .where(eq(units.projectId, row.projectId));
  const totalSaleableSqft = Number(sum!.total);
  return { landownerAreaSqft: Number(sum!.landowner), targetAreaSqft: Math.round((totalSaleableSqft * row.ownerShareBps) / 10000), totalSaleableSqft };
}

export async function getAgreement(db: DbOrTx, id: string, today = todayIst()) {
  const [row] = await db.select(agreementColumns).from(jvAgreements).leftJoin(projects, eq(projects.id, jvAgreements.projectId)).where(eq(jvAgreements.id, id));
  if (!row) throw notFound('JV agreement');
  const owners = await db.select().from(jvLandowners).where(eq(jvLandowners.agreementId, id)).orderBy(asc(jvLandowners.lineNo));
  return {
    ...row,
    ...(await landownerArea(db, row)),
    areaSqft: areaOut(row.areaSqft)!,
    landowners: owners.map(({ agreementId: _a, ...o }) => o),
    tranches: await tranchesOf(db, [id], today),
    approvals: await approvalsOf(db, [id], today),
  };
}
export type JvDetail = Awaited<ReturnType<typeof getAgreement>>;

/**
 * Pass 7, 2.8: a revenue-share JV's statement for the landowners. Collections are posted booking
 * receipts (token and payment, gross of client TDS) on the JV's project; the share less the posted
 * advance is the balance. The refundable deposit is shown but not subtracted. Read only.
 */
export async function landownerStatement(db: DbOrTx, id: string) {
  const [jv] = await db.select().from(jvAgreements).where(eq(jvAgreements.id, id));
  if (!jv) throw notFound('JV agreement');
  if (jv.shareModel !== 'revenue') throw new DomainError('NOT_REVENUE_SHARE', 409, ERROR_MESSAGES.NOT_REVENUE_SHARE);
  const [sum] = jv.projectId
    ? await db
        .select({ total: sql<string>`coalesce(sum(${bookingReceipts.amountPaise}), 0)` })
        .from(bookingReceipts)
        .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
        .innerJoin(bookings, eq(bookings.id, bookingReceipts.bookingId))
        .where(and(eq(bookings.projectId, jv.projectId), eq(vouchers.status, 'posted'), inArray(bookingReceipts.kind, ['token', 'payment'])))
    : [{ total: '0' }];
  const tranches = await tranchesOf(db, [id], todayIst());
  const paid = (kind: string) => tranches.filter((t) => t.kind === kind).reduce((s, t) => s + t.paidPaise, 0);
  const collectionsPaise = Number(sum!.total);
  const sharePaise = Math.round((collectionsPaise * jv.ownerShareBps) / 10000);
  const advancePaidPaise = paid('advance');
  return {
    collectionsPaise,
    shareBps: jv.ownerShareBps,
    sharePaise,
    advancePaidPaise,
    depositPaidPaise: paid('deposit'),
    balancePaise: sharePaise - advancePaidPaise,
    note: LANDOWNER_TDS_NOTE,
  };
}

async function saveOwners(tx: Tx, agreementId: string, owners: JvCreate['landowners']): Promise<void> {
  await tx.delete(jvLandowners).where(eq(jvLandowners.agreementId, agreementId));
  await tx.insert(jvLandowners).values(owners.map((o, i) => ({ agreementId, lineNo: i + 1, name: o.name, phone: o.phone ?? null, pan: o.pan ?? null, address: o.address ?? null, shareBps: o.shareBps })));
}

async function createAgreement(tx: Tx, input: JvCreate, actor: Actor, audit: AuditInfo) {
  await assertProject(tx, input.projectId);
  const code = await nextNumber(tx, JV_AGREEMENT_PREFIX, fyOf(input.agreementDate ?? todayIst()));
  const { landowners, tranches, ...head } = input;
  const [row] = await tx
    .insert(jvAgreements)
    .values({ ...head, code, tehsil: head.tehsil ?? null, agreementDate: head.agreementDate ?? null, projectId: head.projectId ?? null, notes: head.notes ?? null, createdBy: actor.id })
    .returning({ id: jvAgreements.id });
  const id = row!.id;
  await saveOwners(tx, id, landowners);
  await insertTranches(tx, id, tranches);
  await tx.insert(jvApprovals).values(DEFAULT_JV_APPROVALS.map((kind) => ({ agreementId: id, kind, label: JV_APPROVAL_LABEL[kind], createdBy: actor.id })));
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'jv_agreements', entityId: id, after: { code, ...input } });
  return id;
}

/** Serialize JV decisions before tranche or checklist rows. Foreign-key readers may finish. */
async function lockAgreement(db: DbOrTx, id: string) {
  const [agreement] = await db.select().from(jvAgreements).where(eq(jvAgreements.id, id)).for('no key update');
  if (!agreement) throw notFound('JV agreement');
  return agreement;
}

async function lockTranche(tx: Tx, id: string) {
  const [reference] = await tx.select({ agreementId: jvTranches.agreementId }).from(jvTranches).where(eq(jvTranches.id, id));
  if (!reference) throw notFound('Tranche');
  const agreement = await lockAgreement(tx, reference.agreementId);
  const [tranche] = await tx.select().from(jvTranches).where(eq(jvTranches.id, id)).for('update');
  if (!tranche) throw notFound('Tranche');
  return { agreement, tranche };
}

async function assertTrancheGate(tx: Tx, agreement: typeof jvAgreements.$inferSelect, tranche: typeof jvTranches.$inferSelect) {
  if (agreement.status === 'terminated' || agreement.status === 'closed')
    throw new DomainError('JV_CLOSED', 409, 'The agreement is ' + agreement.status);
  const signed = await tx.select({ kind: jvApprovals.kind, status: jvApprovals.status }).from(jvApprovals)
    .where(eq(jvApprovals.agreementId, agreement.id)).orderBy(asc(jvApprovals.id)).for('share');
  const blocked = (tranche.requires as JvApprovalKind[]).filter(kind => !signed.some(a => a.kind === kind && a.status === 'posted'));
  if (blocked.length) throw new DomainError('TRANCHE_GATED', 422, 'Sign off ' + blocked.map(kind => JV_APPROVAL_LABEL[kind]).join(', ') + ' before paying this tranche');
}

/** A tranche allocation must still match the approved payment when its voucher moves forward. */
async function assertTrancheVoucher(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]) {
  const [payment] = await tx.select().from(jvTranchePayments).where(eq(jvTranchePayments.voucherId, doc.id));
  if (!payment) return;
  const { agreement, tranche } = await lockTranche(tx, payment.trancheId);
  await assertTrancheGate(tx, agreement, tranche);
  const ledger = await systemAccount(tx, tranche.kind === 'deposit' ? JV_DEPOSIT_ACCOUNT : JV_ADVANCE_ACCOUNT);
  const debit = lines.filter(line => line.debitPaise > 0);
  const credit = lines.filter(line => line.creditPaise > 0);
  const [cash] = credit.length === 1 ? await tx.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.id, credit[0]!.accountId), eq(accounts.isCashBank, true), eq(accounts.active, true))) : [];
  const valid = doc.type === 'payment' && (doc.projectId ?? null) === agreement.projectId && lines.length === 2 &&
    debit.length === 1 && credit.length === 1 && debit[0]!.accountId === ledger.id &&
    debit[0]!.debitPaise === payment.amountPaise && credit[0]!.creditPaise === payment.amountPaise && !!cash &&
    lines.every(line => !line.partyId && (line.projectId ?? doc.projectId ?? null) === agreement.projectId);
  if (!valid) throw new DomainError('JV_VOUCHER_CHANGED', 422, 'This voucher must pay the recorded JV tranche amount from cash or bank to its deposit or advance account and project. Correct the draft or discard it and raise the payment again.');
}

registerVoucherGuard({ beforeSubmit: assertTrancheVoucher, beforeApprove: assertTrancheVoucher });

// --- the approvals checklist as a workflow document ------------------------------------------------

type ApprovalDoc = WorkflowDoc & { agreementId: string; label: string; authorityStatus: string; docNo: string | null };
const approvalDocColumns = {
  id: jvApprovals.id,
  status: jvApprovals.status,
  docNo: jvApprovals.docNo,
  date: sql<string>`${jvApprovals.updatedAt}::date::text`,
  createdBy: jvApprovals.createdBy,
  agreementId: jvApprovals.agreementId,
  label: jvApprovals.label,
  authorityStatus: jvApprovals.authorityStatus,
  projectId: jvAgreements.projectId,
};

registerDocType<ApprovalDoc>(DOC_TYPE, {
  table: jvApprovals as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(approvalDocColumns).from(jvApprovals).innerJoin(jvAgreements, eq(jvAgreements.id, jvApprovals.agreementId)).where(eq(jvApprovals.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [reference] = await tx.select({ agreementId: jvApprovals.agreementId }).from(jvApprovals).where(eq(jvApprovals.id, id));
    if (!reference) return null;
    await lockAgreement(tx, reference.agreementId);
    const [r] = await tx
      .select(approvalDocColumns)
      .from(jvApprovals)
      .innerJoin(jvAgreements, eq(jvAgreements.id, jvApprovals.agreementId))
      .where(eq(jvApprovals.id, id))
      .for('update', { of: jvApprovals });
    return r ? { ...r, journalEntryId: null } : null;
  },
  /** Sign-off needs the papers attached and the authority's answer: granted, or not required. */
  async beforeSubmit(tx, doc) {
    if (doc.authorityStatus !== 'granted' && doc.authorityStatus !== 'not_required') {
      throw new DomainError('NOT_GRANTED', 422, `${doc.label} is ${AUTHORITY_STATUS_LABEL[doc.authorityStatus as keyof typeof AUTHORITY_STATUS_LABEL].toLowerCase()}; record it as granted (or not required) first`);
    }
    if (doc.authorityStatus === 'granted' && !(await hasAttachment(tx, DOC_TYPE, doc.id))) {
      throw new DomainError('ATTACHMENT_REQUIRED', 422, `Attach the ${doc.label.toLowerCase()} papers before sending it for sign-off`);
    }
  },
  /** Dual sign-off means two people: whoever verified this round cannot also approve it. */
  async beforeApprove(tx, doc, _comment, actor) {
    const [lastVerify] = await tx
      .select({ actorId: approvalActions.actorId })
      .from(approvalActions)
      .where(and(eq(approvalActions.docType, DOC_TYPE), eq(approvalActions.docId, doc.id), eq(approvalActions.action, 'verify')))
      .orderBy(desc(approvalActions.at), desc(approvalActions.id))
      .limit(1);
    if (lastVerify?.actorId === actor.id) {
      throw new DomainError('SAME_SIGNATORY', 403, 'The two sign-offs need two people: you verified this approval, so someone else approves it');
    }
  },
  /**
   * The owner's sign-off: numbered JVC/FY/n, nothing posted to the ledger. A sign-off that was
   * revoked and is given again keeps its number, so the series has no gaps.
   */
  async post(tx, doc) {
    return { entryNo: doc.docNo ?? (await nextNumber(tx, JV_SIGNOFF_PREFIX, fyOf(todayIst()))), entryId: null };
  },
  /** Revoking a sign-off posts nothing: payouts already made stand, later ones are gated again. */
  async cancel() {},
  /** A revoked sign-off goes back to draft so it can be redone; it keeps its JVC number (history shows the revocation). */
  async onCancelled(tx, doc) {
    await tx.update(jvApprovals).set({ status: 'draft', updatedAt: nextRevision(jvApprovals.updatedAt) }).where(eq(jvApprovals.id, doc.id));
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: jvApprovals.id,
        status: jvApprovals.status,
        date: sql<string>`${jvApprovals.updatedAt}::date::text`,
        amountPaise: sql<number>`0`.mapWith(Number),
        narration: sql<string>`${jvApprovals.label} || ' · ' || ${jvAgreements.name}`,
        projectId: jvAgreements.projectId,
        createdBy: jvApprovals.createdBy,
        createdAt: jvApprovals.createdAt,
      })
      .from(jvApprovals)
      .innerJoin(jvAgreements, eq(jvAgreements.id, jvApprovals.agreementId))
      .where(inArray(jvApprovals.status, statuses));
  },
});

/** One checklist item with its agreement, files and sign-off history. */
async function getApproval(db: DbOrTx, id: string) {
  const [a] = await db.select().from(jvApprovals).where(eq(jvApprovals.id, id));
  if (!a) throw docNotFound();
  const [agreement] = await db.select({ id: jvAgreements.id, code: jvAgreements.code, name: jvAgreements.name }).from(jvAgreements).where(eq(jvAgreements.id, a.agreementId));
  const [row] = await approvalsOf(db, [a.agreementId], todayIst()).then((rows) => rows.filter((r) => r.id === id));
  return { ...a, ...row!, agreement: agreement!, attachments: await attachmentsOf(db, DOC_TYPE, id), history: await historyOf(db, DOC_TYPE, id) };
}

// --- summary ----------------------------------------------------------------------------------------

/** JV KPIs: parcels, tranches due in 30 days and overdue, approvals awaiting sign-off, expiring and expired. */
export async function jvSummary(db: DbOrTx, today = todayIst()) {
  const list = await listAgreements(db, today);
  const live = list.filter((a) => a.status === 'negotiation' || a.status === 'active');
  const ids = live.map((a) => a.id);
  const tranches = await tranchesOf(db, ids, today);
  const approvals = await approvalsOf(db, ids, today);
  const open = (t: (typeof tranches)[number]) => t.amountPaise - t.paidPaise;
  const due = tranches.filter((t) => t.state === 'due');
  const overdue = tranches.filter((t) => t.state === 'overdue');
  const pending = approvals.filter((a) => a.status !== 'posted' && a.authorityStatus !== 'not_required');
  return {
    asOf: today,
    parcels: { total: list.length, active: list.filter((a) => a.status === 'active').length, negotiation: list.filter((a) => a.status === 'negotiation').length, areaSqft: live.reduce((s, a) => s + Number(a.areaSqft), 0) },
    money: { scheduledPaise: tranches.reduce((s, t) => s + t.amountPaise, 0), paidPaise: tranches.reduce((s, t) => s + t.paidPaise, 0) },
    tranchesDue30: { count: due.length, amountPaise: due.reduce((s, t) => s + open(t), 0) },
    tranchesOverdue: { count: overdue.length, amountPaise: overdue.reduce((s, t) => s + open(t), 0) },
    approvals: {
      pending: pending.length,
      awaitingSignOff: approvals.filter((a) => a.status === 'submitted' || a.status === 'verified').length,
      expiring: approvals.filter((a) => a.expiring).length,
      expired: approvals.filter((a) => a.expired).length,
    },
  };
}

/**
 * JV land: jv.manage (owner, manager) keeps agreements, landowners, the tranche schedule and the
 * approvals checklist; payouts are draft payment vouchers raised by vouchers.create (owner,
 * accountant), allowed only once the tranche's required approvals are signed off. Office reads.
 */
export async function jvRoutes(app: FastifyInstance): Promise<void> {
  // Pass 8, 2.5: the RERA 70% account of a development project.
  await app.register(reraRoutes);
  registerPaymentRequestLookup(app);
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('jv.manage')];

  app.get('/api/jv/summary', { preHandler: readers }, async () => jvSummary(app.db));
  app.get('/api/jv', { preHandler: readers }, async () => listAgreements(app.db));
  app.get('/api/jv/:id', { preHandler: readers }, async (req) => getAgreement(app.db, idParams.parse(req.params).id));
  app.get('/api/jv/:id/landowner-statement', { preHandler: readers }, async (req) => landownerStatement(app.db, idParams.parse(req.params).id));

  app.post('/api/jv', { preHandler: writers }, async (req, reply) => {
    const body = jvCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const id = await app.db.transaction((tx) => createAgreement(tx, body, actor, audit));
    return reply.status(201).send(await getAgreement(app.db, id));
  });

  app.patch('/api/jv/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = jvPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(jvAgreements).where(eq(jvAgreements.id, id)).for('update');
      if (!before) throw notFound('JV agreement');
      await assertProject(tx, patch.projectId);
      const { landowners, ...head } = patch;
      if (Object.keys(head).length) await tx.update(jvAgreements).set({ ...head, updatedAt: new Date() }).where(eq(jvAgreements.id, id));
      if (landowners) await saveOwners(tx, id, landowners);
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'jv_agreements', entityId: id, before, after: patch });
    });
    return getAgreement(app.db, id);
  });

  app.post('/api/jv/:id/tranches', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = trancheInputSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [a] = await tx.select({ id: jvAgreements.id }).from(jvAgreements).where(eq(jvAgreements.id, id)).for('update');
      if (!a) throw notFound('JV agreement');
      const [{ max }] = (await tx.select({ max: sql<number>`coalesce(max(${jvTranches.lineNo}), 0)::int` }).from(jvTranches).where(eq(jvTranches.agreementId, id))) as [{ max: number }];
      await insertTranches(tx, id, [body], max + 1);
      await writeAudit(tx, { actor, ...audit, action: 'add_tranche', entity: 'jv_agreements', entityId: id, after: body });
    });
    return reply.status(201).send(await getAgreement(app.db, id));
  });

  app.patch('/api/jv/tranches/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = trancheInputSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const agreementId = await app.db.transaction(async (tx) => {
      const { tranche: t } = await lockTranche(tx, id);
      const [paid] = await tx
        .select({
          sum: sql<number>`coalesce(sum(${jvTranchePayments.amountPaise}), 0)::bigint`.mapWith(Number),
          posted: sql<number>`coalesce(sum(${jvTranchePayments.amountPaise}) filter (where ${vouchers.status} = 'posted'), 0)::bigint`.mapWith(Number),
        })
        .from(jvTranchePayments)
        .innerJoin(vouchers, eq(vouchers.id, jvTranchePayments.voucherId))
        .where(and(eq(jvTranchePayments.trancheId, id), sql`${vouchers.status} <> 'cancelled'`));
      if (body.amountPaise < (paid?.sum ?? 0)) throw new DomainError('BELOW_PAID', 422, 'The amount cannot be less than what is paid or being paid');
      if (body.kind !== t.kind && (paid?.posted ?? 0) > 0) {
        throw new DomainError('TRANCHE_KIND_POSTED', 409, `A posted payment fixes this tranche as a ${t.kind === 'deposit' ? 'refundable deposit' : 'land advance'}. Reverse every posted payment before changing the kind.`);
      }
      await tx.update(jvTranches).set({ name: body.name, kind: body.kind, amountPaise: body.amountPaise, dueDate: body.dueDate ?? null, requires: [...new Set(body.requires)] }).where(eq(jvTranches.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'update_tranche', entity: 'jv_tranches', entityId: id, before: t, after: body });
      return t.agreementId;
    });
    return getAgreement(app.db, agreementId);
  });

  app.delete('/api/jv/tranches/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    const agreementId = await app.db.transaction(async (tx) => {
      const { tranche: t } = await lockTranche(tx, id);
      const [any] = await tx.select({ id: jvTranchePayments.id }).from(jvTranchePayments).where(eq(jvTranchePayments.trancheId, id)).limit(1);
      // Pass 11, 2.6: a payment entered in the opening as made before the ERP counts too.
      if (any || (await tranchesBeforeErp(tx, [id])).length > 0) throw new DomainError('TRANCHE_HAS_PAYMENTS', 409, 'Payments were raised against this tranche; it cannot be removed');
      await tx.delete(jvTranches).where(eq(jvTranches.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'delete_tranche', entity: 'jv_tranches', entityId: id, before: t });
      return t.agreementId;
    });
    return getAgreement(app.db, agreementId);
  });

  /** Payout: a draft payment voucher (Dr 1400 deposit / 1410 advance, Cr bank), once the gate is open. */
  app.post('/api/jv/tranches/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = tranchePaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    assertPaymentOperator(body.expectedOperatorId, actor.id);
    const out = await app.db.transaction(async (tx) => {
      const { agreement, tranche: t } = await lockTranche(tx, id);
      const previous = await findPaymentRequest(tx, id, actor.id, body);
      if (previous) return previous;
      await assertTrancheGate(tx, agreement, t);
      const [state] = (await tranchesOf(tx, [t.agreementId], todayIst())).filter((x) => x.id === id);
      const left = t.amountPaise - state!.paidPaise - state!.pendingPaise;
      if (body.amountPaise > left) throw new DomainError('TRANCHE_EXCEEDED', 422, `Only ${left / 100} rupees of this tranche is left to pay`);
      await assertCashBank(tx, body.cashBankAccountId);
      const owners = await tx.select({ name: jvLandowners.name }).from(jvLandowners).where(eq(jvLandowners.agreementId, t.agreementId)).orderBy(asc(jvLandowners.lineNo));
      const ledger = await systemAccount(tx, t.kind === 'deposit' ? JV_DEPOSIT_ACCOUNT : JV_ADVANCE_ACCOUNT);
      const v = await createVoucher(
        tx,
        {
          type: 'payment',
          date: body.date,
          narration: body.narration ?? `${agreement!.code} ${t.name}: JV ${t.kind === 'deposit' ? 'refundable deposit' : 'land advance'} to ${owners.map((o) => o.name).join(', ')}`,
          projectId: agreement!.projectId,
          lines: [
            { accountId: ledger.id, projectId: agreement!.projectId, debitPaise: body.amountPaise },
            { accountId: body.cashBankAccountId, creditPaise: body.amountPaise },
          ],
        },
        actor,
        audit,
      );
      await tx.insert(jvTranchePayments).values({ trancheId: id, voucherId: v.id, amountPaise: body.amountPaise, createdBy: actor.id, ...paymentRequestFields(id, actor.id, body) });
      return { voucherId: v.id };
    });
    return reply.status('replayed' in out ? 200 : 201).send(out);
  });

  app.post('/api/jv/:id/approvals', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = jvApprovalCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const [a] = await app.db.select({ id: jvAgreements.id }).from(jvAgreements).where(eq(jvAgreements.id, id));
    if (!a) throw notFound('JV agreement');
    const [row] = await app.db.transaction(async (tx) => {
      const r = await tx.insert(jvApprovals).values({ agreementId: id, kind: body.kind, label: body.label ?? JV_APPROVAL_LABEL[body.kind], createdBy: actor.id }).returning({ id: jvApprovals.id });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'jv_approvals', entityId: r[0]!.id, after: body });
      return r;
    });
    return reply.status(201).send(await withPeople(app.db, await getApproval(app.db, row!.id)));
  });

  app.get('/api/jv/approvals/:id', { preHandler: readers }, async (req) => withPeople(app.db, await getApproval(app.db, idParams.parse(req.params).id)));

  /** Where the approval stands with the authority; only while not in sign-off (draft). */
  app.patch('/api/jv/approvals/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = jvApprovalPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const expected = approvalExpectation(req);
    return app.db.transaction(async (tx) => {
      const { approval: before, actor } = await reviewedApproval(tx, id, req, expected, true);
      if (before.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, 'This approval is in sign-off or signed; reject or revoke the sign-off to change it');
      const merged = { ...before, ...patch };
      if (merged.grantedOn && merged.appliedOn && merged.grantedOn < merged.appliedOn) throw new DomainError('BAD_DATE', 422, 'Granted before it was applied for');
      if (merged.validUntil && merged.grantedOn && merged.validUntil < merged.grantedOn) throw new DomainError('BAD_DATE', 422, 'Valid-until is before the grant date');
      await tx.update(jvApprovals).set({ ...patch, updatedAt: nextRevision(jvApprovals.updatedAt) }).where(eq(jvApprovals.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'jv_approvals', entityId: id, before, after: patch });
      return withPeople(tx, await getApproval(tx, id));
    });
  });

  app.post('/api/jv/approvals/:id/:action', { preHandler: readers }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { audit } = actorAndAudit(req);
    const expected = approvalExpectation(req);
    return app.db.transaction(async (tx) => {
      const { actor } = await reviewedApproval(tx, id, req, expected);
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      return withPeople(tx, await getApproval(tx, id));
    });
  });
}
