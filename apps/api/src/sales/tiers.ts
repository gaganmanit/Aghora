import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { QUOTE_TIERS, tierUpdateSchema } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { quoteTiers } from '../db/schema/sales.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

const tierParams = z.object({ tier: z.enum(QUOTE_TIERS) });

/** The rate card, cheapest tier first. */
export async function listTiers(db: DbOrTx) {
  const rows = await db.select().from(quoteTiers).orderBy(asc(quoteTiers.ratePaise));
  const order = new Map(QUOTE_TIERS.map((t, i) => [t, i]));
  return rows.sort((a, b) => order.get(a.tier)! - order.get(b.tier)!);
}

/** Rate card: the office reads it; the owner changes a tier's rate and spec sheet (audited). */
export async function tierRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/quote-tiers', { preHandler: officeOnly(app) }, async () => listTiers(app.db));

  app.put('/api/quote-tiers/:tier', { preHandler: [app.authenticate, requirePermission('rates.manage')] }, async (req) => {
    const { tier } = tierParams.parse(req.params);
    const body = tierUpdateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(quoteTiers).where(eq(quoteTiers.tier, tier)).for('update');
      if (!before) throw notFound('Tier');
      const [after] = await tx
        .update(quoteTiers)
        .set({ ratePaise: body.ratePaise, tagline: body.tagline ?? null, specs: body.specs, updatedBy: actor.id, updatedAt: new Date() })
        .where(eq(quoteTiers.tier, tier))
        .returning();
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'quote_tiers', entityId: tier, before, after });
      return after!;
    });
  });
}
