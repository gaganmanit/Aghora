import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, milliToQty, qtyToMilli, TDS_SECTION_393_NOTE, tdsSectionLabel, workBeforeErpSchema } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { workOrderItems, workOrderItemsBeforeErp, workOrders } from '../db/schema/contracts.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { docNotFound } from '../approvals/workflow.js';
import { DomainError } from '../errors.js';
import { actorAndAudit } from './common.js';

/**
 * Pass 11, 3.4 (research C2): work on an issued order that was done and settled with the contractor
 * before the ERP, entered once per item with the signed statement filed in Documents on the site.
 * It counts as earlier quantity in the measurement book (so the over-quantity rule sees it) and in
 * the order's progress, labelled "before the ERP". RA bills bill measurement lines only, so it is
 * never billed. Nothing posts.
 *
 * Claude's call (owner can change): nothing posts for work settled before the ERP. It was paid
 * before the books began, so the money is in the opening bank balance and the partners' capital; a
 * posting would only have to be reversed again. The TDS deducted then is kept for the year's total,
 * outside `tdsQuarter` (which reads journals). CA to confirm.
 */

/** Quantity (thousandths) settled before the ERP, per work-order item. */
export async function beforeErpQtyByItem(db: DbOrTx, woItemIds: string[]): Promise<Map<string, bigint>> {
  if (woItemIds.length === 0) return new Map();
  const rows = await db
    .select({ id: workOrderItemsBeforeErp.woItemId, qty: workOrderItemsBeforeErp.qty })
    .from(workOrderItemsBeforeErp)
    .where(inArray(workOrderItemsBeforeErp.woItemId, woItemIds));
  return new Map(rows.map((r) => [r.id, qtyToMilli(r.qty)]));
}

/** The order's work before the ERP: each item's line and the totals, with the TDS label (section 393 note). */
export async function workBeforeErp(db: DbOrTx, woId: string) {
  const [wo] = await db.select({ id: workOrders.id, tdsSection: workOrders.tdsSection }).from(workOrders).where(eq(workOrders.id, woId));
  if (!wo) throw docNotFound();
  const rows = await db
    .select({
      woItemId: workOrderItemsBeforeErp.woItemId,
      lineNo: workOrderItems.lineNo,
      description: workOrderItems.description,
      uom: workOrderItems.uom,
      qty: workOrderItemsBeforeErp.qty,
      settledPaise: workOrderItemsBeforeErp.settledPaise,
      tdsPaise: workOrderItemsBeforeErp.tdsPaise,
      statementDocumentId: workOrderItemsBeforeErp.statementDocumentId,
      statementTitle: dmsDocuments.title,
      note: workOrderItemsBeforeErp.note,
      createdAt: workOrderItemsBeforeErp.createdAt,
    })
    .from(workOrderItemsBeforeErp)
    .innerJoin(workOrderItems, eq(workOrderItems.id, workOrderItemsBeforeErp.woItemId))
    .innerJoin(dmsDocuments, eq(dmsDocuments.id, workOrderItemsBeforeErp.statementDocumentId))
    .where(eq(workOrderItems.workOrderId, woId))
    .orderBy(asc(workOrderItems.lineNo));
  const settledPaise = rows.reduce((s, r) => s + r.settledPaise, 0);
  const tdsPaise = rows.reduce((s, r) => s + r.tdsPaise, 0);
  return {
    lines: rows.map((r) => ({ ...r, qty: milliToQty(qtyToMilli(r.qty)) })),
    settledPaise,
    tdsPaise,
    /** "Settled before the ERP: ₹x, TDS deducted then ₹y" (empty when nothing was settled). */
    text: rows.length === 0 ? '' : `Settled before the ERP: ${rupeesText(settledPaise)}, TDS deducted then ${rupeesText(tdsPaise)}`,
    tdsLabel: wo.tdsSection ? tdsSectionLabel(wo.tdsSection) : `TDS (${TDS_SECTION_393_NOTE})`,
  };
}

const idParams = z.object({ id: z.string().uuid() });

export async function beforeErpRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('contracts.manage')];
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/work-orders/:id/before-erp', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    return workBeforeErp(app.db, id);
  });

  app.post('/api/work-orders/:id/before-erp', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = workBeforeErpSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, id)).for('update');
      if (!wo) throw docNotFound();
      if (wo.status !== 'posted') throw new DomainError('WO_NOT_ISSUED', 409, ERROR_MESSAGES.BEFORE_ERP_WO_NOT_ISSUED);
      const [statement] = await tx
        .select({ id: dmsDocuments.id })
        .from(dmsDocuments)
        .where(and(eq(dmsDocuments.id, body.statementDocumentId), eq(dmsDocuments.projectId, wo.projectId), isNull(dmsDocuments.archivedAt)));
      if (!statement) throw new DomainError('BEFORE_ERP_NEEDS_STATEMENT', 422, ERROR_MESSAGES.BEFORE_ERP_NEEDS_STATEMENT);
      const items = new Map((await tx.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, id))).map((i) => [i.id, i]));
      const already = await beforeErpQtyByItem(tx, [...items.keys()]);
      const seen = new Set<string>();
      for (const l of body.lines) {
        const item = items.get(l.woItemId.toLowerCase());
        if (!item) throw new DomainError('BAD_RATE_ITEM', 422, ERROR_MESSAGES.BEFORE_ERP_NOT_ON_ORDER);
        if (already.has(item.id) || seen.has(item.id)) throw new DomainError('BEFORE_ERP_EXISTS', 409, ERROR_MESSAGES.BEFORE_ERP_EXISTS(item.description));
        seen.add(item.id);
        if (qtyToMilli(l.qty) > qtyToMilli(item.qty)) throw new DomainError('BEFORE_ERP_MORE_THAN_ORDER', 422, ERROR_MESSAGES.BEFORE_ERP_MORE_THAN_ORDER(item.description, milliToQty(qtyToMilli(item.qty)), item.uom));
        const row = { woItemId: item.id, qty: l.qty, settledPaise: l.settledPaise, tdsPaise: l.tdsPaise ?? 0, statementDocumentId: statement.id, note: body.note ?? null, createdBy: actor.id };
        await tx.insert(workOrderItemsBeforeErp).values(row);
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'work_order_items_before_erp', entityId: item.id, after: { ...row, workOrderId: id } });
      }
    });
    return reply.status(201).send(await workBeforeErp(app.db, id));
  });
}
