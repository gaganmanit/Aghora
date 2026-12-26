import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agreementAmounts, agreementSaveSchema, ERROR_MESSAGES, type AgreementDraft, type AgreementState, type QuoteTier } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { bookings, constructionAgreements, quotations, signedAgreementWithdrawals, signedConstructionAgreements as copies } from '../db/schema/sales.js';

/** A signed copy counts only until an owner withdraws it as a wrong upload (code check 14 Dec, M-8). */
const notWithdrawn = sql`not exists (select 1 from ${signedAgreementWithdrawals} where ${signedAgreementWithdrawals.signedAgreementId} = ${copies.id})`;
import { DomainError, conflict } from '../errors.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';
import { getQuotation, type QuotationDetail } from './quotations.js';

const idParams = z.object({ id: z.string().uuid() });
const revisionQuery = z.object({ revision: z.coerce.number().int().positive().optional() }).strict();

/** The commercial document preserved with each saved negotiation, without internal notes. */
export function agreementQuoteSnapshot(q: QuotationDetail) {
  // Issued customer contacts belong to this approved quotation version. CRM stays operational.
  const client = q.documentContacts?.client ?? q.lead;
  return {
    id: q.id, leadId: q.leadId, docNo: q.docNo, version: q.version,
    quoteDate: q.quoteDate, validUntil: q.validUntil,
    plotAreaSqft: q.plotAreaSqft, plotDimensions: q.plotDimensions, facing: q.facing,
    siteLocation: q.siteLocation, builtUpSqft: q.builtUpSqft, gstBps: q.gstBps,
    discountBps: q.discountBps, terms: q.terms,
    lead: { id: q.lead.id, name: client.name, phone: client.phone, email: client.email, location: client.location },
    // Pass 11, 2b.5: an extra's link to the rate list is internal; leaving it out keeps every saved basis the same.
    floors: q.floors, tiers: q.tiers, extras: q.extras.map(({ tradeRateId: _list, ...e }) => e), stages: q.stages,
  };
}

export function agreementBasis(q: QuotationDetail): string {
  // Numbering and approval leave the quoted price and scope unchanged.
  const { docNo: _number, ...commercial } = agreementQuoteSnapshot(q);
  return createHash('sha256').update(JSON.stringify(commercial)).digest('hex');
}

export async function latestAgreement(db: DbOrTx, quotationId: string) {
  const [row] = await db.select().from(constructionAgreements)
    .where(eq(constructionAgreements.quotationId, quotationId))
    .orderBy(desc(constructionAgreements.revision)).limit(1);
  return row;
}

function closed(q: QuotationDetail): boolean {
  return q.status === 'cancelled' || q.outcome === 'declined' || q.superseded || q.lead.stage === 'lost';
}

/** Returned historical revisions always contain the quotation snapshot used when they were saved. */
export async function getAgreement(db: DbOrTx, quotationId: string, revision?: number): Promise<AgreementState & { quoteSnapshot: unknown }> {
  const q = await getQuotation(db, quotationId);
  const basis = agreementBasis(q);
  const rows = await db.select({
    revision: constructionAgreements.revision, savedAt: constructionAgreements.createdAt,
    savedBy: users.name, taxablePaise: constructionAgreements.taxablePaise,
    tier: sql<QuoteTier>`${constructionAgreements.draft}->>'tier'`,
  }).from(constructionAgreements)
    .leftJoin(users, eq(users.id, constructionAgreements.createdBy))
    .where(eq(constructionAgreements.quotationId, quotationId))
    .orderBy(desc(constructionAgreements.revision)).limit(50);
  const [saved] = await db.select({ agreement: constructionAgreements, savedBy: users.name })
    .from(constructionAgreements).leftJoin(users, eq(users.id, constructionAgreements.createdBy))
    .where(and(eq(constructionAgreements.quotationId, quotationId), revision === undefined ? undefined : eq(constructionAgreements.revision, revision)))
    .orderBy(desc(constructionAgreements.revision)).limit(1);
  if (revision !== undefined && !saved) throw notFound('Agreement revision');
  const a = saved?.agreement;
  return {
    basis, editable: revision === undefined && !closed(q) && !q.booking && q.kind !== 'works',
    signedCopyOnFile: !!q.booking && !!(await db.select({id:copies.bookingId}).from(copies).where(and(eq(copies.bookingId,q.booking.id),notWithdrawn)).limit(1))[0],
    stale: !!a && (a.basis !== basis || (!!q.acceptedTier && a.draft.tier !== q.acceptedTier)),
    revision: a?.revision ?? 0, draft: a?.draft ?? null,
    savedAt: a?.createdAt.toISOString() ?? null, savedBy: saved?.savedBy ?? null,
    history: rows.map(r => ({ revision: r.revision, savedAt: r.savedAt.toISOString(), savedBy: r.savedBy, taxablePaise: r.taxablePaise, tier: r.tier })),
    quoteSnapshot: a?.quoteSnapshot ?? agreementQuoteSnapshot(q),
    currentQuote: { ...agreementQuoteSnapshot(q), status: q.status, outcome: q.outcome, acceptedTier: q.acceptedTier, superseded: q.superseded, booking: q.booking },
  };
}

export function negotiatedAmounts(q: QuotationDetail, draft: AgreementDraft) {
  const tier = q.tiers.find(t => t.tier === draft.tier);
  if (!tier) throw new DomainError('AGREEMENT_TIER', 422, 'Choose a quoted package');
  try {
    return agreementAmounts(tier.taxablePaise, q.gstBps, draft.items);
  } catch (error) {
    if (error instanceof RangeError) throw new DomainError('AGREEMENT_VALUE', 422, error.message);
    throw error;
  }
}

