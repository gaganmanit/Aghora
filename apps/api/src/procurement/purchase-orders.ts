import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  aggregateQtyToMilli,
  checkDocTransition,
  ERROR_MESSAGES,
  poAmendmentDecisionSchema,
  poAmendSchema,
  trimQty,
  type PoAmend,
  DOC_STATUSES,
  fyOf,
  milliToQty,
  PO_RECEIPT_STATUSES,
  poAmounts,
  poCreateSchema,
  poPatchSchema,
  poShortCloseSchema,
  PURCHASE_ORDER_PREFIX,
  qtyToMilli,
  type DocStatus,
  type PoCreate,
  type PoPatch,
  type PoReceiptStatus,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  registerInboxSource,
  todayIst,
  transition,
  type InboxItem,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole, type AuthUser } from '../auth/guard.js';
import { assertGstRates, loadParty, pick } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { approvalActions } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, grns, indentLines, indents, items, purchaseOrderAmendments, purchaseOrderLines, purchaseOrders, vendorItems, type PendingPoAmendment } from '../db/schema/procurement.js';
import { userProjects, users } from '../db/schema/identity.js';
import { getSetting } from '../masters/settings.js';
import { DomainError, conflict } from '../errors.js';
import { actorAndAudit, forbidden, loadItems, qtyOut, type AuditInfo } from './common.js';
import { changedIndentAllocation, lockIndentParents, lockPurchaseOrderAllocation, orderedByIndentLine } from './indentAllocation.js';
import { nextRevision, revisionChanged } from '../db/revision.js';

const DOC_TYPE = 'purchase_order';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  receiptStatus: z.enum(PO_RECEIPT_STATUSES).optional(),
  vendorId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
});
const billableQuery = z.object({ excludeBillId: z.string().uuid().optional() });

interface PreparedPo {
  header: Omit<typeof purchaseOrders.$inferInsert, 'id' | 'createdBy' | 'status'>;
  lines: Array<Omit<typeof purchaseOrderLines.$inferInsert, 'id' | 'poId'>>;
}

/**
 * Checks an order against the masters and works out its GST: the vendor (an active vendor
 * party), an active project, active items, allowed GST rates, indent lines from approved
 * indents of the same project and item; inter-state when the vendor's state differs from the
 * project site's (the place of supply). PARTY_STATE_REQUIRED if the vendor has no state.
 */
async function preparePo(db: DbOrTx, input: PoCreate, keepItems: string[] = []): Promise<PreparedPo> {
  const vendor = await loadParty(db, input.vendorId, ['vendor']);
  const [project] = await db.select().from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  const itemById = await loadItems(db, input.lines.map((l) => l.itemId), { allowInactive: keepItems });
  await assertGstRates(db, input.lines.map((l) => l.gstBps));

  const indentLineIds = input.lines.map((l) => l.indentLineId).filter((x): x is string => !!x);
  if (new Set(indentLineIds).size !== indentLineIds.length) {
    throw new DomainError('DUPLICATE_INDENT_LINE', 422, 'An indent line can be on one order line only');
  }
  if (indentLineIds.length > 0) {
    const rows = await db
      .select({ id: indentLines.id, itemId: indentLines.itemId, projectId: indents.projectId, status: indents.status })
      .from(indentLines)
      .innerJoin(indents, eq(indents.id, indentLines.indentId))
      .where(inArray(indentLines.id, indentLineIds));
    const byId = new Map(rows.map((r) => [r.id, r]));
    input.lines.forEach((l, i) => {
      if (!l.indentLineId) return;
      const il = byId.get(l.indentLineId);
      if (!il || il.status !== 'posted' || il.projectId !== input.projectId || il.itemId !== l.itemId) {
        throw new DomainError('BAD_INDENT_LINE', 422, `Line ${i + 1}: the indent line must be an approved indent's, for the same project and item`);
      }
    });
    const ordered = await orderedByIndentLine(db, indentLineIds);
    for (const line of input.lines) {
      if (line.indentLineId && line.expectedOrderedQty !== undefined &&
        aggregateQtyToMilli(line.expectedOrderedQty) !== aggregateQtyToMilli(ordered.get(line.indentLineId) ?? '0')) throw changedIndentAllocation();
    }
  }

  if (!vendor.stateCode && input.lines.some((l) => l.gstBps > 0)) {
    throw new DomainError('PARTY_STATE_REQUIRED', 422, `Set the state or GSTIN of ${vendor.name} to work out the GST`);
  }
  const interState = vendor.stateCode !== null && vendor.stateCode !== project.stateCode;
  const { lines: tax, totals } = poAmounts(input.lines, { interState });
  return {
    header: {
      vendorId: vendor.id,
      projectId: project.id,
      poDate: input.poDate,
      expectedDate: input.expectedDate ?? null,
      placeOfSupply: project.stateCode,
      interState,
      terms: input.terms ?? null,
      notes: input.notes ?? null,
      taxablePaise: totals.taxablePaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      roundOffPaise: totals.roundOffPaise,
      totalPaise: totals.totalPaise,
    },
    lines: input.lines.map((l, i) => {
      const item = itemById.get(l.itemId)!;
      return {
        lineNo: i + 1,
        itemId: item.id,
        description: l.description ?? item.name,
        hsnSac: item.hsnSac,
        unit: item.uom,
        qty: l.qty,
        ratePaise: l.ratePaise,
        gstBps: l.gstBps,
        indentLineId: l.indentLineId ?? null,
        ...tax[i]!,
      };
    }),
  };
}

// The editor sees milliseconds. Both edits and changes in approval status must advance its version.

async function savePo(tx: Tx, id: string, p: PreparedPo): Promise<void> {
  await tx.update(purchaseOrders).set({ ...p.header, updatedAt: nextRevision(purchaseOrders.updatedAt) }).where(eq(purchaseOrders.id, id));
  await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id));
  await tx.insert(purchaseOrderLines).values(p.lines.map((l) => ({ ...l, poId: id })));
}

