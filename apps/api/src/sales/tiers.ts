import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { QUOTE_TIERS, tierUpdateSchema, type Role } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { quoteTiers } from '../db/schema/sales.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

const tierParams = z.object({ tier: z.enum(QUOTE_TIERS) });

/** The rate card, cheapest tier first. Our cost per sq ft only for owners and managers (Pass 7, 2.2). */
export async function listTiers(db: DbOrTx, role?: Role) {
  const rows = await db.select().from(quoteTiers).orderBy(asc(quoteTiers.ratePaise));
  const order = new Map(QUOTE_TIERS.map((t, i) => [t, i]));
  const sorted = rows.sort((a, b) => order.get(a.tier)! - order.get(b.tier)!);
  return seesCost(role) ? sorted : sorted.map(({ costRatePaise: _cost, ...t }) => t);
}

/** Owners and managers see our cost and the margin; nobody else, and never on paper. */
export const seesCost = (role: Role | undefined) => role === 'owner' || role === 'manager';

/**
 * Pass 11, 2.2: an owner's edit keeps a checked tier checked (as of the edit); anyone else's edit
 * clears it. Only the owner holds rates.manage today, so the second half bites only if that changes.
 */
export const clearsCheck = (role: Role) => role !== 'owner';

/** Rate card: the office reads it; the owner changes a tier's rate, cost and spec sheet (audited). */
export async function tierRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/quote-tiers', { preHandler: officeOnly(app) }, async (req) => listTiers(app.db, req.user.role));

  app.put('/api/quote-tiers/:tier', { preHandler: [app.authenticate, requirePermission('rates.manage')] }, async (req) => {
    const { tier } = tierParams.parse(req.params);
    const body = tierUpdateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(quoteTiers).where(eq(quoteTiers.tier, tier)).for('update');
      if (!before) throw notFound('Tier');
      const [after] = await tx
        .update(quoteTiers)
        .set({
          ratePaise: body.ratePaise, tagline: body.tagline ?? null, specs: body.specs,
          ...(body.costRatePaise === undefined ? {} : { costRatePaise: body.costRatePaise }),
          updatedBy: actor.id, updatedAt: new Date(),
          ...(!before.checkedAt ? {} : clearsCheck(actor.role) ? { checkedBy: null, checkedAt: null } : { checkedBy: actor.id, checkedAt: new Date() }),
        })
        .where(eq(quoteTiers.tier, tier))
        .returning();
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'quote_tiers', entityId: tier, before, after });
      return after!;
    });
  });

  /** Pass 11, 2.2: the owner has read this tier's rate and wording, and they stand. Audited. */
  app.post('/api/quote-tiers/:tier/checked', { preHandler: [app.authenticate, requirePermission('rates.manage')] }, async (req) => {
    const { tier } = tierParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(quoteTiers).where(eq(quoteTiers.tier, tier)).for('update');
      if (!before) throw notFound('Tier');
      const [after] = await tx.update(quoteTiers).set({ checkedBy: actor.id, checkedAt: new Date() }).where(eq(quoteTiers.tier, tier)).returning();
      await writeAudit(tx, { actor, ...audit, action: 'checked', entity: 'quote_tiers', entityId: tier, before: { checkedBy: before.checkedBy, checkedAt: before.checkedAt }, after: { checkedBy: after!.checkedBy, checkedAt: after!.checkedAt } });
      return seesCost(actor.role) ? after! : (({ costRatePaise: _c, ...t }) => t)(after!);
    });
  });
}
