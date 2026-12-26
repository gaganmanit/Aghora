import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  aggregateQtyToMilli,
  dateSchema,
  fyOf,
  GOODS_RECEIVED_NOT_BILLED_ACCOUNT,
  GRN_PREFIX,
  grnCreateSchema,
  grnPatchSchema,
  grnLineQualitySchema,
  milliToQty,
  qtyToMilli,
  qtyValuePaise,
  SITE_STOCK_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  trimQty,
  withinOrder,
  type GrnCreate,
  type GrnPatch,
  ERROR_MESSAGES,
  grnWithoutOrderSchema,
  type GrnWithoutOrder,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import { postEntry, reverseEntry, type Actor } from '../accounting/posting.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { approvalActions } from '../db/schema/documents.js';
import { attachments } from '../db/schema/files.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, grns, items, purchaseOrderLines, purchaseOrders, stockMovements } from '../db/schema/procurement.js';
import { DomainError, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { actorAndAudit, qtyOut, type AuditInfo } from './common.js';
import { lockStock } from './stock.js';
import { billedByLine, receiptStatusOf } from './purchase-orders.js';
import { lockPurchaseOrderAllocation } from './indentAllocation.js';
import { reverseMovements } from '../inventory/common.js';
import { loadParty } from '../bills/common.js';
import { loadItems } from './common.js';

import { findGrnRequest, grnRequestFields, lockGrnRequest, replayGrnRequest } from './grnRequest.js';
import { nextRevision, ifMatchRevision, revisionChanged } from '../db/revision.js';

const DOC_TYPE = 'grn';
const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  status: z.enum(['draft', 'posted']).optional(),
  projectId: z.string().uuid().optional(),
  purchaseOrderId: z.string().uuid().optional(),
  /** Pass 9, 1.5: drafts recorded without an order, still waiting for one. */
  waitingForOrder: z.enum(['true']).optional(),
});

const cancelBody = z.object({ reason: z.string().trim().min(1, 'Give a reason').max(500), date: dateSchema.optional() }).strict();

const notOpen = () => new DomainError('PO_NOT_OPEN', 409, 'Goods can be received only against an issued order that is still open');

/** The order a GRN is against: issued (posted) and still awaiting delivery. */
async function openOrder(db: DbOrTx, poId: string, lock: false | 'share' | 'update' = false) {
  const q = db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  const [po] = lock ? await q.for(lock) : await q;
  if (!po) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown purchase order');
  if (po.status !== 'posted' || (po.receiptStatus !== 'open' && po.receiptStatus !== 'partial')) throw notOpen();
  return po;
}

function checkArrivalDate(date: string, orderDate: string) {
  if (date < orderDate) throw new DomainError('BAD_DATE', 422, 'A delivery cannot be dated before its order');
  if (date > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'A delivery cannot be received in the future.');
}

// Older open tabs have no revision header. When present it must identify the
// exact draft the person reviewed, including changes made on the same date. A malformed
// header is a conflict here (not a 400), as before.
function checkDeliveryRevision(current: Date, revision?: string) {
  if (revision !== undefined && revisionChanged(ifMatchRevision.safeParse(revision).data ?? 'malformed', current))
    throw conflict('GRN_CHANGED');
}
function checkReviewedDate(saved: string, expected?: string) {
  if (expected && saved !== expected) throw conflict('GRN_DATE_CHANGED');
}