/** Quantity billed per PO line on live bills (not cancelled), leaving out one bill if asked. */
export async function billedByLine(db: DbOrTx, poLineIds: string[], excludeBillId?: string): Promise<Map<string, string>> {
  if (poLineIds.length === 0) return new Map();
  const rows = await db
    .select({ lineId: purchaseBillLines.poLineId, qty: sql<string>`sum(${purchaseBillLines.qty})::text` })
    .from(purchaseBillLines)
    .innerJoin(purchaseBills, eq(purchaseBills.id, purchaseBillLines.billId))
    .where(
      and(
        inArray(purchaseBillLines.poLineId, poLineIds),
        ne(purchaseBills.status, 'cancelled'),
        excludeBillId ? ne(purchaseBills.id, excludeBillId) : undefined,
      ),
    )
    .groupBy(purchaseBillLines.poLineId);
  return new Map(rows.map((r) => [r.lineId!, milliToQty(aggregateQtyToMilli(r.qty))]));
}

const headerColumns = {
  id: purchaseOrders.id,
  docNo: purchaseOrders.docNo,
  vendorId: purchaseOrders.vendorId,
  vendorName: parties.name,
  projectId: purchaseOrders.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  poDate: purchaseOrders.poDate,
  expectedDate: purchaseOrders.expectedDate,
  placeOfSupply: purchaseOrders.placeOfSupply,
  interState: purchaseOrders.interState,
  terms: purchaseOrders.terms,
  notes: purchaseOrders.notes,
  taxablePaise: purchaseOrders.taxablePaise,
  cgstPaise: purchaseOrders.cgstPaise,
  sgstPaise: purchaseOrders.sgstPaise,
  igstPaise: purchaseOrders.igstPaise,
  roundOffPaise: purchaseOrders.roundOffPaise,
  totalPaise: purchaseOrders.totalPaise,
  status: purchaseOrders.status,
  receiptStatus: purchaseOrders.receiptStatus,
  shortCloseReason: purchaseOrders.shortCloseReason,
  issuedAt: purchaseOrders.issuedAt,
  amendmentNo: purchaseOrders.amendmentNo,
  pendingAmendment: purchaseOrders.pendingAmendment,
  fromGrnId: purchaseOrders.fromGrnId,
  sentAt: purchaseOrders.sentAt,
  sentBy: purchaseOrders.sentBy,
  sentByName: sql<string | null>`(select ${users.name} from ${users} where ${users.id} = ${purchaseOrders.sentBy})`,
  createdBy: purchaseOrders.createdBy,
  createdAt: purchaseOrders.createdAt,
  updatedAt: purchaseOrders.updatedAt,
};

/** An order with vendor and site details, lines (ordered / received / billed), receipts, bills and history. */
export async function getPurchaseOrder(db: DbOrTx, id: string) {
  const [h] = await db
    .select(headerColumns)
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .innerJoin(projects, eq(projects.id, purchaseOrders.projectId))
    .where(eq(purchaseOrders.id, id));
  if (!h) throw docNotFound();
  const [vendor] = await db
    .select({
      name: parties.name,
      tradeName: parties.tradeName,
      gstin: parties.gstin,
      pan: parties.pan,
      stateCode: parties.stateCode,
      phone: parties.phone,
      address: parties.address,
      creditDays: parties.creditDays,
      verificationStatus: parties.verificationStatus,
    })
    .from(parties)
    .where(eq(parties.id, h.vendorId));
  const [site] = await db
    .select({ code: projects.code, name: projects.name, siteAddress: projects.siteAddress, stateCode: projects.stateCode })
    .from(projects)
    .where(eq(projects.id, h.projectId));
  const rows = await db
    .select({
      id: purchaseOrderLines.id,
      lineNo: purchaseOrderLines.lineNo,
      itemId: purchaseOrderLines.itemId,
      itemCode: items.code,
      // Pass 13, 1.6: the delivery form asks for brand, batch and a certificate.
      needsCertificate: items.needsCertificate,
      description: purchaseOrderLines.description,
      hsnSac: purchaseOrderLines.hsnSac,
      unit: purchaseOrderLines.unit,
      qty: purchaseOrderLines.qty,
      ratePaise: purchaseOrderLines.ratePaise,
      gstBps: purchaseOrderLines.gstBps,
      taxablePaise: purchaseOrderLines.taxablePaise,
      cgstPaise: purchaseOrderLines.cgstPaise,
      sgstPaise: purchaseOrderLines.sgstPaise,
      igstPaise: purchaseOrderLines.igstPaise,
      receivedQty: purchaseOrderLines.receivedQty,
      rejectedQty: purchaseOrderLines.rejectedQty,
      indentLineId: purchaseOrderLines.indentLineId,
      indentId: indentLines.indentId,
      indentNo: indents.docNo,
    })
    .from(purchaseOrderLines)
    .innerJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .leftJoin(indentLines, eq(indentLines.id, purchaseOrderLines.indentLineId))
    .leftJoin(indents, eq(indents.id, indentLines.indentId))
    .where(eq(purchaseOrderLines.poId, id))
    .orderBy(asc(purchaseOrderLines.lineNo));
  const billed = await billedByLine(db, rows.map((r) => r.id));
  const lines = rows.map((r) => ({
    ...r,
    qty: qtyOut(r.qty)!,
    receivedQty: qtyOut(r.receivedQty)!,
    rejectedQty: qtyOut(r.rejectedQty)!,
    billedQty: billed.get(r.id) ?? '0.000',
  }));
  const receipts = await db
    .select({
      id: grns.id,
      docNo: grns.docNo,
      grnDate: grns.grnDate,
      challanNo: grns.challanNo,
      vehicleNo: grns.vehicleNo,
      status: grns.status,
      acceptedValuePaise: grns.acceptedValuePaise,
    })
    .from(grns)
    .where(and(eq(grns.purchaseOrderId, id), ne(grns.status, 'cancelled')))
    .orderBy(desc(grns.grnDate), desc(grns.createdAt));
  const bills = await db
    .select({
      id: purchaseBills.id,
      billNo: purchaseBills.billNo,
      billDate: purchaseBills.billDate,
      status: purchaseBills.status,
      docNo: purchaseBills.docNo,
      totalPaise: purchaseBills.totalPaise,
    })
    .from(purchaseBills)
    .where(and(eq(purchaseBills.purchaseOrderId, id), ne(purchaseBills.status, 'cancelled')))
    .orderBy(desc(purchaseBills.billDate));
  const amendments = await db
    .select({
      amendmentNo: purchaseOrderAmendments.amendmentNo,
      reason: purchaseOrderAmendments.reason,
      oldTotalPaise: purchaseOrderAmendments.oldTotalPaise,
      newTotalPaise: purchaseOrderAmendments.newTotalPaise,
      createdBy: purchaseOrderAmendments.createdBy,
      createdAt: purchaseOrderAmendments.createdAt,
      approvedBy: purchaseOrderAmendments.approvedBy,
      approvedAt: purchaseOrderAmendments.approvedAt,
    })
    .from(purchaseOrderAmendments)
    .where(eq(purchaseOrderAmendments.poId, id))
    .orderBy(asc(purchaseOrderAmendments.amendmentNo));
  return {
    ...h,
    vendor: vendor!,
    site: site!,
    lines,
    receipts,
    bills,
    amendments,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type PurchaseOrderDetail = Awaited<ReturnType<typeof getPurchaseOrder>>;

/** Orders without lines, newest first. */
export async function listPurchaseOrders(
  db: DbOrTx,
  f: { status?: DocStatus; receiptStatus?: PoReceiptStatus; vendorId?: string; projectId?: string; projectIds?: string[] },
) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(purchaseOrders.status, f.status) : undefined,
    f.receiptStatus ? eq(purchaseOrders.receiptStatus, f.receiptStatus) : undefined,
    f.vendorId ? eq(purchaseOrders.vendorId, f.vendorId) : undefined,
    f.projectId ? eq(purchaseOrders.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(purchaseOrders.projectId, f.projectIds) : undefined,
  ];
  return db
    .select({
      ...headerColumns,
      lineCount: sql<number>`(select count(*)::int from ${purchaseOrderLines} where ${purchaseOrderLines.poId} = ${purchaseOrders.id})`,
      /** Share of ordered quantity accepted at site, 0-100 (averaged over lines). */
      receivedPct: sql<number>`(select coalesce(round(avg(least(${purchaseOrderLines.receivedQty} / ${purchaseOrderLines.qty}, 1)) * 100), 0)::int from ${purchaseOrderLines} where ${purchaseOrderLines.poId} = ${purchaseOrders.id})`,
    })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .innerJoin(projects, eq(projects.id, purchaseOrders.projectId))
    .where(and(...conds))
    .orderBy(desc(purchaseOrders.poDate), desc(purchaseOrders.createdAt));
}

const MONEY_HEADER = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'roundOffPaise', 'totalPaise'] as const;
const MONEY_LINE = ['ratePaise', 'taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise'] as const;

