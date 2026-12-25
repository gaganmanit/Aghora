import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  can,
  CONTRACTOR_ADVANCES_ACCOUNT,
  ERROR_MESSAGES,
  formatINR,
  MEASURE_TYPE_OF_UNIT,
  ratePerUnit,
  TRADE_UNIT_LABEL,
  unitOf,
  DOC_STATUSES,
  fyOf,
  milestoneAchieveSchema,
  normalizeMilestone,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  WORK_ORDER_PREFIX,
  woCloseSchema,
  woCreateSchema,
  woPatchSchema,
  type DocStatus,
  type WoCreate,
  type WoPatch,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, projectIdsOf, requireRole, requirePermission, type AuthUser } from '../auth/guard.js';
import { assertWorkOrderQuality, qualityGateForWorkOrder } from '../quality/gate.js';
import { assertGstRates } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import {
  contractorProfiles,
  materialNorms,
  measurementBooks,
  measurementLines,
  rateCardItems,
  rateCards,
  raBillLines,
  raBills,
  workOrderItems,
  workOrderMilestones,
  workOrders,
} from '../db/schema/contracts.js';
import { approvalActions } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { users } from '../db/schema/identity.js';
import { dailyReports, dprWork } from '../db/schema/site.js';
import { assertFinalAccountClosable } from './finalAccount.js';
import { DomainError, conflict } from '../errors.js';
import { beforeErpQtyByItem } from './beforeErp.js';
import { bookings, jobLines } from '../db/schema/sales.js';
import { openingApplied } from './openingApplied.js';
import { actorAndAudit, forbidden, loadContractor, omit, partyBalance, qtyOut, type AuditInfo } from './common.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';
import { variationsOf } from './variations.js';

const DOC_TYPE = 'work_order';
const idParams = z.object({ id: z.string().uuid() });
const milestoneParams = z.object({ id: z.string().uuid(), milestoneId: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  contractorId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  open: z.enum(['true']).optional(),
});

interface WoExpectation {
  revision?: string;
  operatorId?: string;
}
function writeExpectation(headers: FastifyRequest['headers'], creating = false): WoExpectation {
  const revision = headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(headers['if-match']);
  const operatorId =
    headers['x-expected-operator-id'] === undefined
      ? undefined
      : z
          .string()
          .uuid()
          .transform((value) => value.toLowerCase())
          .parse(headers['x-expected-operator-id']);
  if (creating && revision !== undefined) throw new DomainError('VALIDATION', 400, 'A new work order has no earlier revision.');
  if (!creating && (revision === undefined) !== (operatorId === undefined))
    throw new DomainError('WO_PRECONDITION_REQUIRED', 400, 'Give the work-order revision and original operator together.');
  return { revision, operatorId };
}
function assertOperator(user: AuthUser, expected?: string) {
  if (expected && expected !== user.id.toLowerCase())
    throw conflict('WO_OPERATOR_CHANGED');
}
/** Re-read authority after the order lock: a queued write cannot retain a revoked role. */
async function currentWoActor(
  tx: Tx,
  user: AuthUser,
  expected: string | undefined,
  kind: 'manage' | 'office' | 'approve',
): Promise<AuthUser> {
  assertOperator(user, expected);
  const [current] = await tx
    .select({ id: users.id, role: users.role, active: users.active })
    .from(users)
    .where(eq(users.id, user.id))
    .for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  const allowed =
    kind === 'manage'
      ? can(current.role, 'contracts.manage')
      : kind === 'approve'
        ? current.role === 'owner' || current.role === 'manager'
        : current.role !== 'supervisor';
  if (!allowed) throw forbidden();
  return { id: current.id, role: current.role, projectIds: await projectIdsOf(tx, current.id) };
}
async function lockedWoActor(tx: Tx, id: string, user: AuthUser, expected: WoExpectation, kind: 'manage' | 'office' | 'approve') {
  assertOperator(user, expected.operatorId);
  const [locked] = await tx.select({ updatedAt: workOrders.updatedAt }).from(workOrders).where(eq(workOrders.id, id)).for('update');
  if (!locked) throw docNotFound();
  const actor = await currentWoActor(tx, user, expected.operatorId, kind);
  if (revisionChanged(expected.revision, locked.updatedAt))
    throw conflict('WO_CHANGED');
  return actor;
}

interface PreparedWo {
  header: Omit<typeof workOrders.$inferInsert, 'id' | 'createdBy' | 'status'>;
  items: Array<Omit<typeof workOrderItems.$inferInsert, 'id' | 'workOrderId'>>;
  milestones: Array<Omit<typeof workOrderMilestones.$inferInsert, 'id' | 'workOrderId'>>;
}

/**
 * Checks a work order against the masters and prices its scope: an active contractor with a
 * contract profile whose model allows the contract type (CONTRACT_MODEL_MISMATCH), an active
 * project, one of the contractor's active rate cards (BAD_RATE_CARD), scope lines from that
 * card's active items (BAD_RATE_ITEM). A line's rate defaults to the card's; a different rate
 * is kept with the card rate beside it (an override the owner's approval must accept).
 */
