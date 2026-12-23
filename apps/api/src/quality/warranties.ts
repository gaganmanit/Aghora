import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { coverEndsOn, dateSchema, WARRANTY_CATEGORIES, warrantyCreateSchema, warrantyPatchSchema, type WarrantyCreate } from '@aghora/shared';
import { attachmentsOf, docNotFound, registerDocType, todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { parties, projects } from '../db/schema/masters.js';
import { warranties } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { activeProject, idParams } from '../inventory/common.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';

const listQuery = z.object({
  projectId: z.string().uuid().optional(),
  category: z.enum(WARRANTY_CATEGORIES).optional(),
  /** active (default), expiring (within the alert window), expired, all */
  view: z.enum(['active', 'expiring', 'expired', 'all']).default('active'),
  asOf: dateSchema.optional(),
});

function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const columns = {
  id: warranties.id,
  projectId: warranties.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  unit: warranties.unit,
  item: warranties.item,
  category: warranties.category,
  vendorId: warranties.vendorId,
  vendorName: sql<string>`coalesce(${parties.name}, ${warranties.vendorName})`,
  contact: warranties.contact,
  startDate: warranties.startDate,
  periodMonths: warranties.periodMonths,
  endsOn: warranties.endsOn,
  reference: warranties.reference,
  notes: warranties.notes,
  active: warranties.active,
  createdBy: warranties.createdBy,
  createdAt: warranties.createdAt,
};

function base(db: DbOrTx) {
  return db.select(columns).from(warranties).innerJoin(projects, eq(projects.id, warranties.projectId)).leftJoin(parties, eq(parties.id, warranties.vendorId));
}

/** Days from `asOf` until the warranty ends (negative once expired). */
function daysLeft(endsOn: string, asOf: string): number {
  return Math.round((Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86_400_000);
}

export async function listWarranties(db: DbOrTx, f: z.infer<typeof listQuery> & { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return { alertDays: 0, asOf: f.asOf ?? todayIst(), rows: [] };
  const asOf = f.asOf ?? todayIst();
  const alertDays = await getSetting<number>(db, 'warranty.alert_days');
  const conds: Array<SQL | undefined> = [
    f.projectId ? eq(warranties.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(warranties.projectId, f.projectIds) : undefined,
    f.category ? eq(warranties.category, f.category) : undefined,
  ];
  if (f.view === 'active') conds.push(eq(warranties.active, true), gte(warranties.endsOn, asOf));
  if (f.view === 'expiring') conds.push(eq(warranties.active, true), gte(warranties.endsOn, asOf), lte(warranties.endsOn, plusDays(asOf, alertDays)));
  if (f.view === 'expired') conds.push(sql`${warranties.endsOn} < ${asOf}`);
  const rows = await base(db).where(and(...conds)).orderBy(asc(warranties.endsOn), asc(warranties.item));
  return {
    alertDays,
    asOf,
    rows: rows.map((w) => {
      const left = daysLeft(w.endsOn, asOf);
      return { ...w, daysLeft: left, state: !w.active ? 'retired' : left < 0 ? 'expired' : left <= alertDays ? 'expiring' : 'active' };
    }),
  };
}

export async function getWarranty(db: DbOrTx, id: string) {
  const [w] = await base(db).where(eq(warranties.id, id));
  if (!w) throw docNotFound();
  const asOf = todayIst();
  const alertDays = await getSetting<number>(db, 'warranty.alert_days');
  const left = daysLeft(w.endsOn, asOf);
  return { ...w, daysLeft: left, state: !w.active ? 'retired' : left < 0 ? 'expired' : left <= alertDays ? 'expiring' : 'active', attachments: await attachmentsOf(db, 'warranty', id) };
}

async function checkVendor(db: DbOrTx, vendorId: string | null | undefined) {
  if (!vendorId) return;
  const [v] = await db.select({ id: parties.id }).from(parties).where(eq(parties.id, vendorId));
  if (!v) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown vendor');
}

export async function createWarranty(tx: Tx, input: WarrantyCreate, user: AuthUser, audit: AuditInfo = {}) {
  await activeProject(tx, input.projectId, user);
  await checkVendor(tx, input.vendorId);
  const [row] = await tx
    .insert(warranties)
    .values({
      projectId: input.projectId,
      unit: input.unit ?? null,
      item: input.item,
      category: input.category,
      vendorId: input.vendorId ?? null,
      vendorName: input.vendorId ? null : (input.vendorName ?? null),
      contact: input.contact ?? null,
      startDate: input.startDate,
      periodMonths: input.periodMonths,
      endsOn: coverEndsOn(input.startDate, input.periodMonths),
      reference: input.reference ?? null,
      notes: input.notes ?? null,
      createdBy: user.id,
    })
    .returning({ id: warranties.id });
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'warranties', entityId: row!.id, after: input });
  return row!;
}

/**
 * Warranty register. No approval: a warranty is a record, not money. The doc type exists so the
 * card, invoice or manual can be attached; it reads as 'draft' while the warranty is on the
 * register so attachments stay open, and as posted once retired.
 */
registerDocType('warranty', {
  table: warranties as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select().from(warranties).where(eq(warranties.id, id));
    return r ? { id: r.id, status: r.active ? 'draft' : 'posted', date: r.startDate, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(warranties).where(eq(warranties.id, id)).for('update');
    return r ? { id: r.id, status: r.active ? 'draft' : 'posted', date: r.startDate, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new DomainError('NOT_ALLOWED', 409, 'Warranties are not approved');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

export async function warrantyRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('warranty.manage')];

  app.get('/api/warranties', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    if (q.projectId && req.user.role === 'supervisor') assertProjectAccess(req.user, q.projectId);
    return listWarranties(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  app.get('/api/warranties/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const w = await getWarranty(app.db, id);
    if (req.user.role === 'supervisor') assertProjectAccess(req.user, w.projectId);
    return w;
  });

  app.post('/api/warranties', { preHandler: writers }, async (req, reply) => {
    const body = warrantyCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const row = await app.db.transaction((tx) => createWarranty(tx, body, req.user, audit));
    return reply.status(201).send(await getWarranty(app.db, row.id));
  });

  app.patch('/api/warranties/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = warrantyPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [w] = await tx.select().from(warranties).where(eq(warranties.id, id)).for('update');
      if (!w) throw docNotFound();
      await checkVendor(tx, patch.vendorId);
      const set: Record<string, unknown> = { ...patch, updatedAt: new Date() };
      if (patch.vendorId) set.vendorName = null;
      const vendorId = patch.vendorId === undefined ? w.vendorId : patch.vendorId;
      const vendorName = patch.vendorName === undefined ? w.vendorName : patch.vendorName;
      if (!vendorId && !vendorName) throw new DomainError('VALIDATION', 422, "Choose the vendor or type the supplier's name");
      set.endsOn = coverEndsOn(patch.startDate ?? w.startDate, patch.periodMonths ?? w.periodMonths);
      await tx.update(warranties).set(set).where(eq(warranties.id, id));
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'warranties', entityId: id, before: w, after: patch });
    });
    return getWarranty(app.db, id);
  });
}