/** Each line must belong to the selected order and appear only once. */
async function checkGrn(db: DbOrTx, input: GrnCreate, user: AuthUser, lockOrder: false | 'share' = false) {
  const po = await openOrder(db, input.purchaseOrderId, lockOrder);
  assertProjectAccess(user, po.projectId);
  checkArrivalDate(input.grnDate, po.poDate);
  const poLines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  const byId = new Map(poLines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  input.lines.forEach((l, i) => {
    if (!byId.has(l.poLineId)) throw new DomainError('BAD_PO_LINE', 422, `Line ${i + 1} is not on this order`);
    if (seen.has(l.poLineId)) throw new DomainError('BAD_PO_LINE', 422, `Line ${i + 1}: each order line can appear once`);
    seen.add(l.poLineId);
  });
  return { po, byId };
}

async function writeLines(tx: Tx, grnId: string, input: GrnCreate, byId: Map<string, { itemId: string }>) {
  // Pass 13, 1.6: a line's brand, batch and certificate stay with its order line when the quantities change.
  const kept = new Map(
    (await tx.select().from(grnLines).where(eq(grnLines.grnId, grnId))).map((l) => [
      l.poLineId,
      { brand: l.brand, grade: l.grade, batch: l.batch, certificateFileId: l.certificateFileId, noCertificateReason: l.noCertificateReason },
    ]),
  );
  await tx.delete(grnLines).where(eq(grnLines.grnId, grnId));
  await tx.insert(grnLines).values(
    input.lines.map((l, i) => ({
      grnId,
      lineNo: i + 1,
      poLineId: l.poLineId,
      itemId: byId.get(l.poLineId)!.itemId,
      receivedQty: l.receivedQty,
      rejectedQty: l.rejectedQty,
      rejectReason: l.rejectReason ?? null,
      ...(kept.get(l.poLineId) ?? {}),
    })),
  );
}

/** A GRN with its lines (ordered, received before it, now) and photos. */
export async function getGrn(db: DbOrTx, id: string) {
  const [h] = await db
    .select({
      id: grns.id,
      docNo: grns.docNo,
      purchaseOrderId: grns.purchaseOrderId,
      poNo: purchaseOrders.docNo,
      projectId: grns.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      vendorId: grns.vendorId,
      vendorName: parties.name,
      grnDate: grns.grnDate,
      challanNo: grns.challanNo,
      vehicleNo: grns.vehicleNo,
      notes: grns.notes,
      acceptedValuePaise: grns.acceptedValuePaise,
      status: grns.status,
      journalEntryId: grns.journalEntryId,
      postedAt: grns.postedAt,
      createdBy: grns.createdBy,
      createdAt: grns.createdAt,
      updatedAt: grns.updatedAt,
    })
    .from(grns)
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .innerJoin(projects, eq(projects.id, grns.projectId))
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .where(eq(grns.id, id));
  if (!h) throw docNotFound();
  const rows = await db
    .select({
      lineNo: grnLines.lineNo,
      poLineId: grnLines.poLineId,
      itemId: grnLines.itemId,
      itemCode: items.code,
      // A delivery waiting for its order has no order line: the item names it (Pass 9, 1.5).
      description: sql<string>`coalesce(${purchaseOrderLines.description}, ${items.name})`,
      unit: sql<string>`coalesce(${purchaseOrderLines.unit}, ${items.uom})`,
      orderedQty: purchaseOrderLines.qty,
      poReceivedQty: purchaseOrderLines.receivedQty,
      ratePaise: purchaseOrderLines.ratePaise,
      receivedQty: grnLines.receivedQty,
      rejectedQty: grnLines.rejectedQty,
      rejectReason: grnLines.rejectReason,
      // Pass 13, 1.6: brand, batch and certificate for items that need one.
      needsCertificate: items.needsCertificate,
      brand: grnLines.brand,
      grade: grnLines.grade,
      batch: grnLines.batch,
      certificateFileId: grnLines.certificateFileId,
      noCertificateReason: grnLines.noCertificateReason,
    })
    .from(grnLines)
    .leftJoin(purchaseOrderLines, eq(purchaseOrderLines.id, grnLines.poLineId))
    .innerJoin(items, eq(items.id, grnLines.itemId))
    .where(eq(grnLines.grnId, id))
    .orderBy(asc(grnLines.lineNo));
  const lines = rows.map((r) => {
    const accepted = qtyToMilli(r.receivedQty) - qtyToMilli(r.rejectedQty);
    // Accepted before this GRN: the order line's running total, less this GRN once it is posted.
    const before = r.poReceivedQty === null ? null : qtyToMilli(r.poReceivedQty) - (h.status === 'posted' ? accepted : 0n);
    return {
      ...r,
      orderedQty: qtyOut(r.orderedQty),
      poReceivedQty: undefined,
      previouslyAcceptedQty: before === null ? null : milliToQty(before),
      receivedQty: qtyOut(r.receivedQty)!,
      rejectedQty: qtyOut(r.rejectedQty)!,
      acceptedQty: milliToQty(accepted),
      valuePaise: r.ratePaise === null ? null : qtyValuePaise(accepted, r.ratePaise),
    };
  });
  return { ...h, waitingForOrder: h.purchaseOrderId === null, lines, attachments: await attachmentsOf(db, DOC_TYPE, id), history: await historyOf(db, DOC_TYPE, id) };
}
export type GrnDetail = Awaited<ReturnType<typeof getGrn>>;

export async function listGrns(db: DbOrTx, f: { status?: 'draft' | 'posted'; projectId?: string; purchaseOrderId?: string; projectIds?: string[]; waitingForOrder?: 'true' }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(grns.status, f.status) : inArray(grns.status, ['draft', 'posted']),
    f.waitingForOrder ? and(isNull(grns.purchaseOrderId), eq(grns.status, 'draft')) : undefined,
    f.projectId ? eq(grns.projectId, f.projectId) : undefined,
    f.purchaseOrderId ? eq(grns.purchaseOrderId, f.purchaseOrderId) : undefined,
    f.projectIds ? inArray(grns.projectId, f.projectIds) : undefined,
  ];
  return db
    .select({
      id: grns.id,
      docNo: grns.docNo,
      purchaseOrderId: grns.purchaseOrderId,
      poNo: purchaseOrders.docNo,
      projectId: grns.projectId,
      projectCode: projects.code,
      vendorId: grns.vendorId,
      vendorName: parties.name,
      grnDate: grns.grnDate,
      challanNo: grns.challanNo,
      vehicleNo: grns.vehicleNo,
      acceptedValuePaise: grns.acceptedValuePaise,
      status: grns.status,
      createdBy: grns.createdBy,
      createdAt: grns.createdAt,
      itemsSummary: sql<string>`(select string_agg(i.name, ', ' order by l.line_no) from ${grnLines} l join ${items} i on i.id = l.item_id where l.grn_id = ${grns.id} and l.received_qty > 0)`,
      hasRejection: sql<boolean>`exists (select 1 from ${grnLines} l where l.grn_id = ${grns.id} and l.rejected_qty > 0)`,
      // Pass 9, 1.5: the live order made from a delivery that waits for one.
      orderId: sql<string | null>`(select o.id from purchase_orders o where o.from_grn_id = ${grns.id} and o.status <> 'cancelled' limit 1)`,
      orderStatus: sql<string | null>`(select o.status from purchase_orders o where o.from_grn_id = ${grns.id} and o.status <> 'cancelled' limit 1)`,
    })
    .from(grns)
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, grns.purchaseOrderId))
    .innerJoin(projects, eq(projects.id, grns.projectId))
    .innerJoin(parties, eq(parties.id, grns.vendorId))
    .where(and(...conds))
    .orderBy(desc(grns.grnDate), desc(grns.createdAt));
}

