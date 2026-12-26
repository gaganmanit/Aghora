import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { costMayBeOld, ERROR_MESSAGES, milliToQty, qtyToMilli, rateAnalysisInputSchema, workedCost, type TradeUnit } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { nextRevision } from '../db/revision.js';
import { materialNorms } from '../db/schema/contracts.js';
import { items, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { tradeRateNorms, tradeRates } from '../db/schema/sales.js';
import { conflict, DomainError } from '../errors.js';
import { actorAndAudit, notFound } from './common.js';
import { tradeRateOut } from './tradeRates.js';

/**
 * Pass 13, 2.2 (research Q2): a line of the trade rate list worked out from its material norms at
 * the last price paid, the owner's labour per unit and sundries. The last posted purchase rate is
 * taken, not an average (Claude's call: it moves with the market, which is the point). A norm whose
 * item was never bought reads "No price yet" and the worked cost is Incomplete, never a lower figure.
 * Display only: the list's cost changes only when the owner presses Use as cost rate (ruling 13).
 */

export interface LastPrice {
  ratePaise: number;
  date: string;
  poNo: string | null;
}

/** The last posted order rate of each item (by order date, then issue time): the purchase history's first row. */
export async function lastPrices(db: DbOrTx, itemIds: readonly string[]): Promise<Map<string, LastPrice>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([purchaseOrderLines.itemId], { itemId: purchaseOrderLines.itemId, ratePaise: purchaseOrderLines.ratePaise, date: purchaseOrders.poDate, poNo: purchaseOrders.docNo })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(inArray(purchaseOrderLines.itemId, [...new Set(itemIds)]), eq(purchaseOrders.status, 'posted')))
    .orderBy(purchaseOrderLines.itemId, desc(purchaseOrders.poDate), sql`${purchaseOrders.issuedAt} desc nulls last`, desc(purchaseOrderLines.lineNo));
  return new Map(rows.map((r) => [r.itemId, { ratePaise: r.ratePaise, date: r.date, poNo: r.poNo }]));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateText = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** The analysis of one line of the list. Our cost: for the owner and the manager only (the route checks). */
export async function rateAnalysis(db: DbOrTx, tradeRateId: string) {
  const [rate] = await db.select().from(tradeRates).where(eq(tradeRates.id, tradeRateId));
  if (!rate) throw notFound('Rate list line');
  const norms = await db
    .select({ normId: materialNorms.id, name: materialNorms.name, activityUom: materialNorms.activityUom, qtyPerUnit: materialNorms.qtyPerUnit, itemId: items.id, itemName: items.name, uom: items.uom })
    .from(tradeRateNorms)
    .innerJoin(materialNorms, eq(materialNorms.id, tradeRateNorms.normId))
    .innerJoin(items, eq(items.id, materialNorms.itemId))
    .where(eq(tradeRateNorms.tradeRateId, tradeRateId))
    .orderBy(asc(materialNorms.name));
  const prices = await lastPrices(db, norms.map((n) => n.itemId));
  const rows = norms.map((n) => ({ ...n, qtyPerUnit: milliToQty(qtyToMilli(n.qtyPerUnit)), price: prices.get(n.itemId) ?? null }));
  const worked = workedCost(rows.map((r) => ({ qtyPerUnit: r.qtyPerUnit, ratePaise: r.price?.ratePaise ?? null })), rate.labourPerUnitPaise, rate.sundriesBps);
  return {
    tradeRateId: rate.id,
    description: rate.description,
    unit: rate.unit as TradeUnit,
    costRatePaise: rate.costRatePaise,
    costWorkedAt: rate.costWorkedAt?.toISOString() ?? null,
    labourPerUnitPaise: rate.labourPerUnitPaise,
    sundriesBps: rate.sundriesBps,
    updatedAt: rate.updatedAt.toISOString(),
    rows: rows.map((r, i) => ({
      normId: r.normId,
      name: r.name,
      itemId: r.itemId,
      itemName: r.itemName,
      uom: r.uom,
      activityUom: r.activityUom,
      qtyPerUnit: r.qtyPerUnit,
      ratePaise: r.price?.ratePaise ?? null,
      priceDate: r.price?.date ?? null,
      poNo: r.price?.poNo ?? null,
      priceText: r.price ? `Last paid ${dateText(r.price.date)}` : 'No price yet',
      amountPaise: worked.rowPaise[i] ?? null,
    })),
    materialPaise: worked.materialPaise,
    labourPaise: worked.labourPaise,
    sundriesPaise: worked.sundriesPaise,
    workedPaise: worked.workedPaise,
    status: worked.workedPaise == null ? ('incomplete' as const) : ('complete' as const),
    noNorms: rows.length === 0,
    costMayBeOld: costMayBeOld(rate.costRatePaise, worked.workedPaise),
  };
}
export type RateAnalysis = Awaited<ReturnType<typeof rateAnalysis>>;

