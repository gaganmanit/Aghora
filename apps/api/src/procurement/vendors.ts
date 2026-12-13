import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { can, vendorItemCreateSchema, vendorItemPatchSchema, vendorVerificationCreateSchema } from '@aghora/shared';
import { attachmentsOf, docNotFound, hasAttachment, registerDocType, transition, type WorkflowDoc } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { assertGstRates } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties } from '../db/schema/masters.js';
import { items, purchaseOrders, vendorItems, vendorVerifications } from '../db/schema/procurement.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import type { Actor } from '../accounting/posting.js';
import { actorAndAudit, type AuditInfo } from './common.js';

const DOC_TYPE = 'vendor_verification';
const idParams = z.object({ id: z.string().uuid() });
const vendorItemQuery = z.object({ vendorId: z.string().uuid().optional(), itemId: z.string().uuid().optional() });
const rateRevision = z.string().regex(/^"[^"]+"$/, 'Use a double-quoted rate revision.')
  .transform(value => value.slice(1, -1)).pipe(z.string().datetime());
const rateOperator = z.object({ expectedOperatorId: z.string().uuid().optional() }).passthrough();
async function assertRateEditor(tx: Tx, actorId: string, expected?: string) {
  if (expected && expected.toLowerCase() !== actorId) throw new DomainError('VENDOR_RATE_OPERATOR_CHANGED', 409, 'The signed-in account changed. Return to the account that opened this rate.');
  const [actor] = await tx.select({ active: users.active, role: users.role }).from(users).where(eq(users.id, actorId)).for('share');
  if (!actor?.active || !can(actor.role, 'purchase.manage')) throw new DomainError('FORBIDDEN', 403, 'You cannot change supplier rates.');
}

const vendorNotFound = () => new DomainError('VENDOR_NOT_FOUND', 404, 'Vendor not found');
const staleVerification = () => new DomainError('VENDOR_VERIFICATION_STALE', 409, 'The vendor details or verification decision have changed. Refresh the vendor, review the current details and start a new visit.');
const verificationRevision = (vendor: typeof parties.$inferSelect) => vendor.verificationRevision ?? vendor.id;

/** The vendor party (type vendor); 404 VENDOR_NOT_FOUND otherwise. */
async function loadVendor(db: DbOrTx, id: string, lock = false) {
  const q = db.select().from(parties).where(and(eq(parties.id, id), eq(parties.type, 'vendor')));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw vendorNotFound();
  return row;
}

const verificationColumns = {
  id: vendorVerifications.id,
  vendorId: vendorVerifications.vendorId,
  outcome: vendorVerifications.outcome,
  verificationRevision: vendorVerifications.verificationRevision,
  note: vendorVerifications.note,
  lat: vendorVerifications.lat,
  lng: vendorVerifications.lng,
  accuracyM: vendorVerifications.accuracyM,
  status: vendorVerifications.status,
  createdBy: vendorVerifications.createdBy,
  createdByName: users.name,
  createdByRole: users.role,
  createdAt: vendorVerifications.createdAt,
  recordedAt: vendorVerifications.recordedAt,
};

async function verificationsOf(db: DbOrTx, vendorId: string) {
  const rows = await db
    .select(verificationColumns)
    .from(vendorVerifications)
    .innerJoin(users, eq(users.id, vendorVerifications.createdBy))
    .where(and(eq(vendorVerifications.vendorId, vendorId), inArray(vendorVerifications.status, ['draft', 'posted'])))
    .orderBy(desc(vendorVerifications.createdAt));
  return Promise.all(rows.map(async (r) => ({ ...r, attachments: await attachmentsOf(db, DOC_TYPE, r.id) })));
}

/** A vendor's rates per item, preferred first. */
export async function vendorItemRows(db: DbOrTx, where: { vendorId?: string; itemId?: string }) {
  return db
    .select({
      id: vendorItems.id,
      vendorId: vendorItems.vendorId,
      vendorName: parties.name,
      verificationStatus: parties.verificationStatus,
      itemId: vendorItems.itemId,
      itemCode: items.code,
      itemName: items.name,
      uom: items.uom,
      category: items.category,
      ratePaise: vendorItems.ratePaise,
      gstBps: vendorItems.gstBps,
      preferredRank: vendorItems.preferredRank,
      validFrom: vendorItems.validFrom,
      active: vendorItems.active,
      updatedAt: vendorItems.updatedAt,
    })
    .from(vendorItems)
    .innerJoin(parties, eq(parties.id, vendorItems.vendorId))
    .innerJoin(items, eq(items.id, vendorItems.itemId))
    .where(
      and(where.vendorId ? eq(vendorItems.vendorId, where.vendorId) : undefined, where.itemId ? eq(vendorItems.itemId, where.itemId) : undefined),
    )
    .orderBy(asc(items.name), asc(vendorItems.preferredRank));
}

/**
 * Records a verification visit: sets the vendor's status (verified or rejected), with the
 * visit as its evidence. A "verified" visit needs at least one photo and the phone's
 * location (PHOTO_REQUIRED, LOCATION_REQUIRED). Owner or manager only.
 */