export async function createGrn(tx: Tx, input: GrnCreate, user: AuthUser, audit: AuditInfo = {}): Promise<GrnDetail & { replayed?: true }> {
  const original = await replayGrnRequest(tx, input, user);
  if (original) return { ...await getGrn(tx, original), replayed: true };
  // Reserve the right to link a new draft before cancellation checks for deliveries.
  const { po, byId } = await checkGrn(tx, input, user, 'share');
  const [row] = await tx
    .insert(grns)
    .values({
      purchaseOrderId: po.id,
      projectId: po.projectId,
      vendorId: po.vendorId,
      ...grnRequestFields(input, user.id),
      grnDate: input.grnDate,
      challanNo: input.challanNo ?? null,
      vehicleNo: input.vehicleNo ?? null,
      notes: input.notes ?? null,
      createdBy: user.id,
    })
    .returning({ id: grns.id });
  await writeLines(tx, row!.id, input, byId);
  const after = await getGrn(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'grns', entityId: row!.id, after });
  return after;
}

/** Review I-4: a waiting delivery's request identity, scoped to the operator, as an ordered one's is. */
function waitingRequestFields(input: GrnWithoutOrder, actorId: string) {
  if (!input.requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), withoutOrder: true, projectId: input.projectId.toLowerCase(), vendorId: input.vendorId.toLowerCase(), grnDate: input.grnDate,
    challanNo: input.challanNo ?? null, vehicleNo: input.vehicleNo ?? null, notes: input.notes ?? null,
    lines: input.lines.map((l) => ({ itemId: l.itemId.toLowerCase(), qtyReceived: milliToQty(qtyToMilli(l.qtyReceived)) })),
  })).digest('hex');
  return { requestId: input.requestId.toLowerCase(), requestFingerprint };
}

/**
 * Pass 9, 1.5: a delivery recorded with no order (grn.create on the user's sites): an active
 * supplier, active items and the quantities received. It saves as a draft that waits for the
 * office's order; no rate is asked or kept.
 */