/** Called under the quotation lock so a booking cannot bypass the saved negotiation. */
export async function assertNegotiatedBooking(tx: Tx, quotationId: string, input: {
  tier: string; agreementRevision?: number; agreementValuePaise?: number | null;
}): Promise<number | undefined> {
  const saved = await latestAgreement(tx, quotationId);
  if (!saved) {
    if (input.agreementRevision !== undefined) throw new DomainError('AGREEMENT_CONFLICT', 409, 'The saved agreement revision no longer matches. Reload the quotation');
    return undefined;
  }
  if (saved.revision !== input.agreementRevision) throw new DomainError('AGREEMENT_CONFLICT', 409, 'Open the latest saved agreement before converting this quotation');
  const q = await getQuotation(tx, quotationId);
  if (saved.basis !== agreementBasis(q)) throw conflict('AGREEMENT_STALE');
  if (saved.draft.tier !== input.tier) throw new DomainError('AGREEMENT_TIER', 422, 'The agreement must use the accepted package');
  const amounts = negotiatedAmounts(q, saved.draft);
  if (input.agreementValuePaise != null && input.agreementValuePaise !== amounts.taxablePaise) {
    throw new DomainError('AGREEMENT_VALUE', 422, 'The booking value must match the latest saved agreement');
  }
  return amounts.taxablePaise;
}

export async function constructionAgreementRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/agreements', { preHandler: officeOnly(app) }, async () => {
    const rows = await app.db.selectDistinctOn([constructionAgreements.quotationId], {
      quotationId: constructionAgreements.quotationId,
      revision: constructionAgreements.revision,
      savedAt: constructionAgreements.createdAt,
      taxablePaise: constructionAgreements.taxablePaise,
      tier: sql<QuoteTier>`${constructionAgreements.draft}->>'tier'`,
    }).from(constructionAgreements)
      .orderBy(constructionAgreements.quotationId, desc(constructionAgreements.revision));
    // A re-booked quotation must never inherit the cancelled booking's signed status.
    const booked = await app.db.selectDistinctOn([bookings.quotationId], {
      quotationId: bookings.quotationId, revision: copies.agreementRevision, savedAt: copies.recordedAt,
      tier: copies.tier, taxablePaise: copies.taxablePaise, stage: bookings.stage,
    }).from(bookings).leftJoin(copies, and(eq(copies.bookingId,bookings.id),notWithdrawn)).where(eq(bookings.kind,'turnkey'))
      .orderBy(bookings.quotationId,sql`${bookings.stage} = 'cancelled'`,desc(bookings.createdAt),desc(bookings.id));
    const summaries = new Map(rows.map(row => [row.quotationId, {...row, savedAt:row.savedAt.toISOString(),signedCopyOnFile:false,cancelled:false}]));
    for (const row of booked) {
      if (row.quotationId && row.savedAt && row.tier && row.taxablePaise != null && row.revision != null) {
        summaries.set(row.quotationId, {quotationId:row.quotationId,revision:row.revision,savedAt:row.savedAt.toISOString(),
          tier:row.tier,taxablePaise:row.taxablePaise, signedCopyOnFile:true,cancelled:row.stage==='cancelled'});
      }
    }
    return [...summaries.values()];
  });
  app.get('/api/quotations/:id/agreement', { preHandler: officeOnly(app) }, async req => {
    const { id } = idParams.parse(req.params);
    const { revision } = revisionQuery.parse(req.query);
    return app.db.transaction(async tx => {
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('share');
      return getAgreement(tx, id, revision);
    });
  });

  app.put('/api/quotations/:id/agreement', { preHandler: [app.authenticate, requirePermission('quotes.create')] }, async req => {
    const { id } = idParams.parse(req.params);
    const body = agreementSaveSchema.parse(req.body);
    if (body.expectedOperatorId && body.expectedOperatorId.toLowerCase() !== req.user.id) {
      throw conflict('AGREEMENT_OPERATOR_CHANGED');
    }
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async tx => {
      // Serialize negotiation revisions with quotation edits and booking conversion.
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('update');
      const q = await getQuotation(tx, id);
      // Pass 11, 2b.6: a works quotation is signed as quoted; its signed copy goes on the booking.
      if (q.kind === 'works') throw new DomainError('AGREEMENT_TURNKEY_ONLY', 422, ERROR_MESSAGES.AGREEMENT_TURNKEY_ONLY);
      if (closed(q) || q.booking) throw new DomainError('AGREEMENT_CLOSED', 409, 'This quotation is closed for negotiation');
      const previous = await latestAgreement(tx, id);
      if ((previous?.revision ?? 0) !== body.revision) throw new DomainError('AGREEMENT_CONFLICT', 409, 'Another revision was saved. Reload the agreement before saving');
      const basis = agreementBasis(q);
      if (body.basis !== basis) throw conflict('AGREEMENT_STALE');
      if (q.acceptedTier && body.draft.tier !== q.acceptedTier) throw new DomainError('AGREEMENT_TIER', 422, 'Use the package accepted by the client');
      const amounts = negotiatedAmounts(q, body.draft);
      const [saved] = await tx.insert(constructionAgreements).values({
        quotationId: id, revision: body.revision + 1, basis, draft: body.draft,
        quoteSnapshot: agreementQuoteSnapshot(q), taxablePaise: amounts.taxablePaise, createdBy: actor.id,
      }).returning({ id: constructionAgreements.id, revision: constructionAgreements.revision });
      await writeAudit(tx, { actor, ...audit, action: 'revise', entity: 'construction_agreements', entityId: saved!.id,
        after: { quotationId: id, revision: saved!.revision, basis, tier: body.draft.tier, taxablePaise: amounts.taxablePaise } });
      return getAgreement(tx, id);
    });
  });
}
