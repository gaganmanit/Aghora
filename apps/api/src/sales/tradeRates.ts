import type { FastifyInstance } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, tradeMarginBps, tradeOrder, tradeRateCreateSchema, tradeRatePatchSchema, type TradeRate } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { revisionChanged } from '../db/revision.js';
import { tradeRates } from '../db/schema/sales.js';
import { conflict, DomainError, isUniqueViolation } from '../errors.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

/**
 * Pass 11, 2b.1: the trade rate list. The office reads it with our cost (the accountant enters
 * it); the owner and the accountant add and edit lines, audited. A line is never deleted: made
 * inactive, it leaves new quotations, and every quotation keeps its own copy of what it used.
 */

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ active: z.enum(['true', 'false']).optional() });

export type TradeRateRow = typeof tradeRates.$inferSelect;

export function tradeRateOut(r: TradeRateRow): TradeRate {
  return {
    id: r.id,
    trade: r.trade,
    description: r.description,
    unit: r.unit,
    costRatePaise: r.costRatePaise,
    sellRatePaise: r.sellRatePaise,
    marginBps: tradeMarginBps(r.sellRatePaise, r.costRatePaise),
    sac: r.sac,
    gstBps: r.gstBps,
    active: r.active,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** The list in trade order, then by description. */
export async function listTradeRates(db: DbOrTx, f: { active?: boolean } = {}): Promise<TradeRate[]> {
  const rows = await db.select().from(tradeRates).where(f.active === undefined ? undefined : eq(tradeRates.active, f.active)).orderBy(asc(tradeRates.description));
  return rows.sort((a, b) => tradeOrder(a.trade) - tradeOrder(b.trade) || a.description.localeCompare(b.description)).map(tradeRateOut);
}

const exists = (err: unknown) =>
  isUniqueViolation(err, 'trade_rates_line_unique') ? new DomainError('TRADE_RATE_EXISTS', 409, ERROR_MESSAGES.TRADE_RATE_EXISTS) : err;

export async function tradeRateRoutes(app: FastifyInstance): Promise<void> {
  const editors = [app.authenticate, requireRole('owner', 'accountant')];

  app.get('/api/trade-rates', { preHandler: officeOnly(app) }, async (req) => {
    const { active } = listQuery.parse(req.query);
    return listTradeRates(app.db, { active: active === undefined ? undefined : active === 'true' });
  });

  app.post('/api/trade-rates', { preHandler: editors }, async (req, reply) => {
    const body = tradeRateCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [made] = await tx
          .insert(tradeRates)
          .values({
            trade: body.trade, description: body.description, unit: body.unit,
            costRatePaise: body.costRatePaise ?? null, sellRatePaise: body.sellRatePaise ?? null,
            sac: body.sac ?? null, gstBps: body.gstBps ?? null, active: body.active ?? true,
            createdBy: actor.id, updatedBy: actor.id,
          })
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'trade_rates', entityId: made!.id, after: tradeRateOut(made!) });
        return made!;
      });
      return reply.status(201).send(tradeRateOut(row));
    } catch (err) {
      throw exists(err);
    }
  });

  app.patch('/api/trade-rates/:id', { preHandler: editors }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { expectedUpdatedAt, ...patch } = tradeRatePatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(tradeRates).where(eq(tradeRates.id, id)).for('update');
        if (!before) throw notFound('Trade rate');
        if (revisionChanged(expectedUpdatedAt, before.updatedAt)) throw conflict('TRADE_RATE_CHANGED');
        const [after] = await tx
          .update(tradeRates)
          .set({ ...patch, updatedBy: actor.id, updatedAt: sql`greatest(clock_timestamp(), ${tradeRates.updatedAt} + interval '1 millisecond')` })
          .where(eq(tradeRates.id, id))
          .returning();
        await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'trade_rates', entityId: id, before: tradeRateOut(before), after: tradeRateOut(after!) });
        return after!;
      });
      return tradeRateOut(row);
    } catch (err) {
      throw exists(err);
    }
  });
}
