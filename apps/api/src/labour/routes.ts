import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  attendanceMarkSchema,
  attendanceRangeSchema,
  can,
  dateSchema,
  wageSheetCreateSchema,
  wageSheetPaySchema,
} from '@aghora/shared';
import { assertCanRead, docNotFound, getDocType, transition, withPeople } from '../approvals/workflow.js';
import { auditContext } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, requireRole } from '../auth/guard.js';
import { users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { attendanceGrid, markAttendance } from './attendance.js';
import { confirmEarlierPayments, createWageSheet, getWageSheet, labourBalance, listWageSheets, payWageSheet, sheetPayable, wageSlip } from './wages.js';

const idParams = z.object({ id: z.string().uuid() });
const dayParams = z.object({ id: z.string().uuid(), date: dateSchema });
const partyParams = z.object({ partyId: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z
  .object({
    comment: z.string().max(500).optional(),
    /** cancel only: date of the reversal (default today, IST). */
    date: dateSchema.optional(),
  })
  .strict();
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });

function actorAndAudit(req: FastifyRequest) {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

/**
 * Attendance (supervisors on their projects, managers and the owner mark; everyone with
 * project access reads, supervisors without money), wage sheets (owner, manager and
 * accountant create; the office reads and acts through the workflow) and labour balances
 * (the office). Supervisors never see wage sheets or balances.
 */
export async function labourRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.put(
    '/api/projects/:id/attendance/:date',
    { preHandler: [app.authenticate, requirePermission('attendance.mark')] },
    async (req) => {
      const { id, date } = dayParams.parse(req.params);
      assertProjectAccess(req.user, id);
      const body = attendanceMarkSchema.parse(req.body);
      const { audit } = actorAndAudit(req);
      return app.db.transaction((tx) => markAttendance(tx, id, date, body, req.user, audit));
    },
  );

  app.get('/api/projects/:id/attendance', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { from, to } = attendanceRangeSchema.parse(req.query);
    return attendanceGrid(app.db, id, from, to, req.user.role !== 'supervisor');
  });

  app.get('/api/wage-sheets', { preHandler: office }, async (req) => {
    return listWageSheets(app.db, listQuery.parse(req.query));
  });

  app.get('/api/wage-sheets/:id', { preHandler: office }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType('wage_sheet');
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return withPeople(app.db, await getWageSheet(app.db, id));
  });

  app.post('/api/wage-sheets', { preHandler: [app.authenticate, requirePermission('wages.create')] }, async (req, reply) => {
    const body = wageSheetCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction(async (tx) => {
      // Match attendance marking's user-first order. An authority change that wins
      // this lock must take effect before any attendance is reserved for payroll.
      const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
      if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
      if (!can(current.role, 'wages.create')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to create wage sheets');
      return createWageSheet(tx, body, { id: actor.id, role: current.role }, audit);
    });
    return reply.status(201).send(await withPeople(app.db, created));
  });

  /** One payment voucher for a posted sheet; the same one again on a repeat (Pass 7, 4.5). */
  app.post('/api/wage-sheets/:id/pay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = wageSheetPaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const { voucher, created } = await app.db.transaction((tx) => payWageSheet(tx, id, body, actor, audit));
    return reply.status(created ? 201 : 200).send(await withPeople(app.db, voucher));
  });

  /**
   * The owner's one-time "earlier payments checked" on a sheet from before Pass 7 (re-review N-2):
   * after it the accountant can press Pay and the owner approves the voucher as checker.
   */
  app.post('/api/wage-sheets/:id/confirm-earlier-payments', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => withPeople(tx, await confirmEarlierPayments(tx, id, actor, audit)));
  });

  /** What Pay would pay: per labourer, what is still owed and the advance it sets off (Pass 7 review I-5). */
  app.get('/api/wage-sheets/:id/payable', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const sheet = await getWageSheet(app.db, id);
    return sheetPayable(app.db, sheet);
  });

  /** Pass 8, 4.1: one labourer's wage slip as WhatsApp text (office roles; never a supervisor). */
  app.get('/api/wage-sheets/:id/slip-text/:partyId', { preHandler: office }, async (req, reply) => {
    const { id, partyId } = z.object({ id: z.string().uuid(), partyId: z.string().uuid() }).parse(req.params);
    const def = getDocType('wage_sheet');
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    reply.header('cache-control', 'no-store');
    return wageSlip(app.db, id, partyId);
  });

  app.post('/api/wage-sheets/:id/:action', { preHandler: office }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await transition(tx, 'wage_sheet', id, action, actor, body.comment, { date: body.date, audit });
      return withPeople(tx, await getWageSheet(tx, id));
    });
  });

  app.get('/api/labour/:partyId/balance', { preHandler: office }, async (req) => {
    const { partyId } = partyParams.parse(req.params);
    return labourBalance(app.db, partyId);
  });
}