function omit<T extends object>(obj: T, keys: readonly string[]): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k))) as Partial<T>;
}

/** An order as a supervisor sees it: quantities, no rates, values or bills. */
export function poWithoutMoney(po: PurchaseOrderDetail) {
  const { bills: _b, attachments: _a, vendor, pendingAmendment: _p, amendments, ...rest } = po;
  return {
    ...omit(rest, MONEY_HEADER),
    amendments: amendments.map((a) => pick(a, ['amendmentNo', 'reason', 'approvedAt'])),
    vendor: pick(vendor, ['name', 'tradeName', 'phone']),
    lines: po.lines.map((l) => omit(l, [...MONEY_LINE, 'billedQty'])),
    receipts: po.receipts.map((r) => omit(r, ['acceptedValuePaise'])),
  };
}

function asInput(po: PurchaseOrderDetail): PoCreate {
  return {
    vendorId: po.vendorId,
    projectId: po.projectId,
    poDate: po.poDate,
    expectedDate: po.expectedDate,
    terms: po.terms,
    notes: po.notes,
    lines: po.lines.map((l) => ({
      itemId: l.itemId,
      description: l.description,
      qty: l.qty,
      ratePaise: l.ratePaise,
      gstBps: l.gstBps,
      indentLineId: l.indentLineId,
    })),
  };
}

const snapshot = (po: PurchaseOrderDetail) => omit(po, ['attachments', 'history', 'receipts', 'bills', 'amendments']);

// --- Pass 9, 1.5: an order made from a delivery recorded without one --------------------------------

const notFromDelivery = () => new DomainError('GRN_ORDER_NOT_FROM_DELIVERY', 422, ERROR_MESSAGES.GRN_ORDER_NOT_FROM_DELIVERY);
const alreadyOrdered = () => new DomainError('GRN_ALREADY_ORDERED', 409, ERROR_MESSAGES.GRN_ALREADY_ORDERED);

/**
 * The delivery an order is made from must still wait for an order, with the same supplier and site,
 * every item it brought on the order, and no other live order made from it. The order is dated on or
 * before the delivery (a delivery cannot be dated before its order).
 */
async function checkFromDelivery(tx: Tx, grnId: string, input: Pick<PoCreate, 'vendorId' | 'projectId' | 'poDate' | 'lines'>, exceptPoId?: string) {
  const [g] = await tx.select().from(grns).where(eq(grns.id, grnId)).for('update');
  if (!g) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown delivery');
  if (g.purchaseOrderId !== null) throw alreadyOrdered();
  if (g.status !== 'draft') throw notFromDelivery();
  const [live] = await tx
    .select({ id: purchaseOrders.id })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.fromGrnId, grnId), ne(purchaseOrders.status, 'cancelled'), exceptPoId ? ne(purchaseOrders.id, exceptPoId) : undefined))
    .limit(1);
  if (live) throw alreadyOrdered();
  if (g.vendorId !== input.vendorId || g.projectId !== input.projectId) throw notFromDelivery();
  const delivered = await tx.select({ itemId: grnLines.itemId }).from(grnLines).where(eq(grnLines.grnId, grnId));
  const ordered = new Set(input.lines.map((l) => l.itemId));
  if (delivered.some((d) => !ordered.has(d.itemId))) throw notFromDelivery();
  if (input.poDate > g.grnDate) throw new DomainError('GRN_ORDER_DATE', 422, ERROR_MESSAGES.GRN_ORDER_DATE(g.grnDate));
}

/**
 * On approval of an order made from a delivery that still waits, the delivery takes the order and each
 * of its lines the order line of the same item, in the same transaction. A delivery discarded meanwhile
 * is left alone.
 */
