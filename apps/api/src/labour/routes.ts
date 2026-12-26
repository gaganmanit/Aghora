import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { shareLangQuery } from '../messages/shareTexts.js';
import {
  ACTIONS,
  DOC_STATUSES,
  attendanceMarkSchema,
  attendanceRangeSchema,
  can,
  ERROR_MESSAGES,
  labourerRateSchema,
  newLabourerSchema,
  dateSchema,
  wageSheetCreateSchema,
  wageSheetPaySchema,
} from '@aghora/shared';
import { assertCanRead, docNotFound, getDocType, transition, withPeople } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, requireRole } from '../auth/guard.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { labourerRequests } from '../db/schema/labour.js';
import { DomainError, conflict } from '../errors.js';
import { attendanceGrid, markAttendance, unshareAttendance } from './attendance.js';
import { labourRegister, labourRegisterCsv } from './register.js';
// Pass 10, 3.8: registers the wages_unpaid escalation source.
import './wageEscalation.js';
import { confirmEarlierPayments, createWageSheet, getWageSheet, labourBalance, listWageSheets, payWageSheet, sheetPayable, wageSlip } from './wages.js';
import { gangRoutes } from './gang.js';
import { headcountRoutes } from './headcount.js';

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
const registerQuery = z
  .object({ from: dateSchema, to: dateSchema, projectId: z.string().uuid().optional(), format: z.enum(['json', 'csv']).optional() })
  .refine((q) => q.from <= q.to, { message: 'The start date must be on or before the end date', path: ['to'] });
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
  // Pass 11, 3.5: a gang in one go (the office's grid), and a list of labourers by CSV.
  await app.register(gangRoutes);
  // Pass 11, 3.6: the headcount that may need a registration, and its answer.
  await app.register(headcountRoutes);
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

  /** Pass 12, 3.4: either job's marker takes a half-day share off; the first job's row goes back to H. */
  app.post(
    '/api/projects/:id/attendance/:date/shares/:partyId/remove',
    { preHandler: [app.authenticate, requirePermission('attendance.mark')] },
    async (req) => {
      const { id, date } = dayParams.parse({ id: (req.params as { id: string }).id, date: (req.params as { date: string }).date });
      const partyId = z.string().uuid().parse((req.params as { partyId: string }).partyId);
      assertProjectAccess(req.user, id);
      const { audit } = actorAndAudit(req);
      return app.db.transaction((tx) => unshareAttendance(tx, id, date, partyId, req.user, audit));
    },
  );

  app.get('/api/projects/:id/attendance', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { from, to } = attendanceRangeSchema.parse(req.query);
    return attendanceGrid(app.db, id, from, to, req.user.role !== 'supervisor');
  });

  /**
   * Pass 9, 4.1 (research L1): a new labourer added on site by whoever marks attendance there. He
   * is an active labour party with no daily rate (written here, not through the party form, which
   * needs a rate); the office sets the rate before his wages are worked out. No rate in the reply.
   */
  app.post('/api/projects/:id/labourers', { preHandler: [app.authenticate, requirePermission('attendance.mark')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { requestId, expectedOperatorId, confirmDuplicate, ...body } = newLabourerSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const [project] = await tx.select({ id: projects.id, code: projects.code }).from(projects).where(eq(projects.id, id));
      if (!project) throw new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
      const shown = { id: parties.id, type: parties.type, name: parties.name, phone: parties.phone, skill: parties.skill, active: parties.active };
      // Review I-4: a tap retried on a poor network returns the labourer already added.
      const fingerprint = requestId
        ? createHash('sha256').update(JSON.stringify({ actorId: req.user.id.toLowerCase(), projectId: id.toLowerCase(), name: body.name, phone: body.phone ?? null, skill: body.skill })).digest('hex')
        : null;
      if (requestId) {
        if (expectedOperatorId && expectedOperatorId.toLowerCase() !== req.user.id.toLowerCase()) throw conflict('LABOURER_OPERATOR_CHANGED');
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('labourer_request'), hashtext(${`${req.user.id.toLowerCase()}:${requestId.toLowerCase()}`}))`);
        const [first] = await tx.select().from(labourerRequests).where(and(eq(labourerRequests.createdBy, req.user.id), eq(labourerRequests.requestId, requestId.toLowerCase())));
        if (first) {
          if (first.requestFingerprint !== fingerprint || first.projectId !== id) throw conflict('LABOURER_REQUEST_CHANGED');
          const [row] = await tx.select(shown).from(parties).where(eq(parties.id, first.partyId));
          return { row: row!, replayed: true };
        }
      }
      // Review I-4: an active labourer with the same name is a question first ("Add anyway?").
      if (confirmDuplicate !== true) {
        const same = await tx
          .select({ name: parties.name })
          .from(parties)
          .where(and(eq(parties.type, 'labour'), eq(parties.active, true), sql`lower(regexp_replace(btrim(${parties.name}), '\\s+', ' ', 'g')) = ${body.name.trim().replace(/\s+/g, ' ').toLowerCase()}`));
        if (same.length > 0) {
          throw new DomainError('LABOURER_POSSIBLE_DUPLICATE', 409, ERROR_MESSAGES.LABOURER_POSSIBLE_DUPLICATE(same.map((p) => p.name).join(', ')));
        }
      }
      const [row] = await tx
        .insert(parties)
        .values({ type: 'labour', name: body.name, phone: body.phone ?? null, skill: body.skill, dailyRatePaise: null, active: true })
        .returning(shown);
      if (requestId) await tx.insert(labourerRequests).values({ createdBy: req.user.id, requestId: requestId.toLowerCase(), requestFingerprint: fingerprint!, partyId: row!.id, projectId: id });
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'parties', entityId: row!.id, after: { ...body, type: 'labour', dailyRatePaise: null, note: `added on site at ${project.code}`, projectId: id, ...(confirmDuplicate ? { confirmedDuplicate: true } : {}) } });
      return { row: row!, replayed: false };
    });
    return reply.status(out.replayed ? 200 : 201).send(out.row);
  });

  /** Pass 9, 4.1: active labourers with no daily rate yet ("New on site, rate to set"), for the office. */
  app.get('/api/labourers/rate-to-set', { preHandler: [app.authenticate, requirePermission('wages.create')] }, async () =>
    app.db
      .select({ id: parties.id, name: parties.name, phone: parties.phone, skill: parties.skill, createdAt: parties.createdAt })
      .from(parties)
      .where(and(eq(parties.type, 'labour'), eq(parties.active, true), isNull(parties.dailyRatePaise)))
      .orderBy(asc(parties.name)),
  );

  /** Pass 9, 4.1: the office sets a labourer's daily rate (wages.create); audited with the old rate. */
  app.put('/api/labourers/:id/rate', { preHandler: [app.authenticate, requirePermission('wages.create')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { dailyRatePaise } = labourerRateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select({ id: parties.id, type: parties.type, dailyRatePaise: parties.dailyRatePaise }).from(parties).where(eq(parties.id, id)).for('update');
      if (!before) throw new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
      if (before.type !== 'labour') throw new DomainError('NOT_A_LABOURER', 422, ERROR_MESSAGES.NOT_A_LABOURER);
      const [after] = await tx.update(parties).set({ dailyRatePaise }).where(eq(parties.id, id))
        .returning({ id: parties.id, name: parties.name, skill: parties.skill, dailyRatePaise: parties.dailyRatePaise });
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'parties', entityId: id, before: { dailyRatePaise: before.dailyRatePaise }, after: { dailyRatePaise } });
      return after!;
    });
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
    const { lang } = shareLangQuery.parse(req.query ?? {});
    return wageSlip(app.db, id, partyId, lang);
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

  /**
   * Pass 10, 3.7 (research L1): the register of wages and attendance per labourer, from posted wage
   * sheets ending in the range, with advances, kharchi, payments and the balance on `to`. Money, so
   * the office only (reports.view); `format=csv` for the CA.
   */
  app.get('/api/labour/register', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req, reply) => {
    const q = registerQuery.parse(req.query);
    const register = await labourRegister(app.db, q);
    if (q.format === 'csv') {
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="labour-register-${q.from}-to-${q.to}.csv"`)
        .send(labourRegisterCsv(register));
    }
    return register;
  });

  app.get('/api/labour/:partyId/balance', { preHandler: office }, async (req) => {
    const { partyId } = partyParams.parse(req.params);
    return labourBalance(app.db, partyId);
  });
}