/**
 * Pass 12, 4.2: the job lines an order's items name, each on a live works booking of the order's
 * project (422 UNKNOWN_REFERENCE otherwise).
 */
async function linkedJobLines(db: DbOrTx, input: WoCreate) {
  const ids = [...new Set(input.items.map((i) => i.jobLineId).filter((x): x is string => !!x))];
  if (ids.length === 0) return new Map<string, typeof jobLines.$inferSelect>();
  const rows = await db
    .select({ line: jobLines, projectId: bookings.projectId, stage: bookings.stage })
    .from(jobLines)
    .innerJoin(bookings, eq(bookings.id, jobLines.bookingId))
    .where(inArray(jobLines.id, ids));
  const out = new Map(rows.filter((r) => r.projectId === input.projectId && r.stage !== 'cancelled').map((r) => [r.line.id, r.line]));
  if (ids.some((id) => !out.has(id))) throw new DomainError('UNKNOWN_REFERENCE', 422, "A line ticked is not a line of this site's job");
  return out;
}

/**
 * Pass 12, 4.2: his rate on a job line may not be above our cost there without a reason
 * (WO_RATE_ABOVE_COST_REASON). Compared per the line's unit, converted only between units of one
 * kind (sq m to sq ft); units that do not compare, or a line with no cost, are not checked.
 */
function assertWithinCost(line: typeof jobLines.$inferSelect, item: typeof rateCardItems.$inferSelect, ratePaise: number) {
  const his = woRateAgainstCost(line, item, ratePaise);
  if (his === null || line.costRatePaise === null || his <= line.costRatePaise) return;
  const unit = TRADE_UNIT_LABEL[line.unit];
  throw new DomainError('WO_RATE_ABOVE_COST_REASON', 422, ERROR_MESSAGES.WO_RATE_ABOVE_COST_REASON(`Line ${line.lineNo} (${line.description})`, `${formatINR(his)} per ${unit}`, `${formatINR(line.costRatePaise)} per ${unit}`));
}

/** His rate per the job line's unit, or null when the units do not compare. */
export function woRateAgainstCost(line: { unit: keyof typeof MEASURE_TYPE_OF_UNIT }, item: { uom: string; measureType: string }, ratePaise: number): number | null {
  if (MEASURE_TYPE_OF_UNIT[line.unit] !== item.measureType) return null;
  const his = unitOf(item.uom);
  return his ? ratePerUnit(ratePaise, his, line.unit) : null;
}

async function prepareWo(db: DbOrTx, input: WoCreate, keepItems: string[] = []): Promise<PreparedWo> {
  const contractor = await loadContractor(db, input.contractorId);
  const [profile] = await db.select().from(contractorProfiles).where(eq(contractorProfiles.partyId, contractor.id));
  if (!profile) throw new DomainError('CONTRACTOR_PROFILE_REQUIRED', 422, `Set ${contractor.name}'s contract profile first`);
  if (profile.model !== 'both' && profile.model !== input.contractModel) {
    throw new DomainError('CONTRACT_MODEL_MISMATCH', 422, `${contractor.name} works on ${profile.model === 'sqft_rate' ? 'sq-ft rate' : 'labour-only'} contracts`);
  }
  const [project] = await db.select().from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  const [card] = await db.select().from(rateCards).where(eq(rateCards.id, input.rateCardId));
  if (!card || card.contractorId !== contractor.id) throw new DomainError('BAD_RATE_CARD', 422, `The rate card must be one of ${contractor.name}'s`);
  if (!card.active) throw new DomainError('BAD_RATE_CARD', 422, `Rate card "${card.title}" is inactive`);

  const rateItemIds = input.items.map((i) => i.rateItemId);
  if (new Set(rateItemIds).size !== rateItemIds.length) throw new DomainError('DUPLICATE_RATE_ITEM', 422, 'Each rate item can be on one scope line');
  const cardItems = await db.select().from(rateCardItems).where(inArray(rateCardItems.id, rateItemIds));
  const byId = new Map(cardItems.map((i) => [i.id, i]));
  const linked = await linkedJobLines(db, input);
  const lines = input.items.map((i, n) => {
    const ri = byId.get(i.rateItemId);
    if (!ri || ri.rateCardId !== card.id) throw new DomainError('BAD_RATE_ITEM', 422, `Line ${n + 1} is not an item of rate card "${card.title}"`);
    if (!ri.active && !keepItems.includes(ri.id)) throw new DomainError('BAD_RATE_ITEM', 422, `Line ${n + 1}: ${ri.description} is no longer on the rate card`);
    const rate = i.ratePaise ?? ri.ratePaise;
    const jobLine = i.jobLineId ? linked.get(i.jobLineId)! : null;
    if (jobLine && !i.overCostReason) assertWithinCost(jobLine, ri, rate);
    return {
      jobLineId: jobLine?.id ?? null,
      overCostReason: i.overCostReason ?? null,
      lineNo: n + 1,
      rateItemId: ri.id,
      description: i.description ?? ri.description,
      uom: ri.uom,
      measureType: ri.measureType,
      qty: i.qty,
      ratePaise: rate,
      cardRatePaise: ri.ratePaise,
      gstBps: ri.gstBps,
      sac: ri.sac,
      normId: ri.normId,
      amountPaise: qtyValuePaise(qtyToMilli(i.qty), rate),
    };
  });
  await assertGstRates(db, lines.map((l) => l.gstBps));
  return {
    header: {
      contractorId: contractor.id,
      projectId: project.id,
      rateCardId: card.id,
      contractModel: input.contractModel,
      title: input.title,
      scope: input.scope ?? null,
      woDate: input.woDate,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
      retentionBps: input.retentionBps,
      advancePaise: input.advancePaise,
      advanceRecoveryBps: input.advanceRecoveryBps,
      // Absent: the profile's section; null: no TDS on this order.
      tdsSection: input.tdsSection === undefined ? profile.tdsSection : input.tdsSection,
      terms: input.terms ?? null,
      valuePaise: lines.reduce((s, l) => s + l.amountPaise, 0),
    },
    items: lines,
    milestones: input.milestones.map((m, n) => ({ lineNo: n + 1, name: m.name, dueDate: m.dueDate ?? null, shareBps: m.shareBps ?? null })),
  };
}