/** The worked cost of every line of the list that has norms (complete or not), by line. For the "Cost may be out of date" mark. */
export async function workedCosts(db: DbOrTx): Promise<Map<string, number | null>> {
  const rows = await db
    .select({ tradeRateId: tradeRateNorms.tradeRateId, qtyPerUnit: materialNorms.qtyPerUnit, itemId: materialNorms.itemId, labour: tradeRates.labourPerUnitPaise, sundries: tradeRates.sundriesBps })
    .from(tradeRateNorms)
    .innerJoin(materialNorms, eq(materialNorms.id, tradeRateNorms.normId))
    .innerJoin(tradeRates, eq(tradeRates.id, tradeRateNorms.tradeRateId));
  const prices = await lastPrices(db, rows.map((r) => r.itemId));
  const byLine = new Map<string, typeof rows>();
  for (const r of rows) byLine.set(r.tradeRateId, [...(byLine.get(r.tradeRateId) ?? []), r]);
  return new Map(
    [...byLine.entries()].map(([id, of]) => [
      id,
      workedCost(of.map((r) => ({ qtyPerUnit: milliToQty(qtyToMilli(r.qtyPerUnit)), ratePaise: prices.get(r.itemId)?.ratePaise ?? null })), of[0]!.labour, of[0]!.sundries).workedPaise,
    ]),
  );
}

const idParams = z.object({ id: z.string().uuid() });
const useBody = z.object({ workedPaise: z.number().int().min(0) }).strict();

export async function rateAnalysisRoutes(app: FastifyInstance): Promise<void> {
  // seesCost: the owner and the manager read it; the accountant and the supervisor get 403.
  const readers = [app.authenticate, requireRole('owner', 'manager')];
  const owner = [app.authenticate, requireRole('owner')];

  app.get('/api/trade-rates/:id/analysis', { preHandler: readers }, async (req) => rateAnalysis(app.db, idParams.parse(req.params).id));

  /** The owner's labour per unit and sundries, audited. */
  app.put('/api/trade-rates/:id/analysis', { preHandler: owner }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = rateAnalysisInputSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(tradeRates).where(eq(tradeRates.id, id)).for('update');
      if (!before) throw notFound('Rate list line');
      await tx.update(tradeRates).set({ labourPerUnitPaise: body.labourPerUnitPaise, sundriesBps: body.sundriesBps, updatedBy: actor.id, updatedAt: nextRevision(tradeRates.updatedAt) }).where(eq(tradeRates.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'rate_analysis', entity: 'trade_rates', entityId: id, before: { labourPerUnitPaise: before.labourPerUnitPaise, sundriesBps: before.sundriesBps }, after: body });
    });
    return rateAnalysis(app.db, id);
  });

  /**
   * Use as cost rate (the owner): the worked cost becomes the list's cost, with the time it was
   * worked out, audited. `workedPaise` is what the owner saw; a different figure now is 409
   * RATE_ANALYSIS_CHANGED, and an incomplete analysis 422 RATE_ANALYSIS_INCOMPLETE.
   */
  app.post('/api/trade-rates/:id/use-worked-cost', { preHandler: owner }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { workedPaise } = useBody.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const row = await app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(tradeRates).where(eq(tradeRates.id, id)).for('update');
      if (!before) throw notFound('Rate list line');
      const a = await rateAnalysis(tx, id);
      if (a.workedPaise == null) throw new DomainError('RATE_ANALYSIS_INCOMPLETE', 422, ERROR_MESSAGES.RATE_ANALYSIS_INCOMPLETE);
      if (a.workedPaise !== workedPaise) throw conflict('RATE_ANALYSIS_CHANGED');
      const [after] = await tx
        .update(tradeRates)
        .set({ costRatePaise: a.workedPaise, costWorkedAt: new Date(), updatedBy: actor.id, updatedAt: nextRevision(tradeRates.updatedAt) })
        .where(eq(tradeRates.id, id))
        .returning();
      await writeAudit(tx, { actor, ...audit, action: 'use_worked_cost', entity: 'trade_rates', entityId: id, before: { costRatePaise: before.costRatePaise }, after: { costRatePaise: a.workedPaise, materialPaise: a.materialPaise, labourPaise: a.labourPaise, sundriesPaise: a.sundriesPaise } });
      return after!;
    });
    return tradeRateOut(row);
  });
}