export async function createGrnWithoutOrder(tx: Tx, input: GrnWithoutOrder, user: AuthUser, audit: AuditInfo = {}): Promise<GrnDetail & { replayed?: true }> {
  assertProjectAccess(user, input.projectId);
  // Review I-4: a retried save (same operator, same request id) returns the first delivery.
  const request = waitingRequestFields(input, user.id);
  if (request.requestId) {
    if (input.expectedOperatorId && input.expectedOperatorId.toLowerCase() !== user.id.toLowerCase()) throw conflict('GRN_OPERATOR_CHANGED');
    await lockGrnRequest(tx, user.id, request.requestId);
    const [first] = await tx.select({ id: grns.id, projectId: grns.projectId, fingerprint: grns.requestFingerprint }).from(grns).where(and(eq(grns.createdBy, user.id), eq(grns.requestId, request.requestId)));
    if (first) {
      assertProjectAccess(user, first.projectId);
      if (first.fingerprint !== request.requestFingerprint) throw conflict('GRN_REQUEST_CHANGED');
      return { ...(await getGrn(tx, first.id)), replayed: true };
    }
  }
  const [project] = await tx.select({ id: projects.id, status: projects.status }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  await loadParty(tx, input.vendorId, ['vendor']);
  await loadItems(tx, input.lines.map((l) => l.itemId));
  if (input.grnDate > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'A delivery cannot be received in the future.');
  const [row] = await tx
    .insert(grns)
    .values({
      purchaseOrderId: null,
      projectId: input.projectId,
      vendorId: input.vendorId,
      ...request,
      grnDate: input.grnDate,
      challanNo: input.challanNo ?? null,
      vehicleNo: input.vehicleNo ?? null,
      notes: input.notes ?? null,
      createdBy: user.id,
    })
    .returning({ id: grns.id });
  await tx.insert(grnLines).values(
    input.lines.map((l, i) => ({ grnId: row!.id, lineNo: i + 1, poLineId: null, itemId: l.itemId, receivedQty: l.qtyReceived, rejectedQty: '0' })),
  );
  const after = await getGrn(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'grns', entityId: row!.id, after });
  return after;
}

export async function updateGrn(tx: Tx, id: string, patch: GrnPatch, user: AuthUser, audit: AuditInfo = {}, revision?: string) {
  const [locked] = await tx.select().from(grns).where(eq(grns.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} delivery cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft delivery');
  assertProjectAccess(user, locked.projectId);
  const { expectedGrnDate, ...changes } = patch;
  checkReviewedDate(locked.grnDate, expectedGrnDate);
  checkDeliveryRevision(locked.updatedAt, revision);
  const before = await getGrn(tx, id);
  if (locked.purchaseOrderId === null) {
    // Pass 9, 1.5: a delivery waiting for its order keeps its items; the details can be corrected.
    if (changes.lines) throw new DomainError('GRN_WAITING_LINES', 409, ERROR_MESSAGES.GRN_WAITING_LINES);
    if (changes.grnDate && changes.grnDate > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'A delivery cannot be received in the future.');
    // Review M-9: an order made from this delivery is dated on or before it; keep it so.
    if (changes.grnDate && changes.grnDate !== locked.grnDate) {
      const [order] = await tx
        .select({ poDate: purchaseOrders.poDate })
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.fromGrnId, id), ne(purchaseOrders.status, 'cancelled'), sql`${purchaseOrders.poDate} > ${changes.grnDate}`))
        .limit(1);
      if (order) throw new DomainError('GRN_DATE_BEFORE_ORDER', 422, ERROR_MESSAGES.GRN_DATE_BEFORE_ORDER(order.poDate));
    }
    await tx
      .update(grns)
      .set({
        ...(changes.grnDate ? { grnDate: changes.grnDate } : {}),
        ...(changes.challanNo !== undefined ? { challanNo: changes.challanNo ?? null } : {}),
        ...(changes.vehicleNo !== undefined ? { vehicleNo: changes.vehicleNo ?? null } : {}),
        ...(changes.notes !== undefined ? { notes: changes.notes ?? null } : {}),
        updatedAt: nextRevision(grns.updatedAt),
      })
      .where(eq(grns.id, id));
    const after = await getGrn(tx, id);
    await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'grns', entityId: id, before, after });
    return after;
  }
  const merged = grnCreateSchema.parse({
    purchaseOrderId: before.purchaseOrderId!,
    grnDate: before.grnDate,
    challanNo: before.challanNo,
    vehicleNo: before.vehicleNo,
    notes: before.notes,
    lines: before.lines.map((l) => ({ poLineId: l.poLineId!, receivedQty: l.receivedQty, rejectedQty: l.rejectedQty, rejectReason: l.rejectReason })),
    ...changes,
  });
  // Existing drafts already block cancellation. Do not take an order lock while
  // holding the delivery row: submission locks the order before the delivery.
  const { byId } = await checkGrn(tx, merged, user);
  await tx
    .update(grns)
    .set({ grnDate: merged.grnDate, challanNo: merged.challanNo ?? null, vehicleNo: merged.vehicleNo ?? null, notes: merged.notes ?? null,
      updatedAt: nextRevision(grns.updatedAt) })
    .where(eq(grns.id, id));
  await writeLines(tx, id, merged, byId);
  const after = await getGrn(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'grns', entityId: id, before, after });
  return after;
}