async function saveWo(tx: Tx, id: string, p: PreparedWo) {
  await tx.update(workOrders).set({ ...p.header, updatedAt: nextRevision(workOrders.updatedAt) }).where(eq(workOrders.id, id));
  await tx.delete(workOrderItems).where(eq(workOrderItems.workOrderId, id));
  await tx.insert(workOrderItems).values(p.items.map((i) => ({ ...i, workOrderId: id })));
  await tx.delete(workOrderMilestones).where(eq(workOrderMilestones.workOrderId, id));
  if (p.milestones.length) await tx.insert(workOrderMilestones).values(p.milestones.map((m) => ({ ...m, workOrderId: id })));
}

/**
 * Quantities per work-order item: verified, awaiting verification (submitted/draft), billed (posted RA),
 * reported in DPRs, and settled before the ERP (Pass 11, 3.4; never billed).
 */
export async function itemProgress(db: DbOrTx, woItemIds: string[]) {
  const empty = () => ({ verifiedQty: 0n, pendingQty: 0n, billedQty: 0n, reportedQty: 0n, beforeErpQty: 0n });
  const out = new Map(woItemIds.map((id) => [id, empty()]));
  if (woItemIds.length === 0) return out;
  const mb = await db
    .select({
      id: measurementLines.woItemId,
      verified: sql<string>`coalesce(sum(${measurementLines.qty}) filter (where ${measurementBooks.status} = 'posted'), 0)::numeric(14,3)::text`,
      pending: sql<string>`coalesce(sum(${measurementLines.qty}) filter (where ${measurementBooks.status} in ('draft', 'submitted')), 0)::numeric(14,3)::text`,
    })
    .from(measurementLines)
    .innerJoin(measurementBooks, eq(measurementBooks.id, measurementLines.mbId))
    .where(inArray(measurementLines.woItemId, woItemIds))
    .groupBy(measurementLines.woItemId);
  const ra = await db
    .select({ id: raBillLines.woItemId, billed: sql<string>`sum(${raBillLines.thisQty})::numeric(14,3)::text` })
    .from(raBillLines)
    .innerJoin(raBills, eq(raBills.id, raBillLines.raBillId))
    .where(and(inArray(raBillLines.woItemId, woItemIds), eq(raBills.status, 'posted')))
    .groupBy(raBillLines.woItemId);
  const dpr = await db
    .select({ id: dprWork.woItemId, qty: sql<string>`coalesce(sum(${dprWork.qty}), 0)::numeric(14,3)::text` })
    .from(dprWork)
    .innerJoin(dailyReports, eq(dailyReports.id, dprWork.dprId))
    .where(and(inArray(dprWork.woItemId, woItemIds), inArray(dailyReports.status, ['submitted', 'posted'])))
    .groupBy(dprWork.woItemId);
  for (const r of mb) Object.assign(out.get(r.id)!, { verifiedQty: qtyToMilli(r.verified), pendingQty: qtyToMilli(r.pending) });
  for (const r of ra) out.get(r.id)!.billedQty = qtyToMilli(r.billed);
  for (const r of dpr) out.get(r.id!)!.reportedQty = qtyToMilli(r.qty);
  // Pass 11, 3.4: work settled before the ERP counts in progress, apart from what was measured here.
  for (const [id, qty] of await beforeErpQtyByItem(db, woItemIds)) out.get(id)!.beforeErpQty = qty;
  return out;
}

