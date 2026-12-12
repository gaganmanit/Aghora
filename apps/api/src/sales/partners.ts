import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { bpsPct, channelPartnerCreateSchema, channelPartnerPatchSchema } from '@aghora/shared';
import { attachmentsOf, hasAttachment, historyOf, registerDocType, transition, type DocSummary, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { Actor } from '../accounting/posting.js';
import type { DbOrTx } from '../db/client.js';
import { approvalActions, auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, channelPartners, commissions, leads, units } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { partnerParty, syncCommissionPayments } from './commissions.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

const DOC_TYPE = 'channel_partner';
const idParams = z.object({ id: z.string().uuid() });

const money = (col: unknown, status: string) =>
  sql<number>`coalesce((select sum(c.${sql.raw(String(col))}) from commissions c where c.channel_partner_id = "channel_partners"."id" and c.status = ${status}), 0)::bigint`.mapWith(Number);

/** Partners with their lead and booking counts and commission by state. */
export async function listPartners(db: DbOrTx) {
  await syncCommissionPayments(db);
  return db
    .select({
      id: channelPartners.id,
      name: channelPartners.name,
      firmName: channelPartners.firmName,
      phone: channelPartners.phone,
      email: channelPartners.email,
      reraNo: channelPartners.reraNo,
      commissionBps: channelPartners.commissionBps,
      active: channelPartners.active,
      status: channelPartners.status,
      kycVerifiedAt: channelPartners.kycVerifiedAt,
      leadCount: sql<number>`(select count(*)::int from leads l where l.channel_partner_id = "channel_partners"."id")`,
      bookingCount: sql<number>`(select count(*)::int from bookings b where b.channel_partner_id = "channel_partners"."id" and b.stage <> 'cancelled')`,
      accruedPaise: money('amount_paise', 'accrued'),
      eligiblePaise: money('amount_paise', 'eligible'),
      payablePaise: money('net_paise', 'approved'),
      paidPaise: money('net_paise', 'paid'),
    })
    .from(channelPartners)
    .where(ne(channelPartners.status, 'cancelled'))
    .orderBy(asc(channelPartners.name));
}

/** A partner with KYC files, history, leads brought, bookings and the commission ledger. */
export async function getPartner(db: DbOrTx, id: string) {
  await syncCommissionPayments(db);
  const [p] = await db.select().from(channelPartners).where(eq(channelPartners.id, id));
  if (!p) throw notFound('Channel partner');
  const [verifier] = p.kycVerifiedBy ? await db.select({ name: users.name }).from(users).where(eq(users.id, p.kycVerifiedBy)) : [];
  const partnerLeads = await db
    .select({ id: leads.id, leadNo: leads.leadNo, name: leads.name, stage: leads.stage, createdAt: leads.createdAt })
    .from(leads)
    .where(eq(leads.channelPartnerId, id))
    .orderBy(desc(leads.createdAt));
  const ledger = await db
    .select({
      id: commissions.id,
      bookingId: commissions.bookingId,
      bookingNo: bookings.bookingNo,
      bookingStage: bookings.stage,
      clientName: parties.name,
      projectCode: projects.code,
      unitNo: units.unitNo,
      basePaise: commissions.basePaise,
      bps: commissions.bps,
      amountPaise: commissions.amountPaise,
      tdsPaise: commissions.tdsPaise,
      netPaise: commissions.netPaise,
      status: commissions.status,
      entryNo: commissions.entryNo,
      approvedAt: commissions.approvedAt,
      voucherId: commissions.voucherId,
      createdAt: commissions.createdAt,
    })
    .from(commissions)
    .innerJoin(bookings, eq(bookings.id, commissions.bookingId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .leftJoin(units, eq(units.id, bookings.unitId))
    .where(eq(commissions.channelPartnerId, id))
    .orderBy(desc(commissions.createdAt));
  return {
    ...p,
    kycVerifiedByName: verifier?.name ?? null,
    defaultCommissionBps: await getSetting<number>(db, 'sales.commission_bps'),
    leads: partnerLeads,
    commissions: ledger,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}

/**
 * Who set up the partner's terms: the creator, and anyone who edited the partner since KYC was
 * last verified. None of them may verify the KYC or approve the partner's commission (maker-checker);
 * the owner may when `approval.owner_self_approve` is on.
 */
export async function partnerMakers(tx: DbOrTx, partnerId: string): Promise<Set<string>> {
  const [p] = await tx.select({ createdBy: channelPartners.createdBy }).from(channelPartners).where(eq(channelPartners.id, partnerId));
  const [lastVerify] = await tx
    .select({ at: sql<Date | null>`max(${approvalActions.at})` })
    .from(approvalActions)
    .where(and(eq(approvalActions.docType, DOC_TYPE), eq(approvalActions.docId, partnerId), eq(approvalActions.action, 'verify_kyc')));
  const editors = await tx
    .selectDistinct({ actorId: auditLog.actorId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entity, 'channel_partners'),
        eq(auditLog.entityId, partnerId),
        inArray(auditLog.action, ['create', 'update']),
        lastVerify?.at ? gt(auditLog.at, new Date(lastVerify.at)) : undefined,
      ),
    );
  const out = new Set<string>(p ? [p.createdBy] : []);
  for (const e of editors) if (e.actorId) out.add(e.actorId);
  return out;
}

/** Throws SELF_APPROVAL unless `actor` is outside `makers` (or is the owner allowed to self-approve). */
export async function assertChecker(tx: DbOrTx, makers: Set<string>, actor: Actor, message: string): Promise<void> {
  if (!makers.has(actor.id)) return;
  if (actor.role === 'owner' && (await getSetting<boolean>(tx, 'approval.owner_self_approve')) === true) return;
  throw new DomainError('SELF_APPROVAL', 403, message);
}

/** A partner's own rate above `sales.max_commission_bps` is for the owner to set. */
async function assertCommissionCap(tx: DbOrTx, bps: number | null | undefined, actor: Actor): Promise<void> {
  if (bps == null || actor.role === 'owner') return;
  const max = await getSetting<number | null>(tx, 'sales.max_commission_bps');
  if (max != null && bps > max) {
    throw new DomainError('COMMISSION_ABOVE_LIMIT', 403, `Commission above ${bpsPct(max)} needs the owner`);
  }
}

type PartnerDoc = WorkflowDoc;
const docColumns = { id: channelPartners.id, status: channelPartners.status, date: sql<string>`${channelPartners.createdAt}::date::text`, createdBy: channelPartners.createdBy };

registerDocType<PartnerDoc>(DOC_TYPE, {
  table: channelPartners as never,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(channelPartners).where(eq(channelPartners.id, id));
    return r ? { ...r, projectId: null, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(channelPartners).where(eq(channelPartners.id, id)).for('update');
    return r ? { ...r, projectId: null, journalEntryId: null } : null;
  },
  async post() {
    throw new DomainError('INVALID_TRANSITION', 409, 'KYC is verified through its own action');
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(): Promise<DocSummary[]> {
    return [];
  },
});

/**
 * Channel partners: partners.manage registers and edits; KYC papers are attached while pending
 * (status draft) and an owner or manager marks KYC verified (needs a file, status posted).
 * An owner or manager can reopen KYC (back to draft) to take new papers.
 */
export async function partnerRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('partners.manage')];
  const approvers = [app.authenticate, requireRole('owner', 'manager')];

  app.get('/api/channel-partners', { preHandler: readers }, async () => listPartners(app.db));
  app.get('/api/channel-partners/:id', { preHandler: readers }, async (req) => getPartner(app.db, idParams.parse(req.params).id));

  app.post('/api/channel-partners', { preHandler: writers }, async (req, reply) => {
    const body = channelPartnerCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction(async (tx) => {
      await assertCommissionCap(tx, body.commissionBps, actor);
      const [row] = await tx
        .insert(channelPartners)
        .values({ ...body, firmName: body.firmName ?? null, email: body.email ?? null, pan: body.pan ?? null, gstin: body.gstin ?? null, reraNo: body.reraNo ?? null, address: body.address ?? null, bank: body.bank ?? null, commissionBps: body.commissionBps ?? null, createdBy: actor.id })
        .returning({ id: channelPartners.id });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'channel_partners', entityId: row!.id, after: body });
      return getPartner(tx, row!.id);
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/channel-partners/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = channelPartnerPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(channelPartners).where(eq(channelPartners.id, id)).for('update');
      if (!before) throw notFound('Channel partner');
      if ('commissionBps' in patch && patch.commissionBps !== before.commissionBps) await assertCommissionCap(tx, patch.commissionBps, actor);
      // Bank, PAN or commission rate changes after KYC need a second person to verify again.
      const kycFields = ['pan', 'bank', 'gstin', 'commissionBps'] as const;
      const touchesKyc = kycFields.some((k) => k in patch && JSON.stringify(patch[k] ?? null) !== JSON.stringify(before[k] ?? null));
      const reopen = before.status === 'posted' && touchesKyc;
      await tx
        .update(channelPartners)
        .set({ ...patch, ...(reopen ? { status: 'draft' as const, kycVerifiedAt: null, kycVerifiedBy: null } : {}), updatedAt: new Date() })
        .where(eq(channelPartners.id, id));
      // Keep the partner's ledger party (deductee and payee) in step with the KYC details.
      if (before.partyId) await partnerParty(tx, id);
      if (reopen) {
        await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'reopen', fromStatus: 'posted', toStatus: 'draft', actorId: actor.id, comment: 'PAN, GSTIN, bank details or commission rate changed' });
      }
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'channel_partners', entityId: id, before, after: patch });
      return getPartner(tx, id);
    });
  });

  app.post('/api/channel-partners/:id/verify-kyc', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [p] = await tx.select().from(channelPartners).where(eq(channelPartners.id, id)).for('update');
      if (!p) throw notFound('Channel partner');
      if (p.status !== 'draft') throw new DomainError('INVALID_TRANSITION', 409, 'KYC is already verified');
      await assertChecker(tx, await partnerMakers(tx, id), actor, 'Someone other than the person who entered or edited this partner verifies the KYC');
      if (!p.pan) throw new DomainError('PAN_REQUIRED', 422, 'Enter the partner’s PAN before verifying KYC');
      if (!(await hasAttachment(tx, DOC_TYPE, id))) throw new DomainError('ATTACHMENT_REQUIRED', 422, 'Attach the PAN card or KYC papers first');
      await tx.update(channelPartners).set({ status: 'posted', kycVerifiedAt: new Date(), kycVerifiedBy: actor.id, updatedAt: new Date() }).where(eq(channelPartners.id, id));
      await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'verify_kyc', fromStatus: 'draft', toStatus: 'posted', actorId: actor.id });
      await writeAudit(tx, { actor, ...audit, action: 'verify_kyc', entity: 'channel_partners', entityId: id, before: { status: 'draft' }, after: { status: 'posted' } });
      return getPartner(tx, id);
    });
  });

  app.post('/api/channel-partners/:id/reopen-kyc', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [p] = await tx.select().from(channelPartners).where(eq(channelPartners.id, id)).for('update');
      if (!p) throw notFound('Channel partner');
      if (p.status !== 'posted') throw new DomainError('INVALID_TRANSITION', 409, 'KYC is not verified yet');
      await tx.update(channelPartners).set({ status: 'draft', kycVerifiedAt: null, kycVerifiedBy: null, updatedAt: new Date() }).where(eq(channelPartners.id, id));
      await tx.insert(approvalActions).values({ docType: DOC_TYPE, docId: id, action: 'reopen', fromStatus: 'posted', toStatus: 'draft', actorId: actor.id });
      await writeAudit(tx, { actor, ...audit, action: 'reopen_kyc', entity: 'channel_partners', entityId: id });
      return getPartner(tx, id);
    });
  });

  // Keeps the shared workflow route shape for discarding an unused draft partner.
  app.post('/api/channel-partners/:id/discard', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    const [used] = await app.db.select({ n: sql<number>`count(*)::int` }).from(leads).where(eq(leads.channelPartnerId, id));
    const [booked] = await app.db.select({ n: sql<number>`count(*)::int` }).from(bookings).where(eq(bookings.channelPartnerId, id));
    if ((used?.n ?? 0) + (booked?.n ?? 0) > 0) throw new DomainError('PARTNER_IN_USE', 409, 'This partner has leads or bookings; mark them inactive instead');
    await app.db.transaction((tx) => transition(tx, DOC_TYPE, id, 'discard', actor, undefined, { audit }));
    return { ok: true };
  });
}