/**
 * Posts a draft GRN (its creator, or anyone with grn.create on the project): per line the
 * accepted quantity (received − rejected) must keep the order line within ordered × (1 +
 * setting `grn.over_receipt_tolerance_pct`) (OVER_RECEIPT); the order's received quantities
 * and receiving state are updated; accepted goods enter site stock at the PO rate (GRN_IN);
 * and an ST journal entry takes their value into 1195 Site Stock against 2170 Goods Received
 * Not Billed (both for the project; the vendor on the credit). The GRN takes the next GRN
 * number of its date's FY. Not a maker-checker document: the audit row records who posted it.
 */
export async function submitGrn(tx: Tx, id: string, user: AuthUser, audit: AuditInfo = {}, expectedGrnDate?: string, revision?: string) {
  const [reference] = await tx.select({ orderId: grns.purchaseOrderId, projectId: grns.projectId, status: grns.status }).from(grns).where(eq(grns.id, id));
  if (!reference) throw docNotFound();
  if (reference.orderId === null) {
    // Pass 9, 1.5: it waits for the office's order (the database refuses it too).
    assertProjectAccess(user, reference.projectId);
    if (reference.status === 'draft') throw new DomainError('GRN_NEEDS_ORDER', 409, ERROR_MESSAGES.GRN_NEEDS_ORDER);
    throw new DomainError('INVALID_TRANSITION', 409, 'This delivery is already discarded');
  }
  await lockPurchaseOrderAllocation(tx, reference.orderId);
  const [g] = await tx.select().from(grns).where(eq(grns.id, id)).for('update');
  if (!g) throw docNotFound();
  assertProjectAccess(user, g.projectId);
  if (g.status !== 'draft') throw new DomainError('INVALID_TRANSITION', 409, `This delivery is already ${g.status === 'posted' ? 'posted' : 'discarded'}`);
  if (g.purchaseOrderId !== reference.orderId) throw conflict('GRN_CHANGED');
  checkReviewedDate(g.grnDate, expectedGrnDate);
  checkDeliveryRevision(g.updatedAt, revision);
  const po = await openOrder(tx, g.purchaseOrderId, 'update');
  // Legacy drafts may predate the date validation. Check before allocating numbers or changing stock.
  checkArrivalDate(g.grnDate, po.poDate);
  const tolerance = await getSetting<number>(tx, 'grn.over_receipt_tolerance_pct');
  const lines = await tx.select().from(grnLines).where(eq(grnLines.grnId, id)).orderBy(asc(grnLines.lineNo));
  const poLines = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id)).for('update');
  const poLineById = new Map(poLines.map((l) => [l.id, l]));
  const itemNames = new Map(
    (await tx.select({ id: items.id, name: items.name, uom: items.uom }).from(items).where(inArray(items.id, poLines.map((l) => l.itemId)))).map((i) => [i.id, i]),
  );
  if (!lines.some((l) => qtyToMilli(l.receivedQty) > 0n)) {
    throw new DomainError('NOTHING_RECEIVED', 422, 'Enter the quantity received of at least one item');
  }
  // Pass 13, 1.6: an item that needs a certificate has one on its line, or "Not given" with the reason.
  const flagged = new Set(
    (await tx.select({ id: items.id }).from(items).where(and(inArray(items.id, lines.map((l) => l.itemId)), eq(items.needsCertificate, true)))).map((i) => i.id),
  );
  for (const l of lines) {
    if (flagged.has(l.itemId) && qtyToMilli(l.receivedQty) > 0n && !l.certificateFileId && !l.noCertificateReason) {
      const [item] = await tx.select({ name: items.name }).from(items).where(eq(items.id, l.itemId));
      throw new DomainError('CERTIFICATE_OR_REASON', 422, ERROR_MESSAGES.CERTIFICATE_OR_REASON(item!.name));
    }
  }

  const newReceived = new Map<string, { received: bigint; rejected: bigint }>();
  let total = 0;
  const movements: Array<{ itemId: string; accepted: bigint; ratePaise: number; value: number }> = [];
  for (const l of lines) {
    const pl = poLineById.get(l.poLineId!)!;
    const accepted = qtyToMilli(l.receivedQty) - qtyToMilli(l.rejectedQty);
    const ordered = qtyToMilli(pl.qty);
    const already = qtyToMilli(pl.receivedQty);
    if (!withinOrder(ordered, already, accepted, tolerance)) {
      const item = itemNames.get(pl.itemId)!;
      const room = (ordered * BigInt(10000 + Math.round(tolerance * 100))) / 10000n - already;
      throw new DomainError(
        'OVER_RECEIPT',
        422,
        `${item.name}: ${trimQty(milliToQty(accepted))} ${item.uom} accepted is more than the order allows (${trimQty(milliToQty(room > 0n ? room : 0n))} ${item.uom} left, with ${tolerance}% tolerance)`,
      );
    }
    newReceived.set(pl.id, { received: already + accepted, rejected: qtyToMilli(pl.rejectedQty) + qtyToMilli(l.rejectedQty) });
    if (accepted > 0n) {
      const value = qtyValuePaise(accepted, pl.ratePaise);
      total += value;
      movements.push({ itemId: pl.itemId, accepted, ratePaise: pl.ratePaise, value });
    }
  }

  for (const [lineId, q] of newReceived) {
    await tx.update(purchaseOrderLines).set({ receivedQty: milliToQty(q.received), rejectedQty: milliToQty(q.rejected) }).where(eq(purchaseOrderLines.id, lineId));
  }
  const receiptStatus = receiptStatusOf(
    poLines.map((l) => ({ qty: l.qty, receivedQty: newReceived.has(l.id) ? milliToQty(newReceived.get(l.id)!.received) : l.receivedQty })),
  );
  await tx.update(purchaseOrders).set({ receiptStatus, updatedAt: new Date() }).where(eq(purchaseOrders.id, po.id));

  const actor: Actor = { id: user.id, role: user.role };
  const docNo = await nextNumber(tx, GRN_PREFIX, fyOf(g.grnDate));
  let entryId: string | null = null;
  if (total > 0) {
    const [vendor] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, g.vendorId));
    const posted = await postEntry(
      tx,
      {
        date: g.grnDate,
        narration: `${docNo}: goods received from ${vendor!.name} against ${po.docNo}`,
        sourceType: 'grn',
        sourceId: g.id,
        prefix: STOCK_ENTRY_PREFIX,
        lines: [
          { accountId: (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id, projectId: g.projectId, debitPaise: total },
          { accountId: (await systemAccount(tx, GOODS_RECEIVED_NOT_BILLED_ACCOUNT)).id, projectId: g.projectId, partyId: g.vendorId, creditPaise: total },
        ],
      },
      actor,
    );
    entryId = posted.entryId;
  }
  for (const m of movements) {
    await lockStock(tx, g.projectId, m.itemId);
    await tx.insert(stockMovements).values({
      projectId: g.projectId,
      itemId: m.itemId,
      date: g.grnDate,
      type: 'GRN_IN',
      qty: milliToQty(m.accepted),
      unitCostPaise: m.ratePaise,
      valuePaise: m.value,
      sourceType: 'grn',
      sourceId: g.id,
      sourceNo: docNo,
      journalEntryId: entryId,
      createdBy: user.id,
    });
  }
  const now = new Date();
  await tx.update(grns).set({ status: 'posted', docNo, acceptedValuePaise: total, journalEntryId: entryId, postedAt: now, updatedAt: now }).where(eq(grns.id, id));
  await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'submit', fromStatus: 'draft', toStatus: 'posted', actorId: user.id, comment: null });
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'post',
    entity: 'grns',
    entityId: id,
    before: { status: 'draft' },
    after: { status: 'posted', docNo, acceptedValuePaise: total, journalEntryId: entryId, purchaseOrderReceiptStatus: receiptStatus },
  });
}