const headerColumns = {
  id: workOrders.id,
  docNo: workOrders.docNo,
  contractorId: workOrders.contractorId,
  contractorName: parties.name,
  projectId: workOrders.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  rateCardId: workOrders.rateCardId,
  rateCardTitle: rateCards.title,
  contractModel: workOrders.contractModel,
  title: workOrders.title,
  scope: workOrders.scope,
  woDate: workOrders.woDate,
  startDate: workOrders.startDate,
  endDate: workOrders.endDate,
  retentionBps: workOrders.retentionBps,
  advancePaise: workOrders.advancePaise,
  advanceRecoveryBps: workOrders.advanceRecoveryBps,
  tdsSection: workOrders.tdsSection,
  terms: workOrders.terms,
  valuePaise: workOrders.valuePaise,
  status: workOrders.status,
  workStatus: workOrders.workStatus,
  closeReason: workOrders.closeReason,
  closedAt: workOrders.closedAt,
  issuedAt: workOrders.issuedAt,
  createdBy: workOrders.createdBy,
  createdAt: workOrders.createdAt,
  updatedAt: workOrders.updatedAt,
};

/** Advance recovered on the work order's live (not cancelled) RA bills, leaving one out if asked. */
export async function advanceRecovered(db: DbOrTx, woId: string, excludeBillId?: string): Promise<number> {
  const [r] = await db
    .select({ v: sql<string>`coalesce(sum(${raBills.advanceRecoveryPaise}), 0)::text` })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, woId), ne(raBills.status, 'cancelled'), excludeBillId ? ne(raBills.id, excludeBillId) : undefined));
  return Number(r?.v ?? 0);
}

