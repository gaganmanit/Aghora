import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIONS, ERROR_MESSAGES, milliToQty, qtyToMilli, qtyValuePaise, trimQty, woVariationCreateSchema, type WoVariationCreate } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import {
  assertCanRead,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import {
  measurementBooks,
  measurementLines,
  rateCardItems,
  workOrderItems,
  workOrders,
  workOrderVariationLines,
  workOrderVariations,
} from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { nextRevision } from '../db/revision.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, qtyOut, type AuditInfo } from './common.js';

const DOC_TYPE = 'wo_variation';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const OPEN = ['draft', 'submitted', 'verified'] as const;

type WoRow = typeof workOrders.$inferSelect;
type PreparedLine = Omit<typeof workOrderVariationLines.$inferInsert, 'id' | 'variationId' | 'prevQty' | 'newItemId'> & { cardRatePaise: number | null };

const notVariable = () => new DomainError('NOT_VARIABLE', 409, ERROR_MESSAGES.NOT_VARIABLE);

/** The order, locked: variations, measurements and closing of one order are taken in turn. */
async function lockOrder(tx: Tx, woId: string): Promise<WoRow> {
  const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, woId)).for('update');
  if (!wo) throw docNotFound();
  return wo;
}

function assertVariable(wo: WoRow) {
  if (wo.status !== 'posted' || wo.workStatus !== 'open') throw notVariable();
}

/** Quantity measured so far on each item: every sheet not cancelled (being recorded, verified or billed). */
async function measuredQty(db: DbOrTx, woItemIds: string[]): Promise<Map<string, bigint>> {
  if (woItemIds.length === 0) return new Map();
  const rows = await db
    .select({ id: measurementLines.woItemId, qty: sql<string>`coalesce(sum(${measurementLines.qty}), 0)::numeric(14,3)::text` })
    .from(measurementLines)
    .innerJoin(measurementBooks, eq(measurementBooks.id, measurementLines.mbId))
    .where(and(inArray(measurementLines.woItemId, woItemIds), ne(measurementBooks.status, 'cancelled')))
    .groupBy(measurementLines.woItemId);
  return new Map(rows.map((r) => [r.id, qtyToMilli(r.qty)]));
}

/**
 * Checks a variation against the order as it stands: a changed line names an item of the order
 * with a different quantity (WO_VARIATION_UNCHANGED), never below what is measured on it
 * (WO_QTY_BELOW_MEASURED); a new line is an active item of the order's rate card
 * (BAD_RATE_ITEM) not already on the order (WO_VARIATION_ITEM_ON_ORDER), at the card rate
 * unless another is agreed.
 */
async function prepareLines(db: DbOrTx, wo: WoRow, lines: WoVariationCreate['lines']): Promise<PreparedLine[]> {
  const items = await db.select().from(workOrderItems).where(eq(workOrderItems.workOrderId, wo.id));
  const byId = new Map(items.map((i) => [i.id, i]));
  const measured = await measuredQty(db, lines.flatMap((l) => (l.woItemId ? [l.woItemId] : [])));
  const rateIds = lines.flatMap((l) => (l.rateItemId ? [l.rateItemId] : []));
  const cardItems = rateIds.length ? await db.select().from(rateCardItems).where(inArray(rateCardItems.id, rateIds)) : [];
  const cardById = new Map(cardItems.map((i) => [i.id, i]));
  return lines.map((l, n) => {
    const qty = milliToQty(qtyToMilli(l.qty));
    if (l.woItemId) {
      const item = byId.get(l.woItemId);
      if (!item) throw new DomainError('BAD_WO_ITEM', 422, `Line ${n + 1} is not an item of this work order`);
      if (qtyToMilli(qty) === qtyToMilli(item.qty)) throw new DomainError('WO_VARIATION_UNCHANGED', 422, ERROR_MESSAGES.WO_VARIATION_UNCHANGED(item.description));
      const done = measured.get(item.id) ?? 0n;
      if (qtyToMilli(qty) < done) {
        throw new DomainError('WO_QTY_BELOW_MEASURED', 422, ERROR_MESSAGES.WO_QTY_BELOW_MEASURED(item.description, `${trimQty(milliToQty(done))} ${item.uom}`));
      }
      return { lineNo: n + 1, woItemId: item.id, rateItemId: null, description: item.description, unit: item.uom, qty, ratePaise: item.ratePaise, cardRatePaise: null };
    }
    const ri = cardById.get(l.rateItemId!);
    if (!ri || ri.rateCardId !== wo.rateCardId || !ri.active) throw new DomainError('BAD_RATE_ITEM', 422, `Line ${n + 1} is not an item of the order's rate card`);
    if (items.some((i) => i.rateItemId === ri.id)) throw new DomainError('WO_VARIATION_ITEM_ON_ORDER', 422, ERROR_MESSAGES.WO_VARIATION_ITEM_ON_ORDER(ri.description));
    return { lineNo: n + 1, woItemId: null, rateItemId: ri.id, description: l.description ?? ri.description, unit: ri.uom, qty, ratePaise: l.ratePaise ?? ri.ratePaise, cardRatePaise: ri.ratePaise };
  });
}