/**
 * Undoes a posted GRN (the owner, through the workflow's cancel, with a reason): refused while
 * live bills on the order have billed more of a line than would remain received
 * (GRN_BILLED: cancel or correct the bill first) or once the goods have been issued or moved
 * (STOCK_ALREADY_USED); otherwise the ST entry is reversed, the stock-in is written back
 * negated, and the order's received and rejected quantities and receiving state are rolled
 * back (a short-closed order stays closed). The GRN keeps its number.
 */
async function cancelGrn(tx: Tx, id: string, actor: Actor, reason: string, date: string) {
  const [g] = await tx.select().from(grns).where(eq(grns.id, id));
  if (!g) throw docNotFound();
  // A posted delivery always has its order (grns_order_needed_check).
  const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, g.purchaseOrderId!)).for('update');
  const poLines = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po!.id)).for('update');
  const lines = await tx.select().from(grnLines).where(eq(grnLines.grnId, id));
  const billed = await billedByLine(tx, lines.map((l) => l.poLineId!));
  const back = new Map<string, { received: bigint; rejected: bigint }>();
  for (const l of lines) {
    const pl = poLines.find((p) => p.id === l.poLineId)!;
    const received = qtyToMilli(pl.receivedQty) - (qtyToMilli(l.receivedQty) - qtyToMilli(l.rejectedQty));
    const rejected = qtyToMilli(pl.rejectedQty) - qtyToMilli(l.rejectedQty);
    const billedQty = aggregateQtyToMilli(billed.get(pl.id) ?? '0');
    if (billedQty > received) {
      throw new DomainError(
        'GRN_BILLED',
        409,
        `${pl.description}: ${trimQty(milliToQty(billedQty))} ${pl.unit} is already billed on this order, more than would remain received (${trimQty(milliToQty(received))}). Cancel or correct the bill first.`,
      );
    }
    back.set(pl.id, { received, rejected });
  }
  let reversalId: string | null = null;
  if (g.journalEntryId) reversalId = (await reverseEntry(tx, g.journalEntryId, { date, reason: `${g.docNo} cancelled: ${reason}` }, actor)).entryId;
  await reverseMovements(tx, 'grn', id, date, actor, reversalId);
  for (const [lineId, q] of back) {
    await tx.update(purchaseOrderLines).set({ receivedQty: milliToQty(q.received), rejectedQty: milliToQty(q.rejected) }).where(eq(purchaseOrderLines.id, lineId));
  }
  if (po!.receiptStatus !== 'short_closed') {
    const receiptStatus = receiptStatusOf(poLines.map((l) => ({ qty: l.qty, receivedQty: back.has(l.id) ? milliToQty(back.get(l.id)!.received) : l.receivedQty })));
    await tx.update(purchaseOrders).set({ receiptStatus, updatedAt: new Date() }).where(eq(purchaseOrders.id, po!.id));
  }
}