/** A work order with contractor, site, scope (with progress), milestones, measurements, RA bills and history. */
export async function getWorkOrder(db: DbOrTx, id: string) {
  const [h] = await db
    .select(headerColumns)
    .from(workOrders)
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .innerJoin(projects, eq(projects.id, workOrders.projectId))
    .innerJoin(rateCards, eq(rateCards.id, workOrders.rateCardId))
    .where(eq(workOrders.id, id));
  if (!h) throw docNotFound();
  const [contractor] = await db
    .select({ name: parties.name, gstin: parties.gstin, pan: parties.pan, stateCode: parties.stateCode, phone: parties.phone, address: parties.address })
    .from(parties)
    .where(eq(parties.id, h.contractorId));
  const [site] = await db.select({ code: projects.code, name: projects.name, siteAddress: projects.siteAddress, stateCode: projects.stateCode }).from(projects).where(eq(projects.id, h.projectId));
  const rows = await db
    .select({
      id: workOrderItems.id,
      lineNo: workOrderItems.lineNo,
      rateItemId: workOrderItems.rateItemId,
      description: workOrderItems.description,
      uom: workOrderItems.uom,
      measureType: workOrderItems.measureType,
      qty: workOrderItems.qty,
      ratePaise: workOrderItems.ratePaise,
      cardRatePaise: workOrderItems.cardRatePaise,
      gstBps: workOrderItems.gstBps,
      sac: workOrderItems.sac,
      normId: workOrderItems.normId,
      normName: materialNorms.name,
      amountPaise: workOrderItems.amountPaise,
      // Pass 12, 4.2: the job line this item does ("Line 1: Interior paint"), and why above our cost.
      jobLineId: workOrderItems.jobLineId,
      jobLineNo: jobLines.lineNo,
      jobLineDescription: jobLines.description,
      overCostReason: workOrderItems.overCostReason,
    })
    .from(workOrderItems)
    .leftJoin(materialNorms, eq(materialNorms.id, workOrderItems.normId))
    .leftJoin(jobLines, eq(jobLines.id, workOrderItems.jobLineId))
    .where(eq(workOrderItems.workOrderId, id))
    .orderBy(asc(workOrderItems.lineNo));
  const progress = await itemProgress(db, rows.map((r) => r.id));
  const items = rows.map((r) => {
    const p = progress.get(r.id)!;
    return {
      ...r,
      qty: qtyOut(r.qty)!,
      rateOverride: r.ratePaise !== r.cardRatePaise,
      verifiedQty: milliToQty(p.verifiedQty),
      pendingQty: milliToQty(p.pendingQty),
      billedQty: milliToQty(p.billedQty),
      reportedQty: milliToQty(p.reportedQty),
      unbilledQty: milliToQty(p.verifiedQty - p.billedQty),
      verifiedValuePaise: qtyValuePaise(p.verifiedQty, r.ratePaise),
      /** Pass 11, 3.4: done and settled before the ERP; counts towards the quantity, never billed. */
      beforeErpQty: milliToQty(p.beforeErpQty),
      exceeds: p.verifiedQty + p.beforeErpQty > qtyToMilli(r.qty),
    };
  });
  const milestones = await db.select().from(workOrderMilestones).where(eq(workOrderMilestones.workOrderId, id)).orderBy(asc(workOrderMilestones.lineNo));
  const measurements = await db
    .select({
      id: measurementBooks.id,
      docNo: measurementBooks.docNo,
      mbDate: measurementBooks.mbDate,
      status: measurementBooks.status,
      raBillId: measurementBooks.raBillId,
      raBillNo: raBills.docNo,
      lineCount: sql<number>`(select count(*)::int from ${measurementLines} ml where ml.mb_id = "measurement_books"."id")`,
    })
    .from(measurementBooks)
    .leftJoin(raBills, eq(raBills.id, measurementBooks.raBillId))
    .where(and(eq(measurementBooks.workOrderId, id), ne(measurementBooks.status, 'cancelled')))
    .orderBy(desc(measurementBooks.mbDate), desc(measurementBooks.createdAt));
  const bills = await db
    .select({
      id: raBills.id,
      docNo: raBills.docNo,
      raSeq: raBills.raSeq,
      billDate: raBills.billDate,
      grossPaise: raBills.grossPaise,
      netPayablePaise: raBills.netPayablePaise,
      retentionPaise: raBills.retentionPaise,
      status: raBills.status,
    })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, id), ne(raBills.status, 'cancelled')))
    .orderBy(desc(raBills.raSeq));
  const posted = bills.filter((b) => b.status === 'posted');
  const recovered = await advanceRecovered(db, id);
  // Pass 12, 4.3: advances from before the ERP applied to this order.
  const opening = await openingApplied(db, id);
  return {
    ...h,
    contractor: contractor!,
    site: site!,
    items,
    milestones,
    measurements,
    raBills: bills,
    billedGrossPaise: posted.reduce((s, b) => s + b.grossPaise, 0),
    retentionHeldPaise: posted.reduce((s, b) => s + b.retentionPaise, 0),
    verifiedValuePaise: items.reduce((s, i) => s + i.verifiedValuePaise, 0),
    advanceRecoveredPaise: recovered,
    advanceOutstandingPaise: Math.max(0, h.advancePaise + opening.appliedPaise - recovered),
    openingAdvanceAppliedPaise: opening.appliedPaise,
    openingAdvances: opening.rows,
    advancePaidPaise: Math.max(0, await partyBalance(db, CONTRACTOR_ADVANCES_ACCOUNT, h.contractorId)),
    hasRateOverride: items.some((i) => i.rateOverride),
    /** Variations not discarded (Pass 7, 4.3): approved ones changed the items above. */
    variations: await variationsOf(db, id),
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type WorkOrderDetail = Awaited<ReturnType<typeof getWorkOrder>>;

/** Work orders without lines, newest first, with measured share. */
export async function listWorkOrders(
  db: DbOrTx,
  f: { status?: DocStatus; contractorId?: string; projectId?: string; projectIds?: string[]; open?: boolean },
) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(workOrders.status, f.status) : undefined,
    f.contractorId ? eq(workOrders.contractorId, f.contractorId) : undefined,
    f.projectId ? eq(workOrders.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(workOrders.projectId, f.projectIds) : undefined,
    f.open ? and(eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open')) : undefined,
  ];
  return db
    .select({
      ...headerColumns,
      itemCount: sql<number>`(select count(*)::int from ${workOrderItems} wi where wi.work_order_id = "work_orders"."id")`,
      /** Value of verified measurements at the order's rates, 0-100 of the contract value. */
      measuredPct: sql<number>`(select coalesce(round(sum(l.qty * i.rate_paise) * 100.0 / nullif("work_orders"."value_paise", 0)), 0)::int from ${measurementLines} l join ${measurementBooks} m on m.id = l.mb_id join ${workOrderItems} i on i.id = l.wo_item_id where m.work_order_id = "work_orders"."id" and m.status = 'posted')`,
      billedGrossPaise: sql<string>`(select coalesce(sum(rb.gross_paise), 0)::text from ${raBills} rb where rb.work_order_id = "work_orders"."id" and rb.status = 'posted')`,
    })
    .from(workOrders)
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .innerJoin(projects, eq(projects.id, workOrders.projectId))
    .innerJoin(rateCards, eq(rateCards.id, workOrders.rateCardId))
    .where(and(...conds))
    .orderBy(desc(workOrders.woDate), desc(workOrders.createdAt))
    .then((rows) => rows.map((r) => ({ ...r, billedGrossPaise: Number(r.billedGrossPaise) })));
}

const MONEY_HEADER = ['valuePaise', 'advancePaise', 'advanceRecoveryBps', 'retentionBps', 'tdsSection', 'billedGrossPaise', 'retentionHeldPaise', 'verifiedValuePaise', 'advanceRecoveredPaise', 'advanceOutstandingPaise', 'advancePaidPaise', 'hasRateOverride', 'terms', 'openingAdvanceAppliedPaise', 'openingAdvances'];
const MONEY_ITEM = ['ratePaise', 'cardRatePaise', 'amountPaise', 'verifiedValuePaise', 'rateOverride', 'gstBps', 'sac', 'overCostReason'];

/** A work order as a supervisor sees it: scope and quantities, no rates, values or bills. */
export function woWithoutMoney(wo: WorkOrderDetail) {
  const { raBills: _b, attachments: _a, variations: _v, contractor, ...rest } = wo;
  return {
    ...omit(rest, MONEY_HEADER),
    contractor: { name: contractor.name, phone: contractor.phone },
    items: wo.items.map((i) => omit(i, MONEY_ITEM)),
  };
}

function asInput(wo: WorkOrderDetail): WoCreate {
  return {
    contractorId: wo.contractorId,
    projectId: wo.projectId,
    rateCardId: wo.rateCardId,
    contractModel: wo.contractModel,
    title: wo.title,
    scope: wo.scope,
    woDate: wo.woDate,
    startDate: wo.startDate,
    endDate: wo.endDate,
    retentionBps: wo.retentionBps,
    advancePaise: wo.advancePaise,
    advanceRecoveryBps: wo.advanceRecoveryBps,
    tdsSection: wo.tdsSection as WoCreate['tdsSection'],
    terms: wo.terms,
    items: wo.items.map((i) => ({ rateItemId: i.rateItemId, description: i.description, qty: i.qty, ratePaise: i.ratePaise, jobLineId: i.jobLineId, overCostReason: i.overCostReason })),
    milestones: wo.milestones.map((m) => ({ name: m.name, dueDate: m.dueDate, shareBps: m.shareBps })),
  };
}

const snapshot = (wo: WorkOrderDetail) => omit(wo, ['attachments', 'history', 'measurements', 'raBills', 'variations']);

/** Pass 12, 4.2: only an owner or a manager links a job line (they see our cost); 403 for others. */
function assertMayLinkJobLines(user: AuthUser, items: ReadonlyArray<{ jobLineId?: string | null }>) {
  if (items.some((i) => i.jobLineId) && user.role !== 'owner' && user.role !== 'manager') throw forbidden();
}

export async function createWorkOrder(tx: Tx, input: WoCreate, actor: Actor, audit: AuditInfo = {}) {
  const p = await prepareWo(tx, input);
  const [row] = await tx.insert(workOrders).values({ ...p.header, createdBy: actor.id }).returning({ id: workOrders.id });
  await tx.insert(workOrderItems).values(p.items.map((i) => ({ ...i, workOrderId: row!.id })));
  if (p.milestones.length) await tx.insert(workOrderMilestones).values(p.milestones.map((m) => ({ ...m, workOrderId: row!.id })));
  const after = await getWorkOrder(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'work_orders', entityId: row!.id, after: snapshot(after) });
  return after;
}

