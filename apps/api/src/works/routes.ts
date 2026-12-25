import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ACTIONS, jobMeasurementCreateSchema, jobMeasurementPatchSchema, jobMeasurementSignedCopySchema, marginBps } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { assertCanRead, docNotFound, getDocType, transition, withPeople } from '../approvals/workflow.js';
import { assertProjectAccess, requirePermission } from '../auth/guard.js';
import { actorAndAudit, officeOnly } from '../sales/common.js';
import { seesCost } from '../sales/tiers.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobScope, listJobs } from './scope.js';
import { createJobMeasurement, DOC_TYPE, fileSignedCopy, getJobMeasurement, sheetCompany, listJobMeasurements, startRows, updateJobMeasurement } from './measurements.js';

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();

/**
 * Pass 12, Group 1: the job's lines (1.1) and the client's measurement book (1.4). Later items add
 * the Job screen and the daily report's lines here; later groups add their own route files in works/.
 */
export async function worksRoutes(app: FastifyInstance): Promise<void> {
  /** The office reads the job's lines; our cost and each line's margin only for owners and managers. A supervisor reads the scope (1.6). */
  app.get('/api/bookings/:id/job-lines', { preHandler: officeOnly(app) }, async (req) => {
    const { id } = idParams.parse(req.params);
    await worksBooking(app.db, id);
    const lines = await jobLinesOf(app.db, id);
    if (seesCost(req.user.role)) return lines.map((l) => ({ ...l, marginBps: marginBps(l.ratePaise, l.costRatePaise) }));
    return lines.map(({ costRatePaise: _cost, ...l }) => l);
  });

  // --- 1.6: the Job screen: what the job includes, with no money, for every role. ---

  app.get('/api/jobs', { preHandler: app.authenticate }, async (req) => listJobs(app.db, req.user));

  app.get('/api/jobs/:id/scope', { preHandler: app.authenticate }, async (req) => jobScope(app.db, idParams.parse(req.params).id, req.user));

  // --- 1.4: the client's measurement book. Every body is built with no money, for every role. ---

  /** A job's sheets, for anyone on its site. */
  app.get('/api/bookings/:id/job-measurements', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const b = await worksBooking(app.db, id);
    assertProjectAccess(req.user, b.projectId);
    return listJobMeasurements(app.db, id);
  });

  /** The quotation line's rows of each job line not yet verified, as the first sheet's starting rows. */
  app.get('/api/bookings/:id/job-measurements/start-rows', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const b = await worksBooking(app.db, id);
    assertProjectAccess(req.user, b.projectId);
    return startRows(app.db, id);
  });

  app.get('/api/job-measurements/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    const sheet = { ...(await getJobMeasurement(app.db, id)), company: await sheetCompany(app.db) };
    return req.user.role === 'supervisor' ? sheet : withPeople(app.db, sheet);
  });

  const recorders = [app.authenticate, requirePermission('mb.record')];

  /** A new draft sheet; the same request id again returns the first (200). */
  app.post('/api/job-measurements', { preHandler: recorders }, async (req, reply) => {
    const body = jobMeasurementCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const { sheet, replayed } = await app.db.transaction((tx) => createJobMeasurement(tx, body, req.user, audit));
    return reply.status(replayed ? 200 : 201).send(req.user.role === 'supervisor' ? sheet : await withPeople(app.db, sheet));
  });

  app.patch('/api/job-measurements/:id', { preHandler: recorders }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = jobMeasurementPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => updateJobMeasurement(tx, id, patch, req.user, audit));
    return req.user.role === 'supervisor' ? saved : withPeople(app.db, saved);
  });

  /** 1.5: the client's signed sheet, filed in Documents, against a verified sheet (anyone on the site, or the office). */
  app.post('/api/job-measurements/:id/signed-copy', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { documentId } = jobMeasurementSignedCopySchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => fileSignedCopy(tx, id, documentId, req.user, audit));
    return req.user.role === 'supervisor' ? saved : withPeople(app.db, saved);
  });

  /** Workflow steps: the maker submits or discards; an owner or manager who did not make it verifies; the owner cancels. */
  app.post('/api/job-measurements/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor as Actor, body.comment, { audit });
      const sheet = await getJobMeasurement(tx, id);
      return req.user.role === 'supervisor' ? sheet : withPeople(tx, sheet);
    });
  });
}