async function linkWaitingDelivery(tx: Tx, poId: string, actor: Actor): Promise<void> {
  const [po] = await tx.select({ fromGrnId: purchaseOrders.fromGrnId, poDate: purchaseOrders.poDate }).from(purchaseOrders).where(eq(purchaseOrders.id, poId));
  if (!po?.fromGrnId) return;
  const [g] = await tx.select().from(grns).where(eq(grns.id, po.fromGrnId)).for('update');
  if (!g || g.status !== 'draft' || g.purchaseOrderId !== null) return;
  // Review M-9: the delivery's date may have moved since the order was made.
  if (po.poDate > g.grnDate) throw new DomainError('GRN_ORDER_DATE', 422, ERROR_MESSAGES.GRN_ORDER_DATE(g.grnDate));
  const poLines = await tx.select({ id: purchaseOrderLines.id, itemId: purchaseOrderLines.itemId }).from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, poId));
  const byItem = new Map(poLines.map((l) => [l.itemId, l.id]));
  const lines = await tx.select().from(grnLines).where(eq(grnLines.grnId, g.id));
  if (lines.some((l) => !byItem.has(l.itemId))) throw notFromDelivery();
  for (const l of lines) await tx.update(grnLines).set({ poLineId: byItem.get(l.itemId)! }).where(eq(grnLines.id, l.id));
  await tx.update(grns).set({ purchaseOrderId: poId, updatedAt: nextRevision(grns.updatedAt) }).where(eq(grns.id, g.id));
  await writeAudit(tx, { actor, action: 'link_order', entity: 'grns', entityId: g.id, before: { purchaseOrderId: null }, after: { purchaseOrderId: poId } });
}

const isUniqueViolation = (e: unknown) => (e as { cause?: { code?: string } })?.cause?.code === '23505' || (e as { code?: string })?.code === '23505';

export async function createPurchaseOrder(tx: Tx, input: PoCreate, actor: Actor, audit: AuditInfo = {}) {
  await lockIndentParents(tx, input.lines.flatMap(line => line.indentLineId ? [line.indentLineId] : []));
  if (input.fromGrnId) await checkFromDelivery(tx, input.fromGrnId, input);
  const p = await preparePo(tx, input);
  const [row] = await tx
    .insert(purchaseOrders)
    .values({ ...p.header, fromGrnId: input.fromGrnId ?? null, createdBy: actor.id })
    .returning({ id: purchaseOrders.id })
    .catch((e: unknown) => {
      if (isUniqueViolation(e)) throw alreadyOrdered();
      throw e;
    });
  await tx.insert(purchaseOrderLines).values(p.lines.map((l) => ({ ...l, poId: row!.id })));
  const after = await getPurchaseOrder(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'purchase_orders', entityId: row!.id, after: snapshot(after) });
  return after;
}

/** Edits a draft order (its creator only); `lines` replaces all lines. */
export async function updatePurchaseOrder(tx: Tx, id: string, patch: PoPatch, actor: Actor, audit: AuditInfo = {}) {
  const locked = await lockPurchaseOrderAllocation(tx, id, patch.lines?.flatMap(line => line.indentLineId ? [line.indentLineId] : []) ?? []);
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} order cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft order');
  const { expectedUpdatedAt, ...changes } = patch;
  // Optional like the other draft editors: a tab from before the check keeps working.
  if (revisionChanged(expectedUpdatedAt, locked.updatedAt)) {
    throw conflict('PO_DRAFT_CHANGED');
  }
  const before = await getPurchaseOrder(tx, id);
  const merged = poCreateSchema.parse({ ...asInput(before), ...changes });
  if (locked.fromGrnId) await checkFromDelivery(tx, locked.fromGrnId, merged, id);
  await savePo(tx, id, await preparePo(tx, merged, before.lines.map((l) => l.itemId)));
  const after = await getPurchaseOrder(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'purchase_orders', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/** Receiving state from the lines: received when every line is fully accepted, partial when any is. */
export function receiptStatusOf(lines: Array<{ qty: string; receivedQty: string }>): PoReceiptStatus {
  const got = lines.filter((l) => qtyToMilli(l.receivedQty) > 0n);
  if (got.length === 0) return 'open';
  return lines.every((l) => qtyToMilli(l.receivedQty) >= qtyToMilli(l.qty)) ? 'received' : 'partial';
}

/**
 * Closes an issued order that will not be delivered in full (owner or manager): nothing more
 * can be received against it. Needs a reason; refused once fully received or already closed.
 */
export async function shortClosePurchaseOrder(tx: Tx, id: string, reason: string, actor: Actor, audit: AuditInfo = {}) {
  const po = await lockPurchaseOrderAllocation(tx, id);
  if (!po) throw docNotFound();
  if (po.status !== 'posted' || (po.receiptStatus !== 'open' && po.receiptStatus !== 'partial')) {
    throw new DomainError('INVALID_TRANSITION', 409, 'Only an issued order still awaiting delivery can be short-closed');
  }
  await tx
    .update(purchaseOrders)
    .set({ receiptStatus: 'short_closed', shortCloseReason: reason, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));
  await tx.insert(approvalActions).values({
    docType: DOC_TYPE,
    docId: id,
    action: 'short_close',
    fromStatus: 'posted',
    toStatus: 'posted',
    actorId: actor.id,
    comment: reason,
  });
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'short_close',
    entity: 'purchase_orders',
    entityId: id,
    before: { receiptStatus: po.receiptStatus },
    after: { receiptStatus: 'short_closed', reason },
  });
}

/** PO lines with what is received but not yet billed (live bills, leaving out `excludeBillId`). */
export async function billableLines(db: DbOrTx, poId: string, excludeBillId?: string) {
  const po = await getPurchaseOrder(db, poId);
  const billed = await billedByLine(db, po.lines.map((l) => l.id), excludeBillId);
  return {
    purchaseOrderId: po.id,
    docNo: po.docNo,
    vendorId: po.vendorId,
    projectId: po.projectId,
    status: po.status,
    lines: po.lines.map((l) => {
      const b = billed.get(l.id) ?? '0.000';
      const left = qtyToMilli(l.receivedQty) - aggregateQtyToMilli(b);
      return {
        poLineId: l.id,
        itemId: l.itemId,
        description: l.description,
        hsnSac: l.hsnSac,
        unit: l.unit,
        ratePaise: l.ratePaise,
        gstBps: l.gstBps,
        orderedQty: l.qty,
        receivedQty: l.receivedQty,
        billedQty: b,
        billableQty: milliToQty(left > 0n ? left : 0n),
      };
    }),
  };
}

// --- changing an issued order (Pass 7, 3.4) -------------------------------------------------------

const notAmendable = () => new DomainError('NOT_AMENDABLE', 409, ERROR_MESSAGES.NOT_AMENDABLE);

/** An order can change while it is issued and still open: not cancelled, not short-closed. */
function assertAmendable(po: { status: string; receiptStatus: string }): void {
  if (po.status !== 'posted' || po.receiptStatus === 'short_closed') throw notAmendable();
}