const storedLines = (db: DbOrTx, variationId: string) =>
  db.select().from(workOrderVariationLines).where(eq(workOrderVariationLines.variationId, variationId)).orderBy(asc(workOrderVariationLines.lineNo));

const asInput = (rows: Awaited<ReturnType<typeof storedLines>>): WoVariationCreate['lines'] =>
  rows.map((l) => (l.woItemId ? { woItemId: l.woItemId, qty: l.qty } : { rateItemId: l.rateItemId!, description: l.description, qty: l.qty, ratePaise: l.ratePaise }));

async function writeLines(tx: Tx, variationId: string, lines: PreparedLine[]) {
  await tx.delete(workOrderVariationLines).where(eq(workOrderVariationLines.variationId, variationId));
  await tx.insert(workOrderVariationLines).values(lines.map(({ cardRatePaise: _card, ...l }) => ({ ...l, variationId })));
}

/** A variation with its order, lines (what each replaced, once approved) and history. */
export async function getVariation(db: DbOrTx, id: string) {
  const [v] = await db
    .select({
      id: workOrderVariations.id,
      workOrderId: workOrderVariations.workOrderId,
      variationNo: workOrderVariations.variationNo,
      reason: workOrderVariations.reason,
      status: workOrderVariations.status,
      docNo: workOrderVariations.docNo,
      createdBy: workOrderVariations.createdBy,
      createdAt: workOrderVariations.createdAt,
      updatedAt: workOrderVariations.updatedAt,
      woNo: workOrders.docNo,
      woTitle: workOrders.title,
      projectId: workOrders.projectId,
      projectCode: projects.code,
      contractorName: parties.name,
    })
    .from(workOrderVariations)
    .innerJoin(workOrders, eq(workOrders.id, workOrderVariations.workOrderId))
    .innerJoin(projects, eq(projects.id, workOrders.projectId))
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .where(eq(workOrderVariations.id, id));
  if (!v) throw docNotFound();
  const lines = await storedLines(db, id);
  const current = await currentQty(db, lines.flatMap((l) => (l.woItemId ? [l.woItemId] : [])));
  const cardIds = lines.flatMap((l) => (l.rateItemId ? [l.rateItemId] : []));
  const card = new Map(
    cardIds.length ? (await db.select({ id: rateCardItems.id, ratePaise: rateCardItems.ratePaise }).from(rateCardItems).where(inArray(rateCardItems.id, cardIds))).map((r) => [r.id, r.ratePaise]) : [],
  );
  return {
    ...v,
    lines: lines.map((l) => ({
      lineNo: l.lineNo,
      woItemId: l.woItemId,
      rateItemId: l.rateItemId,
      newItemId: l.newItemId,
      isNew: l.woItemId === null,
      description: l.description,
      unit: l.unit,
      qty: qtyOut(l.qty)!,
      ratePaise: l.ratePaise,
      /** New items: the rate card's rate, so the approver sees when the agreed rate differs. */
      cardRatePaise: l.rateItemId ? (card.get(l.rateItemId) ?? null) : null,
      /** The order's quantity this line replaced (once approved). */
      prevQty: qtyOut(l.prevQty),
      /** Before approval: the order's quantity now. */
      orderQty: l.woItemId ? (current.get(l.woItemId) ?? null) : null,
    })),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type VariationDetail = Awaited<ReturnType<typeof getVariation>>;

async function currentQty(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db.select({ id: workOrderItems.id, qty: workOrderItems.qty }).from(workOrderItems).where(inArray(workOrderItems.id, ids));
  return new Map(rows.map((r) => [r.id, qtyOut(r.qty)!]));
}

/** The variations of an order that are not discarded, oldest first, with their lines. */
export async function variationsOf(db: DbOrTx, woId: string) {
  const rows = await db
    .select({ id: workOrderVariations.id })
    .from(workOrderVariations)
    .where(and(eq(workOrderVariations.workOrderId, woId), ne(workOrderVariations.status, 'cancelled')))
    .orderBy(asc(workOrderVariations.variationNo));
  const out = [];
  for (const r of rows) {
    const { history: _h, woNo: _n, woTitle: _t, projectId: _p, projectCode: _c, contractorName: _k, ...v } = await getVariation(db, r.id);
    out.push(v);
  }
  return out;
}

/**
 * Drafts a variation of an issued, open order (NOT_VARIABLE otherwise), one at a time
 * (WO_VARIATION_PENDING), numbered next on the order. Nothing on the order changes until it is
 * approved.
 */
export async function createVariation(tx: Tx, woId: string, input: WoVariationCreate, actor: Actor, audit: AuditInfo = {}) {
  const wo = await lockOrder(tx, woId);
  assertVariable(wo);
  const [pending] = await tx
    .select({ id: workOrderVariations.id })
    .from(workOrderVariations)
    .where(and(eq(workOrderVariations.workOrderId, woId), inArray(workOrderVariations.status, [...OPEN])))
    .limit(1);
  if (pending) throw new DomainError('WO_VARIATION_PENDING', 409, ERROR_MESSAGES.WO_VARIATION_PENDING);
  const lines = await prepareLines(tx, wo, input.lines);
  const [last] = await tx
    .select({ n: sql<number>`coalesce(max(${workOrderVariations.variationNo}), 0)::int` })
    .from(workOrderVariations)
    .where(eq(workOrderVariations.workOrderId, woId));
  const [row] = await tx
    .insert(workOrderVariations)
    .values({ workOrderId: woId, variationNo: (last?.n ?? 0) + 1, reason: input.reason, createdBy: actor.id })
    .returning({ id: workOrderVariations.id });
  await writeLines(tx, row!.id, lines);
  const after = await getVariation(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'work_order_variations', entityId: row!.id, after: { ...after, history: undefined } });
  return after;
}

type VariationDoc = WorkflowDoc & { workOrderId: string; variationNo: number };

const docColumns = {
  id: workOrderVariations.id,
  status: workOrderVariations.status,
  date: sql<string>`(${workOrderVariations.createdAt} at time zone 'Asia/Kolkata')::date::text`,
  projectId: workOrders.projectId,
  createdBy: workOrderVariations.createdBy,
  journalEntryId: workOrderVariations.journalEntryId,
  workOrderId: workOrderVariations.workOrderId,
  variationNo: workOrderVariations.variationNo,
};

registerDocType<VariationDoc>(DOC_TYPE, {
  table: workOrderVariations,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(workOrderVariations).innerJoin(workOrders, eq(workOrders.id, workOrderVariations.workOrderId)).where(eq(workOrderVariations.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx
      .select(docColumns)
      .from(workOrderVariations)
      .innerJoin(workOrders, eq(workOrders.id, workOrderVariations.workOrderId))
      .where(eq(workOrderVariations.id, id))
      .for('update', { of: workOrderVariations });
    return r ?? null;
  },
  /** Submit: checked again against the order as it stands now. */
  async beforeSubmit(tx, doc) {
    const wo = await lockOrder(tx, doc.workOrderId);
    assertVariable(wo);
    await writeLines(tx, doc.id, await prepareLines(tx, wo, asInput(await storedLines(tx, doc.id))));
  },
  /** A new item priced away from the rate card is approved only with the approver's reason, as on a work order. */
  async beforeApprove(tx, doc, comment, actor) {
    const wo = await lockOrder(tx, doc.workOrderId);
    const lines = await prepareLines(tx, wo, asInput(await storedLines(tx, doc.id)));
    const overrides = lines.filter((l) => l.cardRatePaise !== null && l.cardRatePaise !== l.ratePaise);
    if (overrides.length === 0) return;
    if (!comment) {
      throw new DomainError('RATE_OVERRIDE_COMMENT_REQUIRED', 422, `${overrides.map((o) => o.description).join(', ')}: the rate differs from the rate card; say why it is agreed`);
    }
    await writeAudit(tx, { actor, action: 'approve_rate_override', entity: 'work_order_variations', entityId: doc.id, after: { comment, overrides: overrides.map((o) => ({ description: o.description, cardRatePaise: o.cardRatePaise, ratePaise: o.ratePaise })) } });
  },
  /**
   * Approval changes the order: a changed line sets the item's quantity (never below what is
   * measured), a new line becomes a new item that can be measured. Each line keeps the quantity
   * it replaced; the order's value follows. Numbered "{order no}/V{n}".
   */
  async post(tx, doc) {
    const wo = await lockOrder(tx, doc.workOrderId);
    assertVariable(wo);
    const stored = await storedLines(tx, doc.id);
    const lines = await prepareLines(tx, wo, asInput(stored));
    const [top] = await tx
      .select({ n: sql<number>`coalesce(max(${workOrderItems.lineNo}), 0)::int` })
      .from(workOrderItems)
      .where(eq(workOrderItems.workOrderId, wo.id));
    let next = top?.n ?? 0;
    for (const [n, l] of lines.entries()) {
      const lineId = stored[n]!.id;
      if (l.woItemId) {
        const [item] = await tx.select().from(workOrderItems).where(eq(workOrderItems.id, l.woItemId)).for('update');
        await tx.update(workOrderItems).set({ qty: l.qty, amountPaise: qtyValuePaise(qtyToMilli(l.qty), item!.ratePaise) }).where(eq(workOrderItems.id, item!.id));
        await tx.update(workOrderVariationLines).set({ prevQty: item!.qty }).where(eq(workOrderVariationLines.id, lineId));
      } else {
        const [ri] = await tx.select().from(rateCardItems).where(eq(rateCardItems.id, l.rateItemId!));
        const [created] = await tx
          .insert(workOrderItems)
          .values({
            workOrderId: wo.id,
            lineNo: ++next,
            rateItemId: ri!.id,
            description: l.description,
            uom: ri!.uom,
            measureType: ri!.measureType,
            qty: l.qty,
            ratePaise: l.ratePaise,
            cardRatePaise: ri!.ratePaise,
            gstBps: ri!.gstBps,
            sac: ri!.sac,
            normId: ri!.normId,
            amountPaise: qtyValuePaise(qtyToMilli(l.qty), l.ratePaise),
          })
          .returning({ id: workOrderItems.id });
        await tx.update(workOrderVariationLines).set({ newItemId: created!.id }).where(eq(workOrderVariationLines.id, lineId));
      }
    }
    const [total] = await tx
      .select({ v: sql<string>`coalesce(sum(${workOrderItems.amountPaise}), 0)::text` })
      .from(workOrderItems)
      .where(eq(workOrderItems.workOrderId, wo.id));
    await tx.update(workOrders).set({ valuePaise: Number(total!.v), updatedAt: nextRevision(workOrders.updatedAt) }).where(eq(workOrders.id, wo.id));
    return { entryNo: `${wo.docNo}/V${doc.variationNo}`, entryId: null };
  },
  async cancel() {
    throw new DomainError('INVALID_TRANSITION', 409, ERROR_MESSAGES.WO_VARIATION_KEPT);
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: workOrderVariations.id,
        status: workOrderVariations.status,
        date: sql<string>`(${workOrderVariations.createdAt} at time zone 'Asia/Kolkata')::date::text`,
        // The change in the order's value: new quantity less the order's, at the line rate.
        amountPaise: sql<number>`(select coalesce(round(sum((l.qty - coalesce(i.qty, 0)) * l.rate_paise)), 0)::bigint from ${workOrderVariationLines} l left join ${workOrderItems} i on i.id = l.wo_item_id where l.variation_id = "work_order_variations"."id")`.mapWith(Number),
        narration: sql<string>`${parties.name} || ' work order ' || coalesce(${workOrders.docNo}, ${workOrders.title}) || ': variation ' || ${workOrderVariations.variationNo}`,
        projectId: workOrders.projectId,
        createdBy: workOrderVariations.createdBy,
        createdAt: workOrderVariations.createdAt,
      })
      .from(workOrderVariations)
      .innerJoin(workOrders, eq(workOrders.id, workOrderVariations.workOrderId))
      .innerJoin(parties, eq(parties.id, workOrders.contractorId))
      .where(inArray(workOrderVariations.status, statuses));
  },
});

/**
 * Work order variations: contracts.manage drafts one on an issued, open order; the office acts
 * through the same workflow as the order (the owner approves). Never supervisors.
 */
export async function variationRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.post('/api/work-orders/:id/variations', { preHandler: [app.authenticate, requirePermission('contracts.manage')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = woVariationCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction(async (tx) => withPeople(tx, await createVariation(tx, id, body, actor, audit)));
    return reply.status(201).send(created);
  });

  app.get('/api/wo-variations/:id', { preHandler: office }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return withPeople(app.db, await getVariation(app.db, id));
  });

  app.post('/api/wo-variations/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      return withPeople(tx, await getVariation(tx, id));
    });
  });
}
