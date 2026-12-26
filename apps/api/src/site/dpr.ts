import type { FastifyInstance } from 'fastify';
import { and, asc, between, desc, eq, inArray, lt, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  ACTIONS,
  alignDay,
  ATTENDANCE_BACKDATE_DAYS,
  dateSchema,
  DOC_STATUSES,
  DPR_PREFIX,
  ERROR_MESSAGES,
  dprCreateSchema,
  dprPatchSchema,
  fyOf,
  hindranceResolveSchema,
  milliToQty,
  qtyToMilli,
  TRADE_UNIT_LABEL,
  trimQty,
  type AlignmentNorm,
  type DocStatus,
  type DprCreate,
  type DprPatch,
  type TradeUnit,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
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
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { materialNorms, workOrderItems, workOrders } from '../db/schema/contracts.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, jobLines } from '../db/schema/sales.js';
import { grnLines, grns, items, purchaseOrderLines, stockMovements } from '../db/schema/procurement.js';
import { dailyReports, dprAlignments, dprHindrances, dprManpower, dprMaterials, dprWork } from '../db/schema/site.js';
import { DomainError, isUniqueViolation, conflict } from '../errors.js';
import { actorAndAudit, qtyOut, type AuditInfo } from '../procurement/common.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';
import { lockRequest, requestFingerprint } from './requestIds.js';

const DOC_TYPE = 'dpr';
const UNIQUE_DAY = 'daily_reports_project_date_unique';
const idParams = z.object({ id: z.string().uuid() });
const hindranceParams = z.object({ id: z.string().uuid() });
const contextParams = z.object({ id: z.string().uuid(), date: dateSchema });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();

const listQuery = z.object({
  projectId: z.string().uuid().optional(),
  status: z.enum(DOC_STATUSES).optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});

// Versions must advance at the millisecond precision returned to browser editors.

const reportExists = (date: string) => new DomainError('DPR_EXISTS', 409, `This site already has a daily report for ${date}`);

function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// --- what the site did that day (read from attendance, deliveries and the stock ledger) --------------

/** Direct labour present (P or H) that day, by trade (the labourer's trade, else "General"). */
export async function directManpower(db: DbOrTx, projectId: string, date: string) {
  const rows = await db
    .select({ trade: sql<string>`coalesce(nullif(trim(${parties.trade}), ''), 'General')`, n: sql<number>`count(*)::int` })
    .from(attendance)
    .innerJoin(parties, eq(parties.id, attendance.partyId))
    .where(and(eq(attendance.projectId, projectId), eq(attendance.date, date), ne(attendance.status, 'A')))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  return rows.map((r) => ({ trade: r.trade, headcount: r.n }));
}

/** Deliveries recorded (posted GRNs) that day: accepted quantity per item. */
export async function receiptsOn(db: DbOrTx, projectId: string, date: string) {
  const rows = await db
    .select({
      grnId: grns.id,
      grnNo: grns.docNo,
      vendorName: parties.name,
      itemId: grnLines.itemId,
      itemName: items.name,
      uom: items.uom,
      received: grnLines.receivedQty,
      rejected: grnLines.rejectedQty,
      description: purchaseOrderLines.description,
    })
    .from(grnLines)
    .innerJoin(grns, eq(grns.id, grnLines.grnId))
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .innerJoin(items, eq(items.id, grnLines.itemId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, grnLines.poLineId))
    .where(and(eq(grns.projectId, projectId), eq(grns.grnDate, date), eq(grns.status, 'posted')))
    .orderBy(asc(grns.docNo), asc(grnLines.lineNo));
  return rows
    .filter((r) => qtyToMilli(r.received) > 0n)
    .map((r) => ({
      grnId: r.grnId,
      grnNo: r.grnNo,
      vendorName: r.vendorName,
      itemId: r.itemId,
      itemName: r.itemName,
      uom: r.uom,
      acceptedQty: milliToQty(qtyToMilli(r.received) - qtyToMilli(r.rejected)),
      rejectedQty: qtyOut(r.rejected)!,
    }));
}

/**
 * Review I-5: the movements a day's report reads: the day's issues, and returns to stock dated the
 * same day of an issue of that day. A return of an earlier day's issue belongs to that day's
 * report and is not taken off here; the material check reads the stock record itself.
 */
const issuedBack = alias(stockMovements, 'issued_back');
function dayMovements(projectId: string, date: string) {
  return and(
    eq(stockMovements.projectId, projectId),
    eq(stockMovements.date, date),
    sql`(${stockMovements.type} = 'ISSUE' or (${stockMovements.type} = 'RETURN' and ${issuedBack.date} = ${date}))`,
  );
}
const issuedSum = sql<string>`coalesce(-sum(${stockMovements.qty}) filter (where ${stockMovements.type} = 'ISSUE'), 0)::numeric(14,3)::text`;
const returnedSum = sql<string>`coalesce(sum(${stockMovements.qty}) filter (where ${stockMovements.type} = 'RETURN'), 0)::numeric(14,3)::text`;
const netSum = sql<string>`(-sum(${stockMovements.qty}))::numeric(14,3)::text`;

/**
 * The day's issues from site stock per item, net of the same day's returns (review I-5): `qty` is
 * what stayed with the work, with `issuedQty` and `returnedQty` beside it ("20 issued, 8 returned").
 */
export async function issuesOn(db: DbOrTx, projectId: string, date: string) {
  const rows = await db
    .select({
      itemId: stockMovements.itemId,
      itemName: items.name,
      uom: items.uom,
      qty: netSum,
      issuedQty: issuedSum,
      returnedQty: returnedSum,
    })
    .from(stockMovements)
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .leftJoin(issuedBack, eq(issuedBack.id, stockMovements.returnsMovementId))
    .where(dayMovements(projectId, date))
    .groupBy(stockMovements.itemId, items.name, items.uom)
    .orderBy(asc(items.name));
  return rows
    .filter((r) => qtyToMilli(r.qty) > 0n)
    .map(({ issuedQty, returnedQty, ...r }) => ({
      ...r,
      qty: qtyOut(r.qty)!,
      ...(qtyToMilli(returnedQty) > 0n ? { issuedQty: qtyOut(issuedQty)!, returnedQty: qtyOut(returnedQty)! } : {}),
    }));
}

/**
 * The same day's issues split by who was given the material and for which of their work orders
 * (Pass 8, 3.1): one entry per item, contractor and order named at issue (null: direct work, or
 * an older issue that named no order), by item name, the named contractors first. Review I-5: net
 * of the same day's returns (a return keeps its issue's contractor and order), so the report's
 * pre-filled rows are what was used; an entry fully returned is left out.
 */
export async function issuesByContractorOn(db: DbOrTx, projectId: string, date: string) {
  const rows = await db
    .select({
      itemId: stockMovements.itemId,
      contractorId: stockMovements.contractorId,
      workOrderId: stockMovements.workOrderId,
      workOrderNo: workOrders.docNo,
      qty: netSum,
      issuedQty: issuedSum,
      returnedQty: returnedSum,
    })
    .from(stockMovements)
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .leftJoin(parties, eq(parties.id, stockMovements.contractorId))
    .leftJoin(workOrders, eq(workOrders.id, stockMovements.workOrderId))
    .leftJoin(issuedBack, eq(issuedBack.id, stockMovements.returnsMovementId))
    .where(dayMovements(projectId, date))
    .groupBy(stockMovements.itemId, items.name, stockMovements.contractorId, parties.name, stockMovements.workOrderId, workOrders.docNo)
    .orderBy(asc(items.name), sql`${stockMovements.contractorId} is null`, asc(parties.name), sql`${workOrders.docNo} nulls last`);
  return rows
    .filter((r) => qtyToMilli(r.qty) > 0n)
    .map((r) => ({
      itemId: r.itemId,
      contractorId: r.contractorId,
      workOrderId: r.workOrderId,
      workOrderNo: r.workOrderNo,
      qty: qtyOut(r.qty)!,
      ...(qtyToMilli(r.returnedQty) > 0n ? { issuedQty: qtyOut(r.issuedQty)!, returnedQty: qtyOut(r.returnedQty)! } : {}),
    }));
}

/**
 * What "Start from the last report" copies: the latest submitted (or reviewed) report of the
 * site before `date`: its contractor crews with headcounts, the machinery, and the work lines
 * without quantities. Never photos, weather, blockers or material.
 */
export async function previousReport(db: DbOrTx, projectId: string, date: string) {
  const [last] = await db
    .select({ id: dailyReports.id, date: dailyReports.reportDate, machinery: dailyReports.machinery })
    .from(dailyReports)
    .where(and(eq(dailyReports.projectId, projectId), lt(dailyReports.reportDate, date), inArray(dailyReports.status, ['submitted', 'posted'])))
    .orderBy(desc(dailyReports.reportDate))
    .limit(1);
  if (!last) return null;
  const crews = await db
    .select({ contractorId: dprManpower.contractorId, trade: dprManpower.trade, headcount: dprManpower.headcount })
    .from(dprManpower)
    .where(and(eq(dprManpower.dprId, last.id), eq(dprManpower.source, 'contractor')))
    .orderBy(asc(dprManpower.lineNo));
  const workLines = await db
    .select({ woItemId: dprWork.woItemId, description: dprWork.activity })
    .from(dprWork)
    .where(eq(dprWork.dprId, last.id))
    .orderBy(asc(dprWork.lineNo));
  return { date: last.date, crews: crews.map((c) => ({ ...c, contractorId: c.contractorId! })), machinery: last.machinery, workLines };
}

/**
 * Pass 12, 1.7: the lines of the site's trade works jobs (bookings not cancelled), to pick a work row
 * from. No rate or amount.
 */
async function jobLinesOnSite(db: DbOrTx, projectId: string) {
  const rows = await db
    .select({ id: jobLines.id, bookingNo: bookings.bookingNo, lineNo: jobLines.lineNo, trade: jobLines.trade, description: jobLines.description, unit: jobLines.unit })
    .from(jobLines)
    .innerJoin(bookings, eq(bookings.id, jobLines.bookingId))
    .where(and(eq(bookings.projectId, projectId), ne(bookings.stage, 'cancelled')))
    .orderBy(asc(bookings.bookingNo), asc(jobLines.lineNo));
  return rows.map((r) => ({ ...r, unitLabel: TRADE_UNIT_LABEL[r.unit as TradeUnit] }));
}

// --- preparing a report -------------------------------------------------------------------------------

interface PreparedDpr {
  header: { projectId: string; reportDate: string; weather: string; weatherNote: string | null; machinery: string | null; notes: string | null };
  manpower: Array<Omit<typeof dprManpower.$inferInsert, 'id' | 'dprId'>>;
  work: Array<Omit<typeof dprWork.$inferInsert, 'id' | 'dprId'>>;
  materials: Array<Omit<typeof dprMaterials.$inferInsert, 'id' | 'dprId'>>;
  hindrances: Array<Omit<typeof dprHindrances.$inferInsert, 'id' | 'dprId'> & { sourceId?: string }>;
}

/**
 * Checks a report against the masters: an active project the user is on, dated today or
 * back (supervisors at most ATTENDANCE_BACKDATE_DAYS), contractors that are active contractor
 * parties (BAD_CONTRACTOR), scope lines of this project's issued work orders (BAD_WO_ITEM; the
 * contractor follows the order, CONTRACTOR_MISMATCH if another is named), norms in the unit of
 * the work (NORM_UOM_MISMATCH; a scope line's norm is the default), known items.
 */
async function prepareDpr(db: DbOrTx, input: DprCreate, user: AuthUser, storedOrders: ReadonlySet<string> = new Set()): Promise<PreparedDpr> {
  assertProjectAccess(user, input.projectId);
  const [project] = await db.select().from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  const today = todayIst();
  if (input.reportDate > today) throw new DomainError('FUTURE_DATE', 422, 'A daily report cannot be for a future date');
  if (user.role === 'supervisor' && input.reportDate < minusDays(today, ATTENDANCE_BACKDATE_DAYS)) {
    throw new DomainError('BACKDATE_NOT_ALLOWED', 403, `Reports more than ${ATTENDANCE_BACKDATE_DAYS} days old can only be written by a manager or the owner`);
  }

  const contractorIds = [...new Set([...input.manpower.map((m) => m.contractorId), ...input.work.map((w) => w.contractorId), ...input.materials.map((m) => m.contractorId)].filter((x): x is string => !!x))];
  const contractors = contractorIds.length ? await db.select().from(parties).where(inArray(parties.id, contractorIds)) : [];
  for (const id of contractorIds) {
    const c = contractors.find((p) => p.id === id);
    if (!c || c.type !== 'contractor' || !c.active) throw new DomainError('BAD_CONTRACTOR', 422, 'A contractor on the report is unknown or inactive');
  }

  const woItemIds = [...new Set(input.work.map((w) => w.woItemId).filter((x): x is string => !!x))];
  const woRows = woItemIds.length
    ? await db
        .select({ id: workOrderItems.id, normId: workOrderItems.normId, uom: workOrderItems.uom, contractorId: workOrders.contractorId, projectId: workOrders.projectId, status: workOrders.status })
        .from(workOrderItems)
        .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
        .where(inArray(workOrderItems.id, woItemIds))
    : [];
  const woById = new Map(woRows.map((r) => [r.id, r]));

  const normIds = [...new Set([...input.work.map((w) => w.normId), ...woRows.map((w) => w.normId)].filter((x): x is string => !!x))];
  const norms = normIds.length ? await db.select().from(materialNorms).where(inArray(materialNorms.id, normIds)) : [];
  const normById = new Map(norms.map((n) => [n.id, n]));

  // Pass 12, 1.7: a row on a job line takes the line's unit; the line must be on a live job of this site.
  const jobLineIds = [...new Set(input.work.map((w) => w.jobLineId?.toLowerCase()).filter((x): x is string => !!x))];
  const jobLineRows = jobLineIds.length
    ? await db
        .select({ id: jobLines.id, unit: jobLines.unit, projectId: bookings.projectId, stage: bookings.stage })
        .from(jobLines)
        .innerJoin(bookings, eq(bookings.id, jobLines.bookingId))
        .where(inArray(jobLines.id, jobLineIds))
    : [];
  const jobLineById = new Map(jobLineRows.map((r) => [r.id, r]));

  const work = input.work.map((w, n) => {
    let contractorId = w.contractorId ?? null;
    let normId = w.normId;
    if (w.jobLineId) {
      const line = jobLineById.get(w.jobLineId.toLowerCase());
      if (!line || line.projectId !== input.projectId || line.stage === 'cancelled') {
        throw new DomainError('UNKNOWN_REFERENCE', 422, `Work row ${n + 1}: that line is not on a job of this site`);
      }
      w = { ...w, jobLineId: line.id, uom: w.qty ? TRADE_UNIT_LABEL[line.unit as TradeUnit] : null };
    }
    if (w.woItemId) {
      const wi = woById.get(w.woItemId);
      if (!wi || wi.projectId !== input.projectId || wi.status !== 'posted') {
        throw new DomainError('BAD_WO_ITEM', 422, `Work row ${n + 1}: the scope line must be on an issued work order of this site`);
      }
      if (contractorId && contractorId !== wi.contractorId) throw new DomainError('CONTRACTOR_MISMATCH', 422, `Work row ${n + 1}: that scope line is another contractor's`);
      contractorId = wi.contractorId;
      if (normId === undefined) normId = wi.normId;
    }
    if (normId) {
      const norm = normById.get(normId);
      if (!norm) throw new DomainError('UNKNOWN_NORM', 422, `Work row ${n + 1}: unknown material norm`);
      if (!w.qty) throw new DomainError('QTY_REQUIRED', 422, `Work row ${n + 1}: give the quantity done to check it against ${norm.name}`);
      if (w.uom?.toLowerCase() !== norm.activityUom.toLowerCase()) {
        throw new DomainError('NORM_UOM_MISMATCH', 422, `Work row ${n + 1}: ${norm.name} is per ${norm.activityUom}, not ${w.uom}`);
      }
    }
    return {
      lineNo: n + 1,
      activity: w.activity,
      location: w.location ?? null,
      qty: w.qty ?? null,
      uom: w.uom ?? null,
      pctComplete: w.pctComplete ?? null,
      woItemId: w.woItemId ?? null,
      contractorId,
      normId: normId ?? null,
      jobLineId: w.jobLineId ?? null,
    };
  });

  // Pass 8, 3.1: a material row may name one of its contractor's open orders on the site. Review
  // M-10: an order this draft already names stays allowed after it is closed, so the draft saves.
  const named = input.materials.filter((m) => m.workOrderId);
  const siteOrders = named.length || input.materials.some((m) => m.contractorId)
    ? await db
        .select({ id: workOrders.id, contractorId: workOrders.contractorId, open: sql<boolean>`${workOrders.workStatus} = 'open'` })
        .from(workOrders)
        .where(and(eq(workOrders.projectId, input.projectId), eq(workOrders.status, 'posted')))
    : [];
  const openOrders = siteOrders.filter((o) => o.open);
  const materialOrder = (m: DprCreate['materials'][number]): string | null => {
    if (m.workOrderId) {
      const wo = siteOrders.find((o) => o.id === m.workOrderId!.toLowerCase() && (o.open || storedOrders.has(o.id)));
      if (!m.contractorId || !wo || wo.contractorId !== m.contractorId.toLowerCase()) {
        throw new DomainError('WORK_ORDER_NOT_CONTRACTORS', 422, ERROR_MESSAGES.WORK_ORDER_NOT_CONTRACTORS);
      }
      return wo.id;
    }
    // Filled in when the contractor has only one open order here; otherwise "given without an order".
    const theirs = m.contractorId ? openOrders.filter((o) => o.contractorId === m.contractorId!.toLowerCase()) : [];
    return theirs.length === 1 ? theirs[0]!.id : null;
  };
  const materials = input.materials.map((m, n) => ({ lineNo: n + 1, itemId: m.itemId, qty: m.qty, contractorId: m.contractorId ?? null, workOrderId: materialOrder(m), note: m.note ?? null }));

  const itemIds = [...new Set(input.materials.map((m) => m.itemId))];
  if (itemIds.length) {
    const found = await db.select({ id: items.id }).from(items).where(inArray(items.id, itemIds));
    if (found.length !== itemIds.length) throw new DomainError('UNKNOWN_ITEM', 422, 'Unknown item');
  }

  return {
    header: {
      projectId: input.projectId,
      reportDate: input.reportDate,
      weather: input.weather,
      weatherNote: input.weatherNote ?? null,
      machinery: input.machinery ?? null,
      notes: input.notes ?? null,
    },
    manpower: input.manpower.map((m, n) => ({ lineNo: n + 1, source: 'contractor' as const, contractorId: m.contractorId, trade: m.trade, headcount: m.headcount, note: m.note ?? null })),
    work,
    materials,
    hindrances: input.hindrances.map((h, n) => ({
      sourceId: h.id?.toLowerCase(),
      lineNo: n + 1,
      category: h.category,
      description: h.description,
      hoursLost: h.hoursLost == null ? null : h.hoursLost.toFixed(1),
    })),
  };
}

async function writeChildren(tx: Tx, id: string, p: PreparedDpr) {
  const old = await tx.select().from(dprHindrances).where(eq(dprHindrances.dprId, id)).orderBy(asc(dprHindrances.lineNo));
  const byId = new Map(old.map(row => [row.id, row]));
  const explicit = new Set<string>(), used = new Set<string>();
  const key = (row: { category: string; description: string }) => JSON.stringify([row.category, row.description]);
  const unkeyed = new Map<string, number>();
  for (const row of p.hindrances) {
    if (row.sourceId) {
      if (!byId.has(row.sourceId) || explicit.has(row.sourceId)) {
        throw conflict('DPR_HINDRANCE_CHANGED');
      }
      explicit.add(row.sourceId);
    } else unkeyed.set(key(row), (unkeyed.get(key(row)) ?? 0) + 1);
  }
  const locked = () => new DomainError('DPR_HINDRANCE_LOCKED', 409, 'Keep the saved resolved blocker unchanged. Add a separate blocker for a new situation.');
  const rows = p.hindrances.map(({ sourceId, ...row }) => {
    let prior = sourceId ? byId.get(sourceId) : undefined;
    if (!sourceId) {
      // Installed clients omit IDs. Only an unambiguous, unused row may retain its resolution.
      const candidates = old.filter(previous => !explicit.has(previous.id) && !used.has(previous.id) && key(previous) === key(row));
      if (candidates.some(previous => previous.status === 'resolved') && (candidates.length !== 1 || unkeyed.get(key(row)) !== 1)) {
        throw new DomainError('DPR_HINDRANCE_ID_REQUIRED', 409, 'Duplicate blockers need their saved references. Reload the report before saving; the saved report is unchanged.');
      }
      if (candidates.length === 1) prior = candidates[0];
    }
    if (prior) used.add(prior.id);
    if (prior?.status === 'resolved') {
      if (row.category !== prior.category || row.description !== prior.description || row.hoursLost !== prior.hoursLost) throw locked();
      return { ...row, dprId: id, status: 'resolved' as const, resolvedAt: prior.resolvedAt, resolvedBy: prior.resolvedBy, resolutionNote: prior.resolutionNote };
    }
    return { ...row, dprId: id };
  });
  if (old.some(row => row.status === 'resolved' && !used.has(row.id))) throw locked();
  for (const t of [dprManpower, dprWork, dprMaterials, dprHindrances] as const) await tx.delete(t).where(eq(t.dprId, id));
  if (p.manpower.length) await tx.insert(dprManpower).values(p.manpower.map((r) => ({ ...r, dprId: id })));
  if (p.work.length) await tx.insert(dprWork).values(p.work.map((r) => ({ ...r, dprId: id })));
  if (p.materials.length) await tx.insert(dprMaterials).values(p.materials.map((r) => ({ ...r, dprId: id })));
  if (rows.length) await tx.insert(dprHindrances).values(rows);
}

/** The contractor alignment of a report from its stored rows (shared alignDay). */
async function computeAlignment(db: DbOrTx, dprId: string) {
  const work = await db.select().from(dprWork).where(eq(dprWork.dprId, dprId));
  const mats = await db.select().from(dprMaterials).where(eq(dprMaterials.dprId, dprId));
  const normIds = [...new Set(work.map((w) => w.normId).filter((x): x is string => !!x))];
  const norms = normIds.length ? await db.select().from(materialNorms).where(inArray(materialNorms.id, normIds)) : [];
  const map = new Map<string, AlignmentNorm>(
    norms.map((n) => [n.id, { id: n.id, name: n.name, activityUom: n.activityUom, itemId: n.itemId, qtyPerUnit: qtyOut(n.qtyPerUnit)!, tolerancePct: Number(n.tolerancePct) }]),
  );
  const rows = alignDay(
    work.map((w) => ({ contractorId: w.contractorId, qty: w.qty ? qtyOut(w.qty) : null, normId: w.normId })),
    mats.map((m) => ({ contractorId: m.contractorId, itemId: m.itemId, qty: qtyOut(m.qty)! })),
    map,
  );
  return rows.map((r) => ({ ...r, normNames: r.normIds.map((id) => map.get(id)!.name).join(', ') }));
}

/** A report with every section, what the site received and issued that day, alignment and history. */
export async function getDpr(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: dailyReports.id,
      docNo: dailyReports.docNo,
      projectId: dailyReports.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      reportDate: dailyReports.reportDate,
      weather: dailyReports.weather,
      weatherNote: dailyReports.weatherNote,
      machinery: dailyReports.machinery,
      notes: dailyReports.notes,
      status: dailyReports.status,
      submittedAt: dailyReports.submittedAt,
      reviewedAt: dailyReports.reviewedAt,
      createdBy: dailyReports.createdBy,
      createdAt: dailyReports.createdAt,
      updatedAt: dailyReports.updatedAt,
    })
    .from(dailyReports)
    .innerJoin(projects, eq(projects.id, dailyReports.projectId))
    .where(eq(dailyReports.id, id));
  if (!h) throw docNotFound();
  const draft = h.status === 'draft';
  const stored = await db.select().from(dprManpower).where(eq(dprManpower.dprId, id)).orderBy(asc(dprManpower.lineNo));
  const names = new Map(
    (await db.select({ id: parties.id, name: parties.name }).from(parties).where(eq(parties.type, 'contractor'))).map((p) => [p.id, p.name]),
  );
  const direct = draft
    ? (await directManpower(db, h.projectId, h.reportDate)).map((d) => ({ source: 'direct' as const, contractorId: null, contractorName: null, trade: d.trade, headcount: d.headcount, note: null, live: true }))
    : stored.filter((m) => m.source === 'direct').map((m) => ({ source: m.source, contractorId: null, contractorName: null, trade: m.trade, headcount: m.headcount, note: m.note, live: false }));
  const contractorRows = stored
    .filter((m) => m.source === 'contractor')
    .map((m) => ({ source: m.source, contractorId: m.contractorId, contractorName: names.get(m.contractorId!) ?? null, trade: m.trade, headcount: m.headcount, note: m.note, live: false }));
  const work = await db
    .select({
      lineNo: dprWork.lineNo,
      activity: dprWork.activity,
      location: dprWork.location,
      qty: dprWork.qty,
      uom: dprWork.uom,
      pctComplete: dprWork.pctComplete,
      woItemId: dprWork.woItemId,
      woItemDescription: workOrderItems.description,
      woNo: workOrders.docNo,
      contractorId: dprWork.contractorId,
      normId: dprWork.normId,
      normName: materialNorms.name,
      jobLineId: dprWork.jobLineId,
      jobLineNo: jobLines.lineNo,
      jobLineDescription: jobLines.description,
    })
    .from(dprWork)
    .leftJoin(jobLines, eq(jobLines.id, dprWork.jobLineId))
    .leftJoin(workOrderItems, eq(workOrderItems.id, dprWork.woItemId))
    .leftJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
    .leftJoin(materialNorms, eq(materialNorms.id, dprWork.normId))
    .where(eq(dprWork.dprId, id))
    .orderBy(asc(dprWork.lineNo));
  const materials = await db
    .select({ lineNo: dprMaterials.lineNo, itemId: dprMaterials.itemId, itemName: items.name, uom: items.uom, qty: dprMaterials.qty, contractorId: dprMaterials.contractorId, workOrderId: dprMaterials.workOrderId, workOrderNo: workOrders.docNo, note: dprMaterials.note })
    .from(dprMaterials)
    .innerJoin(items, eq(items.id, dprMaterials.itemId))
    .leftJoin(workOrders, eq(workOrders.id, dprMaterials.workOrderId))
    .where(eq(dprMaterials.dprId, id))
    .orderBy(asc(dprMaterials.lineNo));
  const hindrances = await db.select().from(dprHindrances).where(eq(dprHindrances.dprId, id)).orderBy(asc(dprHindrances.lineNo));
  const itemNames = new Map((await db.select({ id: items.id, name: items.name, uom: items.uom }).from(items)).map((i) => [i.id, i]));
  const alignmentRows = draft
    ? (await computeAlignment(db, id)).map((r) => ({ ...r, live: true }))
    : (await db.select().from(dprAlignments).where(eq(dprAlignments.dprId, id))).map((r) => ({
        contractorId: r.contractorId,
        itemId: r.itemId,
        normNames: r.normNames ?? '',
        workQty: qtyOut(r.workQty)!,
        expectedQty: qtyOut(r.expectedQty)!,
        actualQty: qtyOut(r.actualQty)!,
        varianceBps: r.varianceBps,
        toleranceBps: r.toleranceBps,
        flag: r.flag,
        live: false,
      }));
  return {
    ...h,
    manpower: [...direct, ...contractorRows],
    totalHeadcount: [...direct, ...contractorRows].reduce((s, m) => s + m.headcount, 0),
    work: work.map((w) => ({ ...w, qty: qtyOut(w.qty), contractorName: w.contractorId ? names.get(w.contractorId) ?? null : null })),
    materials: materials.map((m) => ({ ...m, qty: qtyOut(m.qty)!, contractorName: m.contractorId ? names.get(m.contractorId) ?? null : null })),
    hindrances: hindrances.map((x) => ({ id: x.id, lineNo: x.lineNo, category: x.category, description: x.description, hoursLost: x.hoursLost, status: x.status, resolvedAt: x.resolvedAt, resolutionNote: x.resolutionNote })),
    alignment: alignmentRows.map((r) => ({
      ...r,
      contractorName: r.contractorId ? names.get(r.contractorId) ?? null : null,
      itemName: itemNames.get(r.itemId)?.name ?? '',
      uom: itemNames.get(r.itemId)?.uom ?? '',
    })),
    received: await receiptsOn(db, h.projectId, h.reportDate),
    issued: await issuesOn(db, h.projectId, h.reportDate),
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type DprDetail = Awaited<ReturnType<typeof getDpr>>;

/** Reports newest first, with headline counts. */
export async function listDprs(db: DbOrTx, f: { projectId?: string; status?: DocStatus; from?: string; to?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(dailyReports.status, f.status) : ne(dailyReports.status, 'cancelled'),
    f.projectId ? eq(dailyReports.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(dailyReports.projectId, f.projectIds) : undefined,
    f.from && f.to ? between(dailyReports.reportDate, f.from, f.to) : undefined,
  ];
  return db
    .select({
      id: dailyReports.id,
      docNo: dailyReports.docNo,
      projectId: dailyReports.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      reportDate: dailyReports.reportDate,
      weather: dailyReports.weather,
      status: dailyReports.status,
      createdBy: dailyReports.createdBy,
      createdAt: dailyReports.createdAt,
      headcount: sql<number>`case when ${dailyReports.status} = 'draft' then
        (select coalesce(sum(m.headcount), 0)::int from ${dprManpower} m where m.dpr_id = "daily_reports"."id" and m.source = 'contractor')
        + (select count(*)::int from ${attendance} a where a.project_id = "daily_reports"."project_id" and a.date = "daily_reports"."report_date" and a.status <> 'A')
        else (select coalesce(sum(m.headcount), 0)::int from ${dprManpower} m where m.dpr_id = "daily_reports"."id") end`,
      workCount: sql<number>`(select count(*)::int from ${dprWork} w where w.dpr_id = "daily_reports"."id")`,
      activities: sql<string | null>`(select string_agg(w.activity, ', ' order by w.line_no) from ${dprWork} w where w.dpr_id = "daily_reports"."id")`,
      openHindrances: sql<number>`(select count(*)::int from ${dprHindrances} h where h.dpr_id = "daily_reports"."id" and h.status = 'open')`,
      flaggedAlignments: sql<number>`(select count(*)::int from ${dprAlignments} a where a.dpr_id = "daily_reports"."id" and a.flag in ('over', 'under', 'no_issue'))`,
      photoCount: sql<number>`(select count(*)::int from attachments f where f.doc_type = 'dpr' and f.doc_id = "daily_reports"."id")`,
    })
    .from(dailyReports)
    .innerJoin(projects, eq(projects.id, dailyReports.projectId))
    .where(and(...conds))
    .orderBy(desc(dailyReports.reportDate), asc(projects.code))
    .limit(500);
}

function asInput(d: DprDetail): DprCreate {
  return {
    projectId: d.projectId,
    reportDate: d.reportDate,
    weather: d.weather as DprCreate['weather'],
    weatherNote: d.weatherNote,
    machinery: d.machinery,
    notes: d.notes,
    manpower: d.manpower.filter((m) => m.source === 'contractor').map((m) => ({ contractorId: m.contractorId!, trade: m.trade, headcount: m.headcount, note: m.note })),
    work: d.work.map((w) => ({ activity: w.activity, location: w.location, qty: w.qty ? trimQty(w.qty) : null, uom: w.uom, pctComplete: w.pctComplete, woItemId: w.woItemId, contractorId: w.contractorId, normId: w.normId, jobLineId: w.jobLineId })),
    materials: d.materials.map((m) => ({ itemId: m.itemId, qty: trimQty(m.qty), contractorId: m.contractorId, workOrderId: m.workOrderId, note: m.note })),
    hindrances: d.hindrances.map((x) => ({ id: x.id, category: x.category as DprCreate['hindrances'][number]['category'], description: x.description, hoursLost: x.hoursLost == null ? null : Number(x.hoursLost) })),
  };
}

const snapshot = (d: DprDetail) => ({ ...d, attachments: undefined, history: undefined, received: undefined, issued: undefined });

/**
 * Pass 13, 1.1: with a request id (the phone's outbox), a resend of the same body returns the first
 * report with `replayed: true`; another body under the same id is refused (DPR_REQUEST_CHANGED).
 * Without one it saves as before and the answer has no `replayed`.
 */
export async function createDpr(tx: Tx, input: DprCreate, user: AuthUser, audit: AuditInfo = {}): Promise<DprDetail & { replayed?: boolean }> {
  const { requestId, ...fields } = input;
  let fingerprint: string | null = null;
  if (requestId) {
    assertProjectAccess(user, input.projectId);
    fingerprint = requestFingerprint(user.id, fields);
    await lockRequest(tx, 'dpr_request', user.id, requestId);
    const [first] = await tx
      .select({ id: dailyReports.id, fingerprint: dailyReports.requestFingerprint })
      .from(dailyReports)
      .where(and(eq(dailyReports.createdBy, user.id), eq(dailyReports.requestId, requestId)));
    if (first) {
      if (first.fingerprint !== fingerprint) throw conflict('DPR_REQUEST_CHANGED');
      return { ...(await getDpr(tx, first.id)), replayed: true };
    }
  }
  const p = await prepareDpr(tx, fields, user);
  let id: string;
  try {
    const [row] = await tx
      .insert(dailyReports)
      .values({ ...p.header, createdBy: user.id, requestId: requestId ?? null, requestFingerprint: fingerprint })
      .returning({ id: dailyReports.id });
    id = row!.id;
  } catch (err) {
    if (isUniqueViolation(err, UNIQUE_DAY)) throw reportExists(input.reportDate);
    throw err;
  }
  await writeChildren(tx, id, p);
  const after = await getDpr(tx, id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'daily_reports', entityId: id, after: snapshot(after) });
  return requestId ? { ...after, replayed: false } : after;
}

/** Edits a draft report (its writer only); each section given replaces that section. */
export async function updateDpr(tx: Tx, id: string, patch: DprPatch, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(dailyReports).where(eq(dailyReports.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} report cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the writer can edit a draft report');
  assertProjectAccess(user, locked.projectId);
  const { expectedUpdatedAt, ...changes } = patch;
  // The daily report form has always sent its saved version; a page without one predates it.
  if (!expectedUpdatedAt) throw conflict('DPR_OUTDATED', 'DPR_CHANGED');
  if (revisionChanged(expectedUpdatedAt, locked.updatedAt)) throw conflict('DPR_CHANGED');
  const before = await getDpr(tx, id);
  const merged = dprCreateSchema.parse({ ...asInput(before), ...changes });
  const stored = new Set(before.materials.map((m) => m.workOrderId).filter((x): x is string => !!x));
  const p = await prepareDpr(tx, merged, user, stored);
  await tx.update(dailyReports).set({ ...p.header, updatedAt: nextRevision(dailyReports.updatedAt) }).where(eq(dailyReports.id, id));
  await writeChildren(tx, id, p);
  const after = await getDpr(tx, id);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'update', entity: 'daily_reports', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/** Marks a blocker resolved (the office, or a supervisor on the site). */
export async function resolveHindrance(tx: Tx, hindranceId: string, note: string | null, user: AuthUser, audit: AuditInfo = {}) {
  // Draft editing locks the report before replacing its sections. Resolve in the same order.
  const [reference] = await tx.select({ dprId: dprHindrances.dprId }).from(dprHindrances).where(eq(dprHindrances.id, hindranceId));
  if (!reference) throw new DomainError('HINDRANCE_NOT_FOUND', 404, 'Blocker not found');
  const [report] = await tx.select({ projectId: dailyReports.projectId, status: dailyReports.status }).from(dailyReports).where(eq(dailyReports.id, reference.dprId)).for('update');
  if (!report) throw new DomainError('HINDRANCE_NOT_FOUND', 404, 'Blocker not found');
  assertProjectAccess(user, report.projectId);
  if (report.status === 'cancelled') throw new DomainError('INVALID_TRANSITION', 409, 'The report was discarded');
  const [h] = await tx.select().from(dprHindrances).where(and(eq(dprHindrances.id, hindranceId), eq(dprHindrances.dprId, reference.dprId))).for('update');
  if (!h) throw new DomainError('HINDRANCE_NOT_FOUND', 404, 'Blocker not found');
  if (h.status === 'resolved') throw new DomainError('INVALID_TRANSITION', 409, 'This blocker is already resolved');
  await tx.update(dprHindrances).set({ status: 'resolved', resolvedAt: new Date(), resolvedBy: user.id, resolutionNote: note }).where(eq(dprHindrances.id, hindranceId));
  await tx.update(dailyReports).set({ updatedAt: nextRevision(dailyReports.updatedAt) }).where(eq(dailyReports.id, reference.dprId));
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'resolve', entity: 'dpr_hindrances', entityId: hindranceId, before: { status: 'open' }, after: { status: 'resolved', note } });
  return reference.dprId;
}

/** Blockers still open on a site, oldest first (carried into the next report). */
export async function openHindrances(db: DbOrTx, projectId: string) {
  return db
    .select({
      id: dprHindrances.id,
      dprId: dprHindrances.dprId,
      reportDate: dailyReports.reportDate,
      category: dprHindrances.category,
      description: dprHindrances.description,
      hoursLost: dprHindrances.hoursLost,
    })
    .from(dprHindrances)
    .innerJoin(dailyReports, eq(dailyReports.id, dprHindrances.dprId))
    .where(and(eq(dailyReports.projectId, projectId), eq(dprHindrances.status, 'open'), inArray(dailyReports.status, ['submitted', 'posted'])))
    .orderBy(asc(dailyReports.reportDate), asc(dprHindrances.lineNo));
}

type DprDoc = WorkflowDoc & { reportDate: string; docNo: string | null };

const docColumns = {
  id: dailyReports.id,
  status: dailyReports.status,
  date: dailyReports.reportDate,
  reportDate: dailyReports.reportDate,
  docNo: dailyReports.docNo,
  projectId: dailyReports.projectId,
  createdBy: dailyReports.createdBy,
};

registerDocType<DprDoc>(DOC_TYPE, {
  table: dailyReports as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(dailyReports).where(eq(dailyReports.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(dailyReports).where(eq(dailyReports.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  /**
   * Submit: at least one site photo (PHOTO_REQUIRED) and one work row or hindrance
   * (EMPTY_REPORT); material allocated to contractors no more than was issued that day
   * (MATERIAL_NOT_ISSUED). Direct labour is taken from attendance, the alignment is worked
   * out and stored, and the report takes its DPR number on first submit.
   */
  async beforeSubmit(tx, doc) {
    const d = await getDpr(tx, doc.id);
    if (d.work.length === 0 && d.hindrances.length === 0) throw new DomainError('EMPTY_REPORT', 422, 'Add the work done today, or what held it up');
    if (!(await hasAttachment(tx, DOC_TYPE, doc.id))) throw new DomainError('PHOTO_REQUIRED', 422, 'Add at least one site photo before submitting the report');
    const issued = new Map(d.issued.map((i) => [i.itemId, qtyToMilli(i.qty)]));
    const used = new Map<string, bigint>();
    for (const m of d.materials) used.set(m.itemId, (used.get(m.itemId) ?? 0n) + qtyToMilli(m.qty));
    for (const [itemId, q] of used) {
      const got = issued.get(itemId) ?? 0n;
      if (q > got) {
        const m = d.materials.find((x) => x.itemId === itemId)!;
        throw new DomainError('MATERIAL_NOT_ISSUED', 422, `${m.itemName}: ${trimQty(milliToQty(q))} ${m.uom} allocated but only ${trimQty(milliToQty(got))} ${m.uom} was issued from site stock that day`);
      }
    }
    await tx.delete(dprManpower).where(and(eq(dprManpower.dprId, doc.id), eq(dprManpower.source, 'direct')));
    const direct = await directManpower(tx, d.projectId, d.reportDate);
    const base = d.manpower.filter((m) => m.source === 'contractor').length;
    if (direct.length) {
      await tx.insert(dprManpower).values(direct.map((r, n) => ({ dprId: doc.id, lineNo: base + n + 1, source: 'direct' as const, contractorId: null, trade: r.trade, headcount: r.headcount })));
    }
    await tx.delete(dprAlignments).where(eq(dprAlignments.dprId, doc.id));
    const rows = await computeAlignment(tx, doc.id);
    if (rows.length) {
      await tx.insert(dprAlignments).values(
        rows.map((r) => ({
          dprId: doc.id,
          contractorId: r.contractorId,
          itemId: r.itemId,
          normNames: r.normNames || null,
          workQty: r.workQty,
          expectedQty: r.expectedQty,
          actualQty: r.actualQty,
          varianceBps: r.varianceBps,
          toleranceBps: r.toleranceBps,
          flag: r.flag,
        })),
      );
    }
    const set: Record<string, unknown> = { submittedAt: new Date() };
    if (!doc.docNo) set.docNo = await nextNumber(tx, DPR_PREFIX, fyOf(d.reportDate));
    await tx.update(dailyReports).set(set).where(eq(dailyReports.id, doc.id));
  },
  /** Review: keeps the number it took on submit. */
  async post(tx, doc) {
    const [r] = await tx.select({ docNo: dailyReports.docNo }).from(dailyReports).where(eq(dailyReports.id, doc.id));
    await tx.update(dailyReports).set({ reviewedAt: new Date() }).where(eq(dailyReports.id, doc.id));
    return { entryNo: r!.docNo!, entryId: null };
  },
  async cancel() {
    throw new DomainError('INVALID_TRANSITION', 409, 'A reviewed daily report stays on record; add a note on the next one instead');
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: dailyReports.id,
        status: dailyReports.status,
        date: dailyReports.reportDate,
        amountPaise: sql<number>`0`,
        narration: sql<string>`'Daily report ' || ${projects.code} || ' ' || to_char(${dailyReports.reportDate}, 'DD Mon')`,
        projectId: dailyReports.projectId,
        createdBy: dailyReports.createdBy,
        createdAt: dailyReports.createdAt,
      })
      .from(dailyReports)
      .innerJoin(projects, eq(projects.id, dailyReports.projectId))
      .where(inArray(dailyReports.status, statuses));
  },
});

/**
 * Daily progress reports: dpr.create roles write them for their sites (supervisors) and
 * submit; an owner or manager who did not write it reviews or rejects. Everyone with project
 * access reads. Blockers are resolved by the office or the site.
 */
export async function dprRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('dpr.create')];

  app.get('/api/dpr', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    if (q.projectId) assertProjectAccess(req.user, q.projectId);
    return listDprs(app.db, req.user.role === 'supervisor' ? { ...q, projectIds: req.user.projectIds } : q);
  });

  /** What the form starts from for a site and day: the existing report, attendance, deliveries, issues, open blockers. */
  app.get('/api/projects/:id/dpr-context/:date', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id, date } = contextParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const [existing] = await app.db
      .select({ id: dailyReports.id, status: dailyReports.status })
      .from(dailyReports)
      .where(and(eq(dailyReports.projectId, id), eq(dailyReports.reportDate, date), ne(dailyReports.status, 'cancelled')));
    const woItems = await app.db
      .select({
        id: workOrderItems.id,
        description: workOrderItems.description,
        uom: workOrderItems.uom,
        normId: workOrderItems.normId,
        workOrderId: workOrders.id,
        woNo: workOrders.docNo,
        woTitle: workOrders.title,
        contractorId: workOrders.contractorId,
        contractorName: parties.name,
      })
      .from(workOrderItems)
      .innerJoin(workOrders, eq(workOrders.id, workOrderItems.workOrderId))
      .innerJoin(parties, eq(parties.id, workOrders.contractorId))
      .where(and(eq(workOrders.projectId, id), eq(workOrders.status, 'posted'), eq(workOrders.workStatus, 'open')))
      .orderBy(asc(parties.name), asc(workOrders.docNo), asc(workOrderItems.lineNo));
    return {
      projectId: id,
      date,
      existing: existing ?? null,
      direct: await directManpower(app.db, id, date),
      received: await receiptsOn(app.db, id, date),
      issued: await issuesOn(app.db, id, date),
      issuedByContractor: await issuesByContractorOn(app.db, id, date),
      openHindrances: await openHindrances(app.db, id),
      woItems,
      previous: await previousReport(app.db, id, date),
      jobLines: await jobLinesOnSite(app.db, id),
    };
  });

  app.get('/api/dpr/:id', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async tx => {
      const def = getDocType(DOC_TYPE);
      const doc = await def.load(tx, id);
      if (!doc) throw docNotFound();
      assertCanRead(def, req.user, doc);
      const d = await getDpr(tx, id);
      return req.user.role === 'supervisor' ? d : withPeople(tx, d);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.post('/api/dpr', { preHandler: writers }, async (req, reply) => {
    const body = dprCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createDpr(tx, body, req.user, audit));
    // Pass 13, 1.1: a resend from the outbox answers 200 with the first report.
    return reply.status(created.replayed ? 200 : 201).send(req.user.role === 'supervisor' ? created : await withPeople(app.db, created));
  });

  app.patch('/api/dpr/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = dprPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => updateDpr(tx, id, patch, req.user, audit));
    return req.user.role === 'supervisor' ? saved : withPeople(app.db, saved);
  });

  app.post('/api/dpr-hindrances/:id/resolve', { preHandler: app.authenticate }, async (req) => {
    const { id } = hindranceParams.parse(req.params);
    const { note } = hindranceResolveSchema.parse(req.body ?? {});
    if (req.user.role === 'accountant') throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async tx => {
      const dprId = await resolveHindrance(tx, id, note ?? null, req.user, audit);
      const d = await getDpr(tx, dprId);
      return req.user.role === 'supervisor' ? d : withPeople(tx, d);
    });
  });

  app.post('/api/dpr/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const expectedRevision = action === 'submit' && req.headers['if-match'] !== undefined
      ? ifMatchRevision.parse(req.headers['if-match']) : undefined;
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async (tx) => {
      if (expectedRevision !== undefined) {
        const [locked] = await tx.select().from(dailyReports).where(eq(dailyReports.id, id)).for('update');
        if (!locked) throw docNotFound();
        assertCanRead(def, req.user, locked);
        // Other states and writers retain the workflow's existing authoritative refusal.
        if (locked.status === 'draft' && locked.createdBy === actor.id && revisionChanged(expectedRevision, locked.updatedAt)) {
          throw conflict('DPR_CHANGED');
        }
      }
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      const d = await getDpr(tx, id);
      return req.user.role === 'supervisor' ? d : withPeople(tx, d);
    });
  });
}
