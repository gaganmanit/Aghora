import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  VOUCHER_TYPES,
  dateSchema,
  voucherCreateSchema,
  voucherPatchSchema,
} from '@aghora/shared';
import { auditContext } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { transition, withPeople } from '../approvals/workflow.js';
import { createVoucher, getVoucher, listVouchers, updateVoucher, type VoucherEditExpectation } from './service.js';

const revisionHeader = z.string().max(128).regex(/^"[^"]+"$/).transform(value => value.slice(1, -1)).pipe(z.string().datetime({ offset: true }));
function editExpectation(req: FastifyRequest): VoucherEditExpectation {
  const revision = req.headers['if-match'], operator = req.headers['x-expected-operator-id'];
  if (revision === undefined && operator === undefined) return {};
  return { revision: revisionHeader.parse(revision), operatorId: z.string().uuid().parse(operator).toLowerCase() };
}

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z
  .object({
    comment: z.string().max(500).optional(),
    /** cancel only: date of the reversal (default today, IST). */
    date: dateSchema.optional(),
  })
  .strict();
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  type: z.enum(VOUCHER_TYPES).optional(),
});

function actorAndAudit(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/**
 * Vouchers: owner and accountant create; manager and owner check (workflow); supervisors have no access.
 * Detail responses name the creator and the history's actors (`withPeople`).
 */
export async function voucherRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const writers = [app.authenticate, requirePermission('vouchers.create')];

  app.get('/api/vouchers', { preHandler: readers }, async (req) => {
    return listVouchers(app.db, listQuery.parse(req.query));
  });

  app.get('/api/vouchers/:id', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    return withPeople(app.db, await getVoucher(app.db, id));
  });

  app.post('/api/vouchers', { preHandler: writers }, async (req, reply) => {
    const body = voucherCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createVoucher(tx, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, created));
  });

  app.patch('/api/vouchers/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = voucherPatchSchema.parse(req.body);
    const expected = editExpectation(req);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => withPeople(tx, await updateVoucher(tx, id, patch, actor, audit, expected)));
  });

  app.post('/api/vouchers/:id/:action', { preHandler: readers }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await transition(tx, 'voucher', id, action, actor, body.comment, { date: body.date, audit });
      return withPeople(tx, await getVoucher(tx, id));
    });
  });
}
