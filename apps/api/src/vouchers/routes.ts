import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  VOUCHER_TYPES,
  cashLimitReasonSchema,
  dateSchema,
  voucherCreateSchema,
  voucherPatchSchema,
} from '@aghora/shared';
import { auditContext } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { transition, withPeople } from '../approvals/workflow.js';
import { createVoucher, getVoucher, listVouchers, updateVoucher, type VoucherEditExpectation } from './service.js';
import { ifMatchRevision } from '../db/revision.js';
import type { DbOrTx } from '../db/client.js';
import { cashWarningsFor, withCashLimitReason } from './cashLimits.js';
import { paymentAdvice } from './paymentAdvice.js';
import { shareLangQuery } from '../messages/shareTexts.js';

/** A voucher detail with its cash-limit warnings (Pass 9, 1.2). Warnings never refuse a step. */
async function withCashWarnings<T extends { id: string; type: string; date: string; status: string }>(db: DbOrTx, v: T) {
  return { ...v, cashWarnings: await cashWarningsFor(db, v) };
}

function editExpectation(req: FastifyRequest): VoucherEditExpectation {
  const revision = req.headers['if-match'], operator = req.headers['x-expected-operator-id'];
  if (revision === undefined && operator === undefined) return {};
  return { revision: ifMatchRevision.parse(revision), operatorId: z.string().uuid().parse(operator).toLowerCase() };
}

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z
  .object({
    comment: z.string().max(500).optional(),
    /** cancel only: date of the reversal (default today, IST). */
    date: dateSchema.optional(),
    /** approve only (Pass 9, 1.2): the owner's reason for cash of ₹2 lakh or more from one person in a day. */
    cashLimitReason: cashLimitReasonSchema.optional(),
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
    return withCashWarnings(app.db, await withPeople(app.db, await getVoucher(app.db, id)));
  });

  // Pass 9, 1.9: which bills a posted payment settled, as WhatsApp text for the supplier or contractor.
  app.get('/api/vouchers/:id/payment-advice', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { lang } = shareLangQuery.parse(req.query ?? {});
    return paymentAdvice(app.db, id, lang);
  });

  app.post('/api/vouchers', { preHandler: writers }, async (req, reply) => {
    const body = voucherCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createVoucher(tx, body, actor, audit));
    return reply.status(201).send(await withCashWarnings(app.db, await withPeople(app.db, created)));
  });

  app.patch('/api/vouchers/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = voucherPatchSchema.parse(req.body);
    const expected = editExpectation(req);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => withCashWarnings(tx, await withPeople(tx, await updateVoucher(tx, id, patch, actor, audit, expected))));
  });

  app.post('/api/vouchers/:id/:action', { preHandler: readers }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      if (action === 'approve') withCashLimitReason(tx, actor, body.cashLimitReason);
      await transition(tx, 'voucher', id, action, actor, body.comment, { date: body.date, audit });
      return withCashWarnings(tx, await withPeople(tx, await getVoucher(tx, id)));
    });
  });
}
