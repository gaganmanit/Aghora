import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { clientMaterialMoveSchema, materialListIndentSchema, tradeRateNormsSchema } from '@aghora/shared';
import { requirePermission, requireRole } from '../auth/guard.js';
import { actorAndAudit, officeOnly } from '../sales/common.js';
import { clientMaterialOf, recordClientMaterial } from './clientMaterial.js';
import { draftIndentFromList, materialList, setTradeRateNorms, tradeRateNormsOf } from './materialList.js';

const idParams = z.object({ id: z.string().uuid() });

/**
 * Pass 12, Group 3: the job's material list (3.6) and the material the client supplies (3.9).
 * The office reads the material list; a supervisor never sees it.
 */
export async function worksGroup3Routes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);

  // --- 3.6: a material list from the job --------------------------------------------------------

  app.get('/api/trade-rates/:id/norms', { preHandler: readers }, async (req) => tradeRateNormsOf(app.db, idParams.parse(req.params).id));

  /** Sets the norms of a list line (norms.manage: owner and manager). Audited; trade_rates is not written. */
  app.put('/api/trade-rates/:id/norms', { preHandler: [app.authenticate, requirePermission('norms.manage')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = tradeRateNormsSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction((tx) => setTradeRateNorms(tx, id, body, actor, audit));
  });

  app.get('/api/bookings/:id/material-list', { preHandler: readers }, async (req) => materialList(app.db, idParams.parse(req.params).id));

  /** Draft indent from the list (owner and manager raise indents in the office). The same request id again returns the first (200). */
  app.post('/api/bookings/:id/material-list/indent', { preHandler: [app.authenticate, requireRole('owner', 'manager'), requirePermission('indents.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = materialListIndentSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const { indent, replayed } = await app.db.transaction((tx) => draftIndentFromList(tx, id, body, req.user, audit));
    return reply.status(replayed ? 200 : 201).send(indent);
  });

  // --- 3.9: material the client supplies ---------------------------------------------------------

  /** The job's client material (anyone with access to the site). No value, for anyone. */
  app.get('/api/bookings/:id/client-material', { preHandler: app.authenticate }, async (req) => clientMaterialOf(app.db, idParams.parse(req.params).id, req.user));

  /** A move (grn.create, with access to the site). The same request id again returns the first (200). */
  app.post('/api/bookings/:id/client-material', { preHandler: [app.authenticate, requirePermission('grn.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = clientMaterialMoveSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const { move, replayed } = await app.db.transaction((tx) => recordClientMaterial(tx, id, body, req.user, audit));
    return reply.status(replayed ? 200 : 201).send(move);
  });
}
