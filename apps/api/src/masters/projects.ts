import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, geofenceRule, gstSchemeOf, PROJECT_STATUSES, projectCreateSchema, projectPatchSchema, projectReraSchema } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { salesInvoices } from '../db/schema/bills.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { projectCloseRoutes } from './projectClose.js';

const idParams = z.object({ id: z.string().uuid() });
const notFound = () => new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');

async function assertClient(db: DbOrTx, partyId: string | null | undefined): Promise<void> {
  if (!partyId) return;
  const [row] = await db
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.id, partyId), eq(parties.type, 'client')));
  if (!row) throw new DomainError('UNKNOWN_CLIENT', 400, 'Client party does not exist');
}

/** Pass 13, 2.7: the project with its GST scheme as read (a turnkey project left empty is works with credit). */
const withScheme = <P extends typeof projects.$inferSelect>(p: P) => ({ ...p, gstSchemeShown: gstSchemeOf(p) });

function codeTaken(err: unknown): unknown {
  return isUniqueViolation(err, 'projects_code_unique')
    ? new DomainError('PROJECT_CODE_TAKEN', 409, 'A project with this code already exists')
    : err;
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  const write = [app.authenticate, requirePermission('masters.write')];

  await projectCloseRoutes(app);

  /** All projects, or only the assigned ones for a supervisor. */
  // Pass 12, 4.8: ?status=active|closed; with no parameter every project, as before.
  const listQuery = z.object({ status: z.enum(PROJECT_STATUSES).optional() });
  app.get('/api/projects', { preHandler: app.authenticate }, async (req) => {
    const { role, projectIds } = req.user;
    const { status } = listQuery.parse(req.query);
    if (role === 'supervisor' && projectIds.length === 0) return [];
    const rows = await app.db
      .select()
      .from(projects)
      .where(and(role === 'supervisor' ? inArray(projects.id, projectIds) : undefined, status ? eq(projects.status, status) : undefined))
      .orderBy(projects.code);
    return rows.map(withScheme);
  });

  app.get('/api/projects/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const [row] = await app.db.select().from(projects).where(eq(projects.id, id));
    if (!row) throw notFound();
    return withScheme(row);
  });

  app.post('/api/projects', { preHandler: write }, async (req, reply) => {
    const body = projectCreateSchema.parse(req.body);
    await assertClient(app.db, body.clientPartyId);
    try {
      const created = await app.db.transaction(async (tx) => {
        const [row] = await tx.insert(projects).values(body).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'projects', entityId: row!.id, after: row });
        return row!;
      });
      return reply.status(201).send(withScheme(created));
    } catch (err) {
      throw codeTaken(err);
    }
  });

  app.patch('/api/projects/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = projectPatchSchema.parse(req.body);
    // Pass 10, 3.6: closing goes through POST /close, which checks what is still open. Reopening is unchanged.
    if (patch.status === 'closed') {
      const [current] = await app.db.select({ status: projects.status }).from(projects).where(eq(projects.id, id));
      if (current?.status !== 'closed') throw new DomainError('PROJECT_CLOSE_CHECK', 409, ERROR_MESSAGES.PROJECT_CLOSE_CHECK);
    }
    try {
      return await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
        if (!before) throw notFound();
        const merged = { ...before, ...patch };
        // Pass 8, 2.5: a project with a RERA account stays a development project.
        if (merged.type !== 'development' && before.reraAccountId) throw new DomainError('NOT_A_DEVELOPMENT_PROJECT', 422, ERROR_MESSAGES.NOT_A_DEVELOPMENT_PROJECT);
        z.object({}).passthrough().superRefine((_, ctx) => geofenceRule(merged, ctx)).parse({});
        if (patch.clientPartyId !== undefined) await assertClient(tx, patch.clientPartyId);
        // Pass 13, 2.7: once the project has an approved invoice, only the owner changes its GST scheme.
        const schemeChanged = patch.gstScheme !== undefined && (patch.gstScheme ?? null) !== before.gstScheme;
        if (schemeChanged && req.user.role !== 'owner') {
          const [posted] = await tx.select({ id: salesInvoices.id }).from(salesInvoices).where(and(eq(salesInvoices.projectId, id), inArray(salesInvoices.status, ['posted', 'cancelled']))).limit(1);
          if (posted) throw new DomainError('GST_SCHEME_NEEDS_OWNER', 403, ERROR_MESSAGES.GST_SCHEME_NEEDS_OWNER);
        }
        const [after] = await tx.update(projects).set(patch).where(eq(projects.id, id)).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'projects', entityId: id, before, after });
        if (schemeChanged) await writeAudit(tx, { ...auditContext(req), action: 'gst_scheme', entity: 'projects', entityId: id, before: { gstScheme: before.gstScheme }, after: { gstScheme: after!.gstScheme } });
        return withScheme(after!);
      });
    } catch (err) {
      throw codeTaken(err);
    }
  });

  /**
   * Pass 8, 2.5: a development project's RERA number and the bank ledger holding 70% of what
   * allottees pay. Only the owner sets them; the account must be an active bank ledger under Bank
   * Accounts (1120). Audited.
   */
  app.put('/api/projects/:id/rera', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = projectReraSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
      if (!before) throw notFound();
      if (before.type !== 'development') throw new DomainError('NOT_A_DEVELOPMENT_PROJECT', 404, ERROR_MESSAGES.NOT_A_DEVELOPMENT_PROJECT);
      if (body.reraAccountId) {
        const [a] = await tx.select().from(accounts).where(eq(accounts.id, body.reraAccountId));
        const [parent] = a?.parentId ? await tx.select({ systemKey: accounts.systemKey }).from(accounts).where(eq(accounts.id, a.parentId)) : [];
        if (!a || a.isGroup || !a.isCashBank || !a.active || parent?.systemKey !== '1120') {
          throw new DomainError('NOT_A_BANK_ACCOUNT', 422, ERROR_MESSAGES.NOT_A_BANK_ACCOUNT);
        }
        // Review M-3: a shared account would count each project's deposits for the other.
        const [taken] = await tx.select({ code: projects.code }).from(projects).where(and(eq(projects.reraAccountId, body.reraAccountId), ne(projects.id, id)));
        if (taken) throw new DomainError('RERA_ACCOUNT_IN_USE', 409, ERROR_MESSAGES.RERA_ACCOUNT_IN_USE(taken.code));
      }
      // Pass 9, 2.6: money counts from the day the account was designated: today when an account
      // is first chosen (or changed), unless given; changing the date of the same account needs a reason.
      const sameAccount = !!body.reraAccountId && body.reraAccountId === before.reraAccountId;
      const reraAccountFrom = !body.reraAccountId ? null : body.reraAccountFrom ?? (sameAccount ? before.reraAccountFrom : null) ?? todayIst();
      if (sameAccount && before.reraAccountFrom && reraAccountFrom !== before.reraAccountFrom && !body.reason) {
        throw new DomainError('RERA_FROM_REASON', 422, ERROR_MESSAGES.RERA_FROM_REASON);
      }
      // Pass 11, 2.5: a RERA number, or the owner's reason the project is exempt, never both. Left
      // out, the exemption is kept, unless a number is entered now. The app does not judge the
      // limits of section 3(2); the RERA consultant does.
      if (body.reraNo && body.exemptReason) throw new DomainError('RERA_NUMBER_OR_EXEMPT', 422, ERROR_MESSAGES.RERA_NUMBER_OR_EXEMPT);
      const reraExemptReason = body.exemptReason !== undefined ? body.exemptReason ?? null : body.reraNo ? null : before.reraExemptReason;
      const reraExemptDocumentId = !reraExemptReason ? null : body.exemptDocumentId !== undefined ? body.exemptDocumentId ?? null : before.reraExemptDocumentId;
      if (reraExemptDocumentId && reraExemptDocumentId !== before.reraExemptDocumentId) {
        const [paper] = await tx.select({ projectId: dmsDocuments.projectId, archivedAt: dmsDocuments.archivedAt }).from(dmsDocuments).where(eq(dmsDocuments.id, reraExemptDocumentId));
        if (!paper || paper.archivedAt || paper.projectId !== id) throw new DomainError('RERA_EXEMPT_DOCUMENT', 422, ERROR_MESSAGES.RERA_EXEMPT_DOCUMENT);
      }
      const [after] = await tx
        .update(projects)
        .set({ reraNo: body.reraNo, reraAccountId: body.reraAccountId, reraAccountFrom, reraExemptReason, reraExemptDocumentId })
        .where(eq(projects.id, id))
        .returning();
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'rera',
        entity: 'projects',
        entityId: id,
        before: {
          reraNo: before.reraNo,
          reraAccountId: before.reraAccountId,
          reraAccountFrom: before.reraAccountFrom,
          exemptReason: before.reraExemptReason,
          exemptDocumentId: before.reraExemptDocumentId,
        },
        after: {
          reraNo: body.reraNo,
          reraAccountId: body.reraAccountId,
          reraAccountFrom,
          exemptReason: reraExemptReason,
          exemptDocumentId: reraExemptDocumentId,
          ...(body.reason ? { reason: body.reason } : {}),
        },
      });
      return after!;
    });
  });
}