/** Edits a draft order (its creator only); `items` and `milestones` replace all. */
export async function updateWorkOrder(tx: Tx, id: string, patch: WoPatch, actor: Actor, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(workOrders).where(eq(workOrders.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} work order cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft work order');
  const before = await getWorkOrder(tx, id);
  const merged = woCreateSchema.parse({ ...asInput(before), ...patch });
  await saveWo(tx, id, await prepareWo(tx, merged, before.items.map((i) => i.rateItemId)));
  const after = await getWorkOrder(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'work_orders', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/**
 * Closes an issued work order (owner or manager): no more measurements or bills. Refused while a
 * measurement waits (draft or submitted), verified work remains unbilled, or an RA bill is open.
 */
export async function closeWorkOrder(tx: Tx, id: string, reason: string, actor: Actor, audit: AuditInfo = {}, acknowledgePaise?: number) {
  const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, id)).for('update');
  if (!wo) throw docNotFound();
  if (wo.status !== 'posted' || wo.workStatus !== 'open') throw new DomainError('INVALID_TRANSITION', 409, 'Only an issued, open work order can be closed');
  const [mb] = await tx
    .select({ id: measurementBooks.id })
    .from(measurementBooks)
    .where(and(eq(measurementBooks.workOrderId, id), inArray(measurementBooks.status, ['draft', 'submitted'])))
    .limit(1);
  if (mb) throw new DomainError('OPEN_MEASUREMENTS', 409, 'A measurement on this order is still being recorded or verified');
  const [ra] = await tx
    .select({ id: raBills.id })
    .from(raBills)
    .where(and(eq(raBills.workOrderId, id), inArray(raBills.status, ['draft', 'submitted', 'verified'])))
    .limit(1);
  if (ra) throw new DomainError('OPEN_RA_BILL', 409, 'An RA bill on this order is still open');
  const [unbilled] = await tx
    .select({ id: measurementBooks.id })
    .from(measurementBooks)
    .where(and(eq(measurementBooks.workOrderId, id), eq(measurementBooks.status, 'posted'), isNull(measurementBooks.raBillId)))
    .limit(1);
  if (unbilled) throw new DomainError('UNBILLED_MEASUREMENTS', 409, 'Review the verified measurements before closing. Include valid work on an RA bill.');
  // Pass 10, 3.3: the contractor's final account. An advance on the site naming no order refuses
  // (ruling 9); an advance or a recovery outstanding is closed by the owner, ticking the figure.
  const acknowledged = await assertFinalAccountClosable(tx, id, actor.role, acknowledgePaise);
  await tx
    .update(workOrders)
    .set({ workStatus: 'closed', closeReason: reason, closedAt: new Date(), ...(acknowledged ? { closeAckPaise: acknowledged, closeAckBy: actor.id } : {}), updatedAt: nextRevision(workOrders.updatedAt) })
    .where(eq(workOrders.id, id));
  await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'close', fromStatus: 'posted', toStatus: 'posted', actorId: actor.id, comment: reason });
  await writeAudit(tx, { actor, ...audit, action: 'close', entity: 'work_orders', entityId: id, before: { workStatus: 'open' }, after: { workStatus: 'closed', reason, ...(acknowledged ? { acknowledgedPaise: acknowledged } : {}) } });
}