/** What an order's lines and totals look like, as an amendment records before and after. */
type OrderShape = {
  totalPaise: number;
  lines: Array<{ lineNo: number; itemId: string; description: string; qty: string; ratePaise: number; gstBps: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>;
};

/**
 * Checks a change against the order as it stands now and works out the order after it: a
 * line's quantity never below what was received (PO_QTY_BELOW_RECEIVED) or billed, counting
 * draft bills (PO_QTY_BELOW_BILLED), its rate fixed once any of it is received
 * (PO_RATE_RECEIVED) or billed (PO_RATE_BILLED), a new line's item active and agreed with the vendor
 * (VENDOR_ITEM_NOT_MAPPED), and something must differ (PO_AMENDMENT_UNCHANGED). Taxes and
 * totals are worked out again with the order's own maths.
 */
async function planAmendment(db: DbOrTx, po: PurchaseOrderDetail, change: Pick<PoAmend, 'lines'>) {
  const byId = new Map(po.lines.map((l) => [l.id, l]));
  const wanted = new Map<string, { qty: string; ratePaise: number }>();
  for (const l of change.lines) {
    if (!l.lineId) continue;
    const line = byId.get(l.lineId);
    if (!line) throw new DomainError('BAD_PO_LINE', 422, 'A line is not from this purchase order');
    const name = `Line ${line.lineNo}`;
    const billed = aggregateQtyToMilli(line.billedQty);
    if (qtyToMilli(l.qty) < qtyToMilli(line.receivedQty)) {
      throw new DomainError('PO_QTY_BELOW_RECEIVED', 422, ERROR_MESSAGES.PO_QTY_BELOW_RECEIVED(name, `${trimQty(line.receivedQty)} ${line.unit}`));
    }
    if (qtyToMilli(l.qty) < billed) {
      throw new DomainError('PO_QTY_BELOW_BILLED', 422, ERROR_MESSAGES.PO_QTY_BELOW_BILLED(name, `${trimQty(line.billedQty)} ${line.unit}`));
    }
    if (l.ratePaise !== line.ratePaise) {
      // The delivery credited 2170 at the order rate and the bill clears it at the order rate,
      // so a received line keeps its rate; a price difference goes on a debit note.
      if (qtyToMilli(line.receivedQty) > 0n) throw new DomainError('PO_RATE_RECEIVED', 422, ERROR_MESSAGES.PO_RATE_RECEIVED(name));
      if (billed > 0n) throw new DomainError('PO_RATE_BILLED', 422, ERROR_MESSAGES.PO_RATE_BILLED(name));
    }
    wanted.set(line.id, { qty: l.qty, ratePaise: l.ratePaise });
  }
  const added = change.lines.filter((l) => !l.lineId);
  const itemById = await loadItems(db, added.map((l) => l.itemId!));
  if (added.length > 0) {
    const mapped = new Set(
      (
        await db
          .select({ itemId: vendorItems.itemId })
          .from(vendorItems)
          .where(and(eq(vendorItems.vendorId, po.vendorId), eq(vendorItems.active, true), inArray(vendorItems.itemId, [...itemById.keys()])))
      ).map((r) => r.itemId),
    );
    const missing = [...itemById.values()].filter((i) => !mapped.has(i.id));
    if (missing.length > 0) {
      throw new DomainError('VENDOR_ITEM_NOT_MAPPED', 422, `${po.vendorName} has no agreed rate for ${missing.map((m) => m.name).join(', ')}; map the items to the vendor first`);
    }
    await assertGstRates(db, added.map((l) => l.gstBps ?? itemById.get(l.itemId!)!.gstBps));
  }
  const existing = po.lines.map((l) => ({ ...l, ...(wanted.get(l.id) ?? {}) }));
  const changed = existing.some((l, i) => qtyToMilli(l.qty) !== qtyToMilli(po.lines[i]!.qty) || l.ratePaise !== po.lines[i]!.ratePaise);
  if (!changed && added.length === 0) throw new DomainError('PO_AMENDMENT_UNCHANGED', 422, ERROR_MESSAGES.PO_AMENDMENT_UNCHANGED);
  const next = [
    ...existing.map((l) => ({ id: l.id as string | null, lineNo: l.lineNo, itemId: l.itemId, description: l.description, hsnSac: l.hsnSac, unit: l.unit, qty: milliToQty(qtyToMilli(l.qty)), ratePaise: l.ratePaise, gstBps: l.gstBps })),
    ...added.map((l, i) => {
      const item = itemById.get(l.itemId!)!;
      return { id: null, lineNo: po.lines.length + i + 1, itemId: item.id, description: item.name, hsnSac: item.hsnSac, unit: item.uom, qty: milliToQty(qtyToMilli(l.qty)), ratePaise: l.ratePaise, gstBps: l.gstBps ?? item.gstBps };
    }),
  ];
  const { lines: tax, totals } = poAmounts(next, { interState: po.interState });
  const shape = (rows: Array<OrderShape['lines'][number]>, totalPaise: number): OrderShape => ({ totalPaise, lines: rows });
  const view = (l: { lineNo: number; itemId: string; description: string; qty: string; ratePaise: number; gstBps: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }) =>
    pick(l, ['lineNo', 'itemId', 'description', 'qty', 'ratePaise', 'gstBps', 'taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise']);
  return {
    lines: next.map((l, i) => ({ ...l, ...tax[i]! })),
    totals,
    before: shape(po.lines.map(view), po.totalPaise),
    after: shape(next.map((l, i) => view({ ...l, ...tax[i]! })), totals.totalPaise),
  };
}

/**
 * Proposes a change to an issued order (purchase.manage). The order stays as it is, and
 * deliveries go on against it, until an approver accepts the change. One change waits at a
 * time (PO_AMENDMENT_PENDING).
 */
export async function proposeAmendment(tx: Tx, id: string, input: PoAmend, actor: Actor, audit: AuditInfo = {}) {
  const locked = await lockPurchaseOrderAllocation(tx, id);
  if (!locked) throw docNotFound();
  assertAmendable(locked);
  if (locked.pendingAmendment) throw new DomainError('PO_AMENDMENT_PENDING', 409, ERROR_MESSAGES.PO_AMENDMENT_PENDING);
  const po = await getPurchaseOrder(tx, id);
  const plan = await planAmendment(tx, po, input);
  const pending: PendingPoAmendment = {
    id: randomUUID(),
    reason: input.reason,
    lines: input.lines,
    proposedBy: actor.id,
    proposedAt: new Date().toISOString(),
    oldTotalPaise: po.totalPaise,
    newTotalPaise: plan.totals.totalPaise,
  };
  await tx.update(purchaseOrders).set({ pendingAmendment: pending, updatedAt: nextRevision(purchaseOrders.updatedAt) }).where(eq(purchaseOrders.id, id));
  await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'amend', fromStatus: 'posted', toStatus: 'posted', actorId: actor.id, comment: input.reason });
  await writeAudit(tx, { actor, ...audit, action: 'amend', entity: 'purchase_orders', entityId: id, before: plan.before, after: { ...plan.after, reason: input.reason } });
}