type GrnDoc = WorkflowDoc;
const docColumns = { id: grns.id, status: grns.status, date: grns.grnDate, projectId: grns.projectId, createdBy: grns.createdBy, journalEntryId: grns.journalEntryId };

registerDocType<GrnDoc>(DOC_TYPE, {
  table: grns as never,
  postsToLedger: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(grns).where(eq(grns.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [reference] = await tx.select({ orderId: grns.purchaseOrderId }).from(grns).where(eq(grns.id, id));
    if (!reference) return null;
    if (reference.orderId) await lockPurchaseOrderAllocation(tx, reference.orderId);
    const [r] = await tx.select(docColumns).from(grns).where(eq(grns.id, id)).for('update');
    return r ?? null;
  },
  async post() {
    throw new Error('GRNs are posted by submitGrn');
  },
  async cancel(tx, doc, actor, reason, date) {
    await cancelGrn(tx, doc.id, actor, reason, date);
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

const MONEY = ['acceptedValuePaise', 'valuePaise', 'ratePaise'];
const strip = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([k]) => !MONEY.includes(k)));
function withoutMoney(g: GrnDetail) {
  return { ...strip(g), lines: g.lines.map(strip) };
}

/** Deliveries at site (GRNs): grn.create records on the user's projects; everyone with project access reads. */
export async function grnRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('grn.create')];
  const view = async (user: AuthUser, g: GrnDetail) => (user.role === 'supervisor' ? withoutMoney(g) : withPeople(app.db, g));

  app.get('/api/grns', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listGrns(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(strip) : rows;
  });

  app.get('/api/grns/requests/:requestId', { preHandler: writers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(req.params);
    const { purchaseOrderId } = z.object({ purchaseOrderId: z.string().uuid() }).strict().parse(req.query);
    const delivery = await app.db.transaction(async tx => {
      const id = await findGrnRequest(tx, requestId.toLowerCase(), purchaseOrderId.toLowerCase(), req.user);
      return id ? getGrn(tx, id) : null;
    });
    return { delivery: delivery ? await view(req.user, delivery) : null };
  });

  app.get('/api/grns/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return view(req.user, await getGrn(app.db, id));
  });

  app.post('/api/grns', { preHandler: writers }, async (req, reply) => {
    if ((req.body as { withoutOrder?: unknown } | null)?.withoutOrder !== undefined) {
      const input = grnWithoutOrderSchema.parse(req.body);
      const { audit } = actorAndAudit(req);
      const { replayed, ...made } = await app.db.transaction((tx) => createGrnWithoutOrder(tx, input, req.user, audit));
      return reply.status(replayed ? 200 : 201).send(await view(req.user, made));
    }
    const body = grnCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createGrn(tx, body, req.user, audit));
    return reply.status(created.replayed ? 200 : 201).send(await view(req.user, created));
  });

  app.patch('/api/grns/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = grnPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return view(req.user, await app.db.transaction((tx) => updateGrn(tx, id, patch, req.user, audit, req.headers['if-match'])));
  });

  // Pass 13, 1.6: brand, grade, batch and the certificate (a file on this delivery), or why none, on a draft's line.
  app.put('/api/grns/:id/lines/:lineNo/quality', { preHandler: writers }, async (req) => {
    const { id, lineNo } = z.object({ id: z.string().uuid().transform((v) => v.toLowerCase()), lineNo: z.coerce.number().int().min(1).max(500) }).parse(req.params);
    const body = grnLineQualitySchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [g] = await tx.select().from(grns).where(eq(grns.id, id)).for('update');
      if (!g) throw docNotFound();
      assertProjectAccess(req.user, g.projectId);
      if (g.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${g.status} delivery cannot be edited`);
      const [before] = await tx.select().from(grnLines).where(and(eq(grnLines.grnId, id), eq(grnLines.lineNo, lineNo)));
      if (!before) throw new DomainError('GRN_LINE_NOT_FOUND', 404, ERROR_MESSAGES.GRN_LINE_NOT_FOUND);
      if (body.certificateFileId) {
        const [file] = await tx
          .select({ id: attachments.id })
          .from(attachments)
          .where(and(eq(attachments.id, body.certificateFileId), eq(attachments.docType, DOC_TYPE), eq(attachments.docId, id)));
        if (!file) throw new DomainError('CERTIFICATE_NOT_ON_DELIVERY', 422, ERROR_MESSAGES.CERTIFICATE_NOT_ON_DELIVERY);
      }
      const values = {
        brand: body.brand ?? null,
        grade: body.grade ?? null,
        batch: body.batch ?? null,
        certificateFileId: body.certificateFileId ?? null,
        noCertificateReason: body.certificateFileId ? null : (body.noCertificateReason ?? null),
      };
      const [after] = await tx.update(grnLines).set(values).where(eq(grnLines.id, before.id)).returning();
      // The delivery's saved version is left as it is: these fields are not part of what the form edits.
      await writeAudit(tx, { actor: req.user, ...audit, action: 'line_quality', entity: 'grns', entityId: id, before, after });
      return { lineNo, ...values };
    });
  });

  app.post('/api/grns/:id/submit', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { audit } = actorAndAudit(req);
    const { expectedGrnDate } = z.object({ expectedGrnDate: dateSchema.optional() }).parse(req.body ?? {});
    await app.db.transaction((tx) => submitGrn(tx, id, req.user, audit, expectedGrnDate, req.headers['if-match']));
    return view(req.user, await getGrn(app.db, id));
  });

  /** The owner undoes a posted delivery entered wrongly; body { reason, date? } (date of the reversal, default today). */
  app.post('/api/grns/:id/cancel', { preHandler: [app.authenticate, requirePermission('grn.create')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = cancelBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction((tx) => transition(tx, DOC_TYPE, id, 'cancel', actor, body.reason, { date: body.date, audit }));
    return view(req.user, await getGrn(app.db, id));
  });

  app.post('/api/grns/:id/discard', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    await app.db.transaction((tx) => transition(tx, DOC_TYPE, id, 'discard', actor, undefined, { audit }));
    return view(req.user, await getGrn(app.db, id));
  });
}