export async function recordVerification(tx: Tx, id: string, actor: Actor, audit: AuditInfo = {}) {
  const [reference] = await tx.select({ vendorId: vendorVerifications.vendorId }).from(vendorVerifications).where(eq(vendorVerifications.id, id));
  if (!reference) throw docNotFound();
  // Identity edits and other recorded visits take this same vendor lock first.
  const before = await loadVendor(tx, reference.vendorId, true);
  const [v] = await tx.select().from(vendorVerifications).where(eq(vendorVerifications.id, id)).for('update');
  if (!v) throw docNotFound();
  if (v.status !== 'draft') throw new DomainError('INVALID_TRANSITION', 409, `This visit is already ${v.status === 'posted' ? 'recorded' : 'discarded'}`);
  if (v.verificationRevision === null || v.verificationRevision !== verificationRevision(before)) throw staleVerification();
  if (v.outcome === 'verified') {
    if (!(await hasAttachment(tx, DOC_TYPE, id))) {
      throw new DomainError('PHOTO_REQUIRED', 422, 'Add a photo of the shop or yard before marking the vendor verified');
    }
    if (v.lat === null || v.lng === null) {
      throw new DomainError('LOCATION_REQUIRED', 422, "The phone's location is needed to mark the vendor verified");
    }
  }
  const now = new Date();
  await tx.update(vendorVerifications).set({ status: 'posted', recordedAt: now, updatedAt: now }).where(eq(vendorVerifications.id, id));
  const [after] = await tx
    .update(parties)
    .set({ verificationStatus: v.outcome, verificationId: id, verificationRevision: randomUUID() })
    .where(eq(parties.id, v.vendorId))
    .returning();
  await writeAudit(tx, {
    actor,
    ...audit,
    action: v.outcome === 'verified' ? 'verify' : 'reject',
    entity: 'parties',
    entityId: v.vendorId,
    before: { verificationStatus: before.verificationStatus, verificationId: before.verificationId },
    after: { verificationStatus: after!.verificationStatus, verificationId: id, note: v.note, lat: v.lat, lng: v.lng },
  });
  return after!;
}

/** The vendor's profile as the purchase screens show it. */
export async function vendorProfile(db: DbOrTx, id: string) {
  const vendor = await loadVendor(db, id);
  const verifications = await verificationsOf(db, id);
  const current = verifications.find((v) => v.id === vendor.verificationId) ?? null;
  const [orders] = await db
    .select({
      count: sql<number>`count(*)::int`,
      openValuePaise: sql<number>`coalesce(sum(${purchaseOrders.totalPaise}) filter (where ${purchaseOrders.receiptStatus} in ('open', 'partial')), 0)::bigint`.mapWith(Number),
    })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.vendorId, id), eq(purchaseOrders.status, 'posted')));
  return {
    ...vendor,
    verificationRevision: verificationRevision(vendor),
    verification: current,
    verifications,
    items: await vendorItemRows(db, { vendorId: id }),
    orders: { issued: orders?.count ?? 0, openValuePaise: orders?.openValuePaise ?? 0 },
  };
}

type VerificationDoc = WorkflowDoc;