/**
 * Accepts or rejects the waiting change, which must be the one the screen showed (`amendmentId`,
 * PO_AMENDMENT_CHANGED otherwise). Approval follows the order's own rule (the owner, or a
 * manager who did not propose it within the owner limit: OWNER_APPROVAL_REQUIRED above it),
 * checks the change again against what has since been received and billed, applies it under
 * the order lock, numbers it, and keeps the before and after. A rejection needs a comment and
 * may come from the owner, a manager or the person who proposed it.
 */
export async function decideAmendment(tx: Tx, id: string, decision: 'approve' | 'reject', amendmentId: string, comment: string | undefined, actor: Actor, audit: AuditInfo = {}) {
  const locked = await lockPurchaseOrderAllocation(tx, id);
  if (!locked) throw docNotFound();
  const pending = locked.pendingAmendment;
  if (!pending) throw new DomainError('PO_NO_AMENDMENT', 409, ERROR_MESSAGES.PO_NO_AMENDMENT);
  if (pending.id !== amendmentId) throw new DomainError('PO_AMENDMENT_CHANGED', 409, ERROR_MESSAGES.PO_AMENDMENT_CHANGED);
  const note = comment?.trim() || null;
  if (decision === 'reject') {
    if (actor.role !== 'owner' && actor.role !== 'manager' && actor.id !== pending.proposedBy) throw forbidden();
    if (!note) throw new DomainError('COMMENT_REQUIRED', 422, 'Say why the change is rejected');
    await tx.update(purchaseOrders).set({ pendingAmendment: null, updatedAt: nextRevision(purchaseOrders.updatedAt) }).where(eq(purchaseOrders.id, id));
    await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'amend_reject', fromStatus: 'posted', toStatus: 'posted', actorId: actor.id, comment: note });
    await writeAudit(tx, { actor, ...audit, action: 'amend_reject', entity: 'purchase_orders', entityId: id, before: { pendingAmendment: pending }, after: { pendingAmendment: null, comment: note } });
    return;
  }
  assertAmendable(locked);
  const [proposer] = await tx.select({ role: users.role }).from(users).where(eq(users.id, pending.proposedBy));
  const po = await getPurchaseOrder(tx, id);
  const plan = await planAmendment(tx, po, pending);
  const check = checkDocTransition(DOC_TYPE, actor.role, 'approve', {
    status: 'verified',
    isCreator: pending.proposedBy === actor.id,
    creatorRole: proposer!.role,
    ownerSelfApprove: (await getSetting<boolean>(tx, 'approval.owner_self_approve')) === true,
    amountPaise: plan.totals.totalPaise,
    ownerApprovalThresholdPaise: await getSetting<number | null>(tx, 'po.owner_approval_threshold_paise'),
  });
  if (!check.ok) {
    const messages = { FORBIDDEN: 'You do not have permission to do this', SELF_APPROVE: 'You cannot approve a change you proposed', INVALID_TRANSITION: 'This change cannot be approved now', SELF_VERIFY: 'You cannot approve a change you proposed', OWNER_APPROVAL_REQUIRED: "This needs the owner's approval" };
    throw new DomainError(check.code, check.status, check.message ?? messages[check.code]);
  }
  for (const l of plan.lines) {
    const values = { qty: l.qty, ratePaise: l.ratePaise, gstBps: l.gstBps, taxablePaise: l.taxablePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise };
    if (l.id) await tx.update(purchaseOrderLines).set(values).where(eq(purchaseOrderLines.id, l.id));
    else await tx.insert(purchaseOrderLines).values({ ...values, poId: id, lineNo: l.lineNo, itemId: l.itemId, description: l.description, hsnSac: l.hsnSac, unit: l.unit });
  }
  const amendmentNo = locked.amendmentNo + 1;
  const receiptStatus = receiptStatusOf(plan.lines.map((l) => ({ qty: l.qty, receivedQty: po.lines.find((x) => x.id === l.id)?.receivedQty ?? '0' })));
  const t = plan.totals;
  await tx
    .update(purchaseOrders)
    .set({
      taxablePaise: t.taxablePaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise, roundOffPaise: t.roundOffPaise, totalPaise: t.totalPaise,
      receiptStatus, amendmentNo, pendingAmendment: null, updatedAt: nextRevision(purchaseOrders.updatedAt),
    })
    .where(eq(purchaseOrders.id, id));
  await tx.insert(purchaseOrderAmendments).values({
    poId: id, amendmentNo, reason: pending.reason, before: plan.before, after: plan.after, oldTotalPaise: po.totalPaise, newTotalPaise: t.totalPaise,
    createdBy: pending.proposedBy, createdAt: new Date(pending.proposedAt), approvedBy: actor.id,
  });
  await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'amend_approve', fromStatus: 'posted', toStatus: 'posted', actorId: actor.id, comment: note ?? `Amendment ${amendmentNo}: ${pending.reason}` });
  await writeAudit(tx, { actor, ...audit, action: 'amend_approve', entity: 'purchase_orders', entityId: id, before: plan.before, after: { ...plan.after, amendmentNo, reason: pending.reason } });
}

/**
 * Changes waiting on issued orders that this user may approve (the same rule as the approval
 * itself), for the Approvals inbox. The amount is the order total after the change, and
 * `changePaise` the difference the change makes to it.
 */