/** Marks a milestone of an issued work order achieved (owner or manager). */
export async function achieveMilestone(tx: Tx, woId: string, milestoneId: string, input: z.infer<typeof milestoneAchieveSchema>, actor: Actor, audit: AuditInfo = {}) {
  const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, woId)).for('update');
  if (!wo) throw docNotFound();
  if (wo.status !== 'posted') throw new DomainError('INVALID_TRANSITION', 409, 'Milestones are marked on an issued work order');
  const [m] = await tx.select().from(workOrderMilestones).where(and(eq(workOrderMilestones.id, milestoneId), eq(workOrderMilestones.workOrderId, woId)));
  if (!m) throw new DomainError('MILESTONE_NOT_FOUND', 404, 'Milestone not found');
  if (m.status === 'achieved') throw new DomainError('INVALID_TRANSITION', 409, 'This milestone is already achieved');
  if (input.achievedOn < wo.woDate || input.achievedOn > todayIst()) throw new DomainError('BAD_DATE', 422, 'The date must be between the order date and today');
  await assertWorkOrderQuality(tx, wo, [m.name]);
  await tx
    .update(workOrderMilestones)
    .set({ status: 'achieved', achievedOn: input.achievedOn, achievedBy: actor.id, note: input.note ?? null })
    .where(eq(workOrderMilestones.id, milestoneId));
  await tx.update(workOrders).set({updatedAt:nextRevision(workOrders.updatedAt)}).where(eq(workOrders.id,woId));
  await writeAudit(tx, { actor, ...audit, action: 'milestone_achieved', entity: 'work_orders', entityId: woId, before: { milestone: m }, after: { milestoneId, ...input } });
}

type WoDoc = WorkflowDoc & { woDate: string; contractorId: string; updatedAt:Date };

const docColumns = {
  updatedAt:workOrders.updatedAt,
  id: workOrders.id,
  status: workOrders.status,
  date: workOrders.woDate,
  woDate: workOrders.woDate,
  projectId: workOrders.projectId,
  createdBy: workOrders.createdBy,
  contractorId: workOrders.contractorId,
};