registerDocType<VerificationDoc>(DOC_TYPE, {
  table: vendorVerifications as never,
  async load(db, id) {
    const [r] = await db.select().from(vendorVerifications).where(eq(vendorVerifications.id, id));
    return r ? { id: r.id, status: r.status, date: r.createdAt.toISOString().slice(0, 10), projectId: null, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(vendorVerifications).where(eq(vendorVerifications.id, id)).for('update');
    return r ? { id: r.id, status: r.status, date: r.createdAt.toISOString().slice(0, 10), projectId: null, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new Error('Vendor verifications are recorded, not approved');
  },
  // Office roles; supervisors never see vendors.
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus() {
    return [];
  },
});

/**
 * Vendor purchase profiles (GET /api/vendors, /api/vendors/:id), physical verification visits
 * (owner or manager), and vendor-item rates (purchase.manage writes, office reads).
 */
export async function vendorRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const write = [app.authenticate, requirePermission('purchase.manage')];
  const verifiers = [app.authenticate, requirePermission('vendors.verify')];

  /** Vendors with their verification status, how many items they are mapped to and open orders. */
  app.get('/api/vendors', { preHandler: office }, async () => {
    const mapped = app.db
      .select({ vendorId: vendorItems.vendorId, n: sql<number>`count(*)::int`.as('n') })
      .from(vendorItems)
      .where(eq(vendorItems.active, true))
      .groupBy(vendorItems.vendorId)
      .as('mapped');
    const open = app.db
      .select({
        vendorId: purchaseOrders.vendorId,
        n: sql<number>`count(*)::int`.as('open_n'),
        value: sql<string>`sum(${purchaseOrders.totalPaise})`.as('open_value'),
      })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.status, 'posted'), inArray(purchaseOrders.receiptStatus, ['open', 'partial'])))
      .groupBy(purchaseOrders.vendorId)
      .as('open');
    const rows = await app.db
      .select({
        id: parties.id,
        name: parties.name,
        tradeName: parties.tradeName,
        gstin: parties.gstin,
        pan: parties.pan,
        stateCode: parties.stateCode,
        phone: parties.phone,
        address: parties.address,
        creditDays: parties.creditDays,
        verificationStatus: parties.verificationStatus,
        verifiedAt: vendorVerifications.recordedAt,
        active: parties.active,
        itemCount: sql<number>`coalesce(${mapped.n}, 0)`.mapWith(Number),
        openOrders: sql<number>`coalesce(${open.n}, 0)`.mapWith(Number),
        openValuePaise: sql<number>`coalesce(${open.value}, 0)::bigint`.mapWith(Number),
      })
      .from(parties)
      .leftJoin(vendorVerifications, eq(vendorVerifications.id, parties.verificationId))
      .leftJoin(mapped, eq(mapped.vendorId, parties.id))
      .leftJoin(open, eq(open.vendorId, parties.id))
      .where(eq(parties.type, 'vendor'))
      .orderBy(asc(parties.name));
    return rows;
  });

  app.get('/api/vendors/:id', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    return vendorProfile(app.db, id);
  });

  /** Starts a verification visit (draft): outcome, note and location; photos are attached next. */
  app.post('/api/vendors/:id/verifications', { preHandler: verifiers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = vendorVerificationCreateSchema.parse(req.body);
    const row = await app.db.transaction(async (tx) => {
      const vendor = await loadVendor(tx, id, true);
      const revision = verificationRevision(vendor);
      if (body.expectedVerificationRevision && body.expectedVerificationRevision.toLowerCase() !== revision) throw staleVerification();
      const [created] = await tx
        .insert(vendorVerifications)
        .values({
          vendorId: id,
          verificationRevision: revision,
          outcome: body.outcome,
          note: body.note ?? null,
          lat: body.lat ?? null,
          lng: body.lng ?? null,
          accuracyM: body.accuracyM ?? null,
          createdBy: req.user.id,
        })
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'vendor_verifications', entityId: created!.id, after: created });
      return created!;
    });
    return reply.status(201).send(row);
  });

  /** Records the visit: the vendor becomes verified or rejected. */
  app.post('/api/vendor-verifications/:id/record', { preHandler: verifiers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const vendor = await recordVerification(tx, id, actor, audit);
      return vendorProfile(tx, vendor.id);
    });
  });

  /** Drops an unrecorded visit (e.g. the photo never uploaded). */
  app.post('/api/vendor-verifications/:id/discard', { preHandler: verifiers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => transition(tx, 'vendor_verification', id, 'discard', actor, undefined, { audit }));
  });

  app.get('/api/vendor-items', { preHandler: office }, async (req) => {
    const q = vendorItemQuery.parse(req.query);
    return vendorItemRows(app.db, q);
  });

  app.post('/api/vendor-items', { preHandler: write }, async (req, reply) => {
    const { expectedOperatorId, ...input } = rateOperator.parse(req.body);
    const body = vendorItemCreateSchema.parse(input);
    try {
      const row = await app.db.transaction(async (tx) => {
        await assertRateEditor(tx, req.user.id, expectedOperatorId);
        await loadVendor(tx, body.vendorId);
        const [item] = await tx.select({ id: items.id }).from(items).where(eq(items.id, body.itemId)).for('share');
        if (!item) throw new DomainError('UNKNOWN_ITEM', 422, 'Unknown item');
        await assertGstRates(tx, [body.gstBps]);
        const [created] = await tx.insert(vendorItems).values(body).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'vendor_items', entityId: created!.id, after: created });
        return created!;
      });
      return reply.status(201).send(row);
    } catch (err) {
      if (isUniqueViolation(err, 'vendor_items_vendor_item_unique')) {
        throw new DomainError('ALREADY_MAPPED', 409, 'This vendor already has a rate for this item; change that one');
      }
      throw err;
    }
  });

  app.patch('/api/vendor-items/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { expectedOperatorId, ...input } = rateOperator.parse(req.body);
    const patch = vendorItemPatchSchema.parse(input);
    const expected = req.headers['if-match'] === undefined ? undefined : rateRevision.parse(req.headers['if-match']);
    return app.db.transaction(async (tx) => {
      await assertRateEditor(tx, req.user.id, expectedOperatorId);
      const [before] = await tx.select().from(vendorItems).where(eq(vendorItems.id, id)).for('update');
      if (!before) throw new DomainError('NOT_FOUND', 404, 'Vendor rate not found');
      if (expected !== undefined && Date.parse(expected) !== before.updatedAt.getTime()) {
        throw new DomainError('VENDOR_RATE_CHANGED', 409, 'This supplier rate changed. Check the saved rate and compare your entries before saving.');
      }
      if (patch.gstBps !== undefined) await assertGstRates(tx, [patch.gstBps]);
      const [after] = await tx.update(vendorItems).set({ ...patch,
        updatedAt: sql`greatest(clock_timestamp(), ${vendorItems.updatedAt} + interval '1 millisecond')`,
      }).where(eq(vendorItems.id, id)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'vendor_items', entityId: id, before, after });
      return after!;
    });
  });
}