async function pendingChangesFor(db: DbOrTx, user: AuthUser): Promise<InboxItem[]> {
  if (user.role !== 'owner' && user.role !== 'manager') return [];
  const rows = await db
    .select({ id: purchaseOrders.id, docNo: purchaseOrders.docNo, projectId: purchaseOrders.projectId, pending: purchaseOrders.pendingAmendment, vendorName: parties.name })
    .from(purchaseOrders)
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.status, 'posted'), ne(purchaseOrders.receiptStatus, 'short_closed'), sql`${purchaseOrders.pendingAmendment} is not null`));
  if (rows.length === 0) return [];
  const proposers = [...new Set(rows.map((r) => r.pending!.proposedBy))];
  const roleById = new Map((await db.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, proposers))).map((u) => [u.id, u.role]));
  const ownerSelfApprove = (await getSetting<boolean>(db, 'approval.owner_self_approve')) === true;
  const threshold = await getSetting<number | null>(db, 'po.owner_approval_threshold_paise');
  return rows.flatMap((r) => {
    const p = r.pending!;
    const ok = checkDocTransition(DOC_TYPE, user.role, 'approve', {
      status: 'verified',
      isCreator: p.proposedBy === user.id,
      creatorRole: roleById.get(p.proposedBy) ?? 'accountant',
      ownerSelfApprove,
      amountPaise: p.newTotalPaise,
      ownerApprovalThresholdPaise: threshold,
    }).ok;
    if (!ok) return [];
    const proposedAt = new Date(p.proposedAt);
    return [{
      docType: DOC_TYPE, id: r.id, status: 'posted' as const, date: todayIst(proposedAt), amountPaise: p.newTotalPaise,
      narration: `Change to ${r.docNo ?? 'order'} (${r.vendorName}): ${p.reason}`, projectId: r.projectId, createdBy: p.proposedBy, createdAt: proposedAt, pendingChange: true,
      changePaise: p.newTotalPaise - p.oldTotalPaise,
    }];
  });
}
registerInboxSource(pendingChangesFor);

type PoDoc = WorkflowDoc & { vendorId: string; poDate: string };

const docColumns = {
  id: purchaseOrders.id,
  status: purchaseOrders.status,
  date: purchaseOrders.poDate,
  poDate: purchaseOrders.poDate,
  projectId: purchaseOrders.projectId,
  createdBy: purchaseOrders.createdBy,
  vendorId: purchaseOrders.vendorId,
  amountPaise: purchaseOrders.totalPaise,
};