registerDocType<WoDoc>(DOC_TYPE, {
  table: workOrders as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(workOrders).where(eq(workOrders.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(workOrders).where(eq(workOrders.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  async beforeSubmit(tx, doc) {
    const wo = await getWorkOrder(tx, doc.id);
    await saveWo(tx, doc.id, await prepareWo(tx, asInput(wo), wo.items.map((i) => i.rateItemId)));
  },
  /** A rate that differs from the contractor's card is approved only with the owner's reason (RATE_OVERRIDE_COMMENT_REQUIRED). */
  async beforeApprove(tx, doc, comment, actor) {
    const wo = await getWorkOrder(tx, doc.id);
    const overrides = wo.items.filter((i) => i.rateOverride);
    if (overrides.length === 0) return;
    if (!comment) {
      throw new DomainError('RATE_OVERRIDE_COMMENT_REQUIRED', 422, `${overrides.map((o) => o.description).join(', ')}: the rate differs from the rate card; say why it is agreed`);
    }
    await writeAudit(tx, {
      actor,
      action: 'approve_rate_override',
      entity: 'work_orders',
      entityId: doc.id,
      after: { comment, overrides: overrides.map((o) => ({ description: o.description, cardRatePaise: o.cardRatePaise, ratePaise: o.ratePaise })) },
    });
  },
  /** Issue: the next WO number of the order date's FY; no journal entry (a commitment, not a financial event). */
  async post(tx, doc) {
    const entryNo = await nextNumber(tx, WORK_ORDER_PREFIX, fyOf(doc.woDate));
    await tx.update(workOrders).set({ issuedAt: new Date(), workStatus: 'open' }).where(eq(workOrders.id, doc.id));
    return { entryNo, entryId: null };
  },
  async cancel(tx, doc) {
    const [mb] = await tx.select({ id: measurementBooks.id }).from(measurementBooks).where(and(eq(measurementBooks.workOrderId, doc.id), ne(measurementBooks.status, 'cancelled'))).limit(1);
    if (mb) throw new DomainError('WO_HAS_MEASUREMENTS', 409, 'Work is measured against this order; close it instead');
    const [ra] = await tx.select({ id: raBills.id }).from(raBills).where(and(eq(raBills.workOrderId, doc.id), ne(raBills.status, 'cancelled'))).limit(1);
    if (ra) throw new DomainError('WO_HAS_BILLS', 409, 'An RA bill is on this order; close it instead');
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: workOrders.id,
        status: workOrders.status,
        date: workOrders.woDate,
        amountPaise: workOrders.valuePaise,
        narration: sql<string>`${parties.name} || ' work order: ' || ${workOrders.title}`,
        projectId: workOrders.projectId,
        createdBy: workOrders.createdBy,
        createdAt: workOrders.createdAt,
      })
      .from(workOrders)
      .innerJoin(parties, eq(parties.id, workOrders.contractorId))
      .where(inArray(workOrders.status, statuses));
  },
});

/**
 * Work orders: contracts.manage drafts them; the office acts through the workflow (the owner
 * approves = issues); owner or manager closes and marks milestones. Supervisors read issued
 * orders of their projects without money, to measure against them.
 */
export async function workOrderRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('contracts.manage')];
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const approvers = [app.authenticate, requireRole('owner', 'manager')];

  const supervisorView = (user: AuthUser, wo: WorkOrderDetail) => {
    if (wo.status !== 'posted' || !user.projectIds.includes(wo.projectId)) throw forbidden();
    return woWithoutMoney(wo);
  };

  app.get('/api/work-orders', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const f = { status: q.status, contractorId: q.contractorId, projectId: q.projectId, open: q.open === 'true' };
    if (req.user.role === 'supervisor') {
      if (q.projectId) assertProjectAccess(req.user, q.projectId);
      const rows = await listWorkOrders(app.db, { ...f, status: 'posted', projectIds: req.user.projectIds });
      return rows.map((r) => omit(r, [...MONEY_HEADER, 'measuredPct']));
    }
    return listWorkOrders(app.db, f);
  });

  app.get('/api/work-orders/:id', { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    reply.header('cache-control', 'no-store');
    return app.db.transaction(
      async (tx) => {
        const wo = await getWorkOrder(tx, id);
        if (req.user.role === 'supervisor') return supervisorView(req.user, wo);
        return withPeople(tx, wo);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  });

  app.get('/api/work-orders/:id/quality-holds', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [wo] = await app.db.select({ id: workOrders.id, projectId: workOrders.projectId, contractorId: workOrders.contractorId }).from(workOrders).where(eq(workOrders.id, id));
    if (!wo) throw docNotFound();
    const stages = await app.db
      .select({ name: workOrderMilestones.name, status: workOrderMilestones.status })
      .from(workOrderMilestones)
      .where(eq(workOrderMilestones.workOrderId, id));
    const done = new Set(stages.filter((s) => s.status === 'achieved').map((s) => normalizeMilestone(s.name)));
    const gate = await qualityGateForWorkOrder(app.db, wo, stages.map((s) => s.name));
    return {
      failures: gate.failures.map(({ inspectionId, docNo, milestone, location, inspectionDate }) => ({
        inspectionId,
        docNo,
        milestone: milestone!,
        location,
        inspectionDate,
        // A stage marked done is billed, so its failure holds RA bills; otherwise it holds marking it done.
        stageDone: done.has(normalizeMilestone(milestone!)),
      })),
    };
  });

  app.post('/api/work-orders', { preHandler: writers }, async (req, reply) => {
    const body = woCreateSchema.parse(req.body);
    assertMayLinkJobLines(req.user, body.items);
    const expected = writeExpectation(req.headers, true),
      { audit } = actorAndAudit(req);
    assertOperator(req.user, expected.operatorId);
    const created = await app.db.transaction(async (tx) => {
      const actor = await currentWoActor(tx, req.user, expected.operatorId, 'manage');
      return createWorkOrder(tx, body, actor, audit);
    });
    return reply.status(201).send(await withPeople(app.db, created));
  });

  app.patch('/api/work-orders/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = woPatchSchema.parse(req.body);
    assertMayLinkJobLines(req.user, patch.items ?? []);
    const expected = writeExpectation(req.headers),
      { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const actor = await lockedWoActor(tx, id, req.user, expected, 'manage');
      return withPeople(tx, await updateWorkOrder(tx, id, patch, actor, audit));
    });
  });

  app.post('/api/work-orders/:id/close', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason, acknowledgePaise } = woCloseSchema.parse(req.body);
    const expected = writeExpectation(req.headers),
      { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const actor = await lockedWoActor(tx, id, req.user, expected, 'approve');
      await closeWorkOrder(tx, id, reason, actor, audit, acknowledgePaise);
      return withPeople(tx, await getWorkOrder(tx, id));
    });
  });

  app.post('/api/work-orders/:id/milestones/:milestoneId/achieve', { preHandler: approvers }, async (req) => {
    const { id, milestoneId } = milestoneParams.parse(req.params);
    const body = milestoneAchieveSchema.parse(req.body);
    const expected = writeExpectation(req.headers),
      { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const actor = await lockedWoActor(tx, id, req.user, expected, 'approve');
      await achieveMilestone(tx, id, milestoneId, body, actor, audit);
      return withPeople(tx, await getWorkOrder(tx, id));
    });
  });

  app.post('/api/work-orders/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const expected = writeExpectation(req.headers),
      { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const actor = await lockedWoActor(tx, id, req.user, expected, 'office');
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      return withPeople(tx, await getWorkOrder(tx, id));
    });
  });
}
