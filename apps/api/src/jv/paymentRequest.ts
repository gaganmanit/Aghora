import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { jvTranchePayments, jvTranches } from '../db/schema/jv.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, notFound } from '../sales/common.js';

export type TranchePaymentIntent = {
  requestId?: string;
  date: string;
  cashBankAccountId: string;
  amountPaise: number;
  narration?: string | null;
};

/** Hash validated original intent. Keep generated voucher narration out of the retry identity. */
export function paymentRequestFields(trancheId: string, actorId: string, body: TranchePaymentIntent) {
  return body.requestId ? {
    requestId: body.requestId,
    requestFingerprint: createHash('sha256').update(JSON.stringify({
      trancheId: trancheId.toLowerCase(), actorId: actorId.toLowerCase(), date: body.date,
      cashBankAccountId: body.cashBankAccountId.toLowerCase(), amountPaise: body.amountPaise, narration: body.narration ?? null,
    })).digest('hex'),
  } : { requestId: null, requestFingerprint: null };
}

/** Caller holds the tranche lock. A cancelled voucher still consumes its request key. */
export async function findPaymentRequest(db: DbOrTx, trancheId: string, actorId: string, body: TranchePaymentIntent): Promise<{ voucherId: string; replayed: true } | null> {
  if (!body.requestId) return null;
  const [existing] = await db.select({ voucherId: jvTranchePayments.voucherId, fingerprint: jvTranchePayments.requestFingerprint })
    .from(jvTranchePayments).where(and(
      eq(jvTranchePayments.trancheId, trancheId), eq(jvTranchePayments.createdBy, actorId), eq(jvTranchePayments.requestId, body.requestId),
    ));
  if (!existing) return null;
  if (existing.fingerprint !== paymentRequestFields(trancheId, actorId, body).requestFingerprint)
    throw new DomainError('JV_PAYMENT_REQUEST_CHANGED', 409, 'This payment request was already saved with different details. Review the saved voucher before starting another payment.');
  return { voucherId: existing.voucherId, replayed: true };
}

/** An account switch must never turn an uncertain payment into a new creator's request. */
export function assertPaymentOperator(expected: string | undefined, actorId: string): void {
  if (expected && expected.toLowerCase() !== actorId.toLowerCase()) {
    throw new DomainError('JV_PAYMENT_OPERATOR_CHANGED', 409, 'The signed-in account changed. Return to the original account to check this payment.');
  }
}

/** The caller can discover only their own request for this exact tranche. */
export function registerPaymentRequestLookup(app: FastifyInstance) {
  const params = z.object({ id: z.string().uuid(), requestId: z.string().uuid() });
  app.get('/api/jv/tranches/:id/payment-requests/:requestId', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async req => {
    const { id, requestId } = params.parse(req.params);
    const { actor } = actorAndAudit(req);
    const { expectedOperatorId } = z.object({ expectedOperatorId: z.string().uuid().optional() }).parse(req.query);
    assertPaymentOperator(expectedOperatorId, actor.id);
    return app.db.transaction(async tx => {
      // Wait for a request that has already locked this tranche to finish committing.
      const [tranche] = await tx.select({ id: jvTranches.id }).from(jvTranches).where(eq(jvTranches.id, id)).for('share');
      if (!tranche) throw notFound('Tranche');
      const [existing] = await tx.select({ voucherId: jvTranchePayments.voucherId }).from(jvTranchePayments).where(and(
        eq(jvTranchePayments.trancheId, id), eq(jvTranchePayments.createdBy, actor.id), eq(jvTranchePayments.requestId, requestId),
      ));
      return { voucherId: existing?.voucherId ?? null };
    });
  });
}