registerDocType<PoDoc>(DOC_TYPE, {
  table: purchaseOrders as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(purchaseOrders).where(eq(purchaseOrders.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    if (!(await lockPurchaseOrderAllocation(tx, id))) return null;
    const [r] = await tx.select(docColumns).from(purchaseOrders).where(eq(purchaseOrders.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  // Re-checks the order against today's masters and refreshes its amounts.
  async beforeSubmit(tx, doc) {
    const po = await getPurchaseOrder(tx, doc.id);
    const prepared = await preparePo(tx, asInput(po));
    await savePo(tx, doc.id, prepared);
    doc.amountPaise = prepared.header.totalPaise;
  },
  /**
   * Issue: the vendor must be physically verified (VENDOR_NOT_VERIFIED) and hold an active
   * rate effective on the order date for every item (VENDOR_ITEM_NOT_MAPPED / VENDOR_RATE_NOT_EFFECTIVE). The order takes the next PO
   * number of its date's FY; no journal entry (an order is not a financial event).
   */
  async post(tx, doc, actor) {
    const [vendor] = await tx.select().from(parties).where(eq(parties.id, doc.vendorId)).for('share');
    if (vendor && !vendor.active) throw new DomainError('BAD_PARTY', 422, `${vendor.name} is inactive`);
    if (!vendor || vendor.verificationStatus !== 'verified') {
      throw new DomainError('VENDOR_NOT_VERIFIED', 422, `${vendor?.name ?? 'The vendor'} has not been physically verified; verify the vendor before approving this order`);
    }
    // Hold the master and mapping decisions through issue, even if an edit is in flight.
    const lines = await tx
      .select({ itemId: purchaseOrderLines.itemId, name: items.name, active: items.active })
      .from(purchaseOrderLines)
      .innerJoin(items, eq(items.id, purchaseOrderLines.itemId))
      .where(eq(purchaseOrderLines.poId, doc.id))
      .orderBy(asc(items.id))
      .for('share', { of: items });
    const inactive = lines.find(line => !line.active);
    if (inactive) throw new DomainError('ITEM_INACTIVE', 422, `${inactive.name} is inactive`);
    const mapped = new Map(
      (
        await tx
          .select({ itemId: vendorItems.itemId, validFrom: vendorItems.validFrom })
          .from(vendorItems)
          .where(and(eq(vendorItems.vendorId, doc.vendorId), eq(vendorItems.active, true), inArray(vendorItems.itemId, lines.map(line => line.itemId))))
          .orderBy(asc(vendorItems.itemId))
          .for('share')
      ).map((r) => [r.itemId, r.validFrom]),
    );
    const missing = lines.filter((l) => !mapped.has(l.itemId));
    if (missing.length > 0) {
      throw new DomainError('VENDOR_ITEM_NOT_MAPPED', 422, `${vendor.name} has no agreed rate for ${missing.map((m) => m.name).join(', ')}; map the items to the vendor first`);
    }
    const future = lines.find(line => mapped.get(line.itemId)! > doc.poDate);
    if (future) throw new DomainError('VENDOR_RATE_NOT_EFFECTIVE', 422,
      `${future.name}: the supplier rate starts on ${mapped.get(future.itemId)}. Review the supplier rate start or correct the purchase order date before issuing.`);
    const entryNo = await nextNumber(tx, PURCHASE_ORDER_PREFIX, fyOf(doc.poDate));
    await tx.update(purchaseOrders).set({ issuedAt: new Date(), receiptStatus: 'open' }).where(eq(purchaseOrders.id, doc.id));
    await linkWaitingDelivery(tx, doc.id, actor);
    return { entryNo, entryId: null };
  },
  async cancel(tx, doc) {
    const [got] = await tx.select({ id: grns.id }).from(grns).where(and(eq(grns.purchaseOrderId, doc.id), eq(grns.status, 'posted'))).limit(1);
    if (got) throw new DomainError('PO_HAS_RECEIPTS', 409, 'Goods were received against this order; short-close it instead');
    const [bill] = await tx
      .select({ id: purchaseBills.id })
      .from(purchaseBills)
      .where(and(eq(purchaseBills.purchaseOrderId, doc.id), ne(purchaseBills.status, 'cancelled')))
      .limit(1);
    if (bill) throw new DomainError('PO_HAS_BILLS', 409, 'A bill is linked to this order; cancel the bill first');
    const [draft] = await tx.select({ id: grns.id }).from(grns).where(and(eq(grns.purchaseOrderId, doc.id), eq(grns.status, 'draft'))).limit(1);
    if (draft) throw new DomainError('PO_HAS_DRAFT_RECEIPTS', 409, 'A delivery is being recorded against this order; discard it first');
  },
  // PO attachments are vendor quotations with rates: not for supervisors (their PO view has its own route).
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: purchaseOrders.id,
        status: purchaseOrders.status,
        date: purchaseOrders.poDate,
        amountPaise: purchaseOrders.totalPaise,
        narration: sql<string>`${parties.name} || ' order for ' || ${projects.code}`,
        projectId: purchaseOrders.projectId,
        createdBy: purchaseOrders.createdBy,
        createdAt: purchaseOrders.createdAt,
      })
      .from(purchaseOrders)
      .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
      .innerJoin(projects, eq(projects.id, purchaseOrders.projectId))
      .where(inArray(purchaseOrders.status, statuses));
  },
});

/**
 * Purchase orders: purchase.manage creates and edits drafts; the office acts through the
 * workflow; owner or manager short-closes. Supervisors read issued orders of their projects
 * without money (to receive against them).
 */
export async function purchaseOrderRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('purchase.manage')];
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  const supervisorView = (user: AuthUser, po: PurchaseOrderDetail) => {
    if (po.status !== 'posted' || !user.projectIds.includes(po.projectId)) throw forbidden();
    return poWithoutMoney(po);
  };

  app.get('/api/purchase-orders', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    if (req.user.role === 'supervisor') {
      const rows = await listPurchaseOrders(app.db, { ...q, status: 'posted', projectIds: req.user.projectIds });
      // A waiting change carries rates and totals: the supervisor learns only that one waits.
      return rows.map(({ pendingAmendment, ...r }) => ({ ...omit(r, MONEY_HEADER), hasPendingAmendment: pendingAmendment != null }));
    }
    return listPurchaseOrders(app.db, q);
  });

  app.get('/api/purchase-orders/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const po = await getPurchaseOrder(app.db, id);
    if (req.user.role === 'supervisor') return supervisorView(req.user, po);
    return withPeople(app.db, po);
  });

  app.get('/api/purchase-orders/:id/billable', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { excludeBillId } = billableQuery.parse(req.query);
    return billableLines(app.db, id, excludeBillId);
  });

  app.post('/api/purchase-orders', { preHandler: writers }, async (req, reply) => {
    const body = poCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createPurchaseOrder(tx, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, created));
  });

  app.patch('/api/purchase-orders/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = poPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return withPeople(app.db, await app.db.transaction((tx) => updatePurchaseOrder(tx, id, patch, actor, audit)));
  });

  app.post('/api/purchase-orders/:id/amend', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = poAmendSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await proposeAmendment(tx, id, body, actor, audit);
      return withPeople(tx, await getPurchaseOrder(tx, id));
    });
  });

  app.post('/api/purchase-orders/:id/amendment/:decision', { preHandler: office }, async (req) => {
    const { id, decision } = z.object({ id: z.string().uuid(), decision: z.enum(['approve', 'reject']) }).parse(req.params);
    const { amendmentId, comment } = poAmendmentDecisionSchema.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await decideAmendment(tx, id, decision, amendmentId, comment, actor, audit);
      return withPeople(tx, await getPurchaseOrder(tx, id));
    });
  });

  app.post('/api/purchase-orders/:id/short-close', { preHandler: [app.authenticate, requireRole('owner', 'manager')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = poShortCloseSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await shortClosePurchaseOrder(tx, id, reason, actor, audit);
      return withPeople(tx, await getPurchaseOrder(tx, id));
    });
  });

  // Pass 9, 1.7: the approved order goes to the supplier on WhatsApp, as a wa.me link the
  // office opens; the message carries no rate. Pressing send records when and by whom.
  app.get('/api/purchase-orders/:id/share-text', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    return poShareText(app.db, await issuedOrder(app.db, id));
  });

  app.post('/api/purchase-orders/:id/sent', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await issuedOrder(tx, id, true);
      const [row] = await tx.update(purchaseOrders).set({ sentAt: sql`now()`, sentBy: actor.id }).where(eq(purchaseOrders.id, id)).returning({ sentAt: purchaseOrders.sentAt });
      await writeAudit(tx, { actor, action: 'sent', entity: 'purchase_orders', entityId: id, after: { sentAt: row!.sentAt, by: 'whatsapp' }, ...audit });
      const po = await getPurchaseOrder(tx, id);
      return { sentAt: po.sentAt, sentBy: po.sentBy, sentByName: po.sentByName };
    });
  });

  app.post('/api/purchase-orders/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    if (!(await getDocType(DOC_TYPE).load(app.db, id))) throw docNotFound();
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      return withPeople(tx, await getPurchaseOrder(tx, id));
    });
  });
}

/** Pass 9, 1.7: an order can be sent once it is approved (issued) and not cancelled. */
async function issuedOrder(db: DbOrTx, id: string, lock = false) {
  const q = db.select({ id: purchaseOrders.id, status: purchaseOrders.status }).from(purchaseOrders).where(eq(purchaseOrders.id, id));
  const [po] = lock ? await q.for('update') : await q;
  if (!po) throw docNotFound();
  if (po.status !== 'posted') throw new DomainError('PO_NOT_APPROVED', 409, ERROR_MESSAGES.PO_NOT_APPROVED);
  return po.id;
}

/**
 * "PO {no} from {company} for {site}: {n} items, deliver by {date}. Site contact {name} {phone}."
 * No rate or amount: the PDF carries those.
 */
export async function poShareText(db: DbOrTx, id: string): Promise<{ phone: string | null; text: string }> {
  const po = await getPurchaseOrder(db, id);
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const [contact] = await db
    .select({ name: users.name, phone: users.phone })
    .from(userProjects)
    .innerJoin(users, eq(users.id, userProjects.userId))
    .where(and(eq(userProjects.projectId, po.projectId), eq(users.role, 'supervisor'), eq(users.active, true)))
    .orderBy(asc(users.name))
    .limit(1);
  const n = po.lines.length;
  const by = po.expectedDate ? `, deliver by ${indianDate(po.expectedDate)}` : '';
  const site = contact ? ` Site contact ${contact.name}${contact.phone ? ` ${contact.phone}` : ''}.` : '';
  return { phone: po.vendor?.phone ?? null, text: `PO ${po.docNo} from ${company} for ${po.site?.code ?? po.projectCode}: ${n} ${n === 1 ? 'item' : 'items'}${by}.${site}` };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-24 → 24 Dec 2026 */
const indianDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
