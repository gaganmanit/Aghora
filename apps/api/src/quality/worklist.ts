import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import type { Db, DbOrTx } from '../db/client.js';
import { users, userProjects } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { qaInspections, qaInspectionItems, snags, handovers, dlpTickets, rectifications } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';

export interface QualityWorkItem {
  id: string;
  kind: 'inspection' | 'snag' | 'ticket' | 'handover';
  projectId: string;
  title: string;
  state: 'open' | 'review';
  /** Only explicit defect deadlines. Inspection and handover dates are not deadlines. */
  dueDate: string | null;
  critical: boolean;
  fixId: string | null;
}

/** Read the actor, current site scope and every source from the caller's one snapshot. */
export async function qualityWorklistSnapshot(db: DbOrTx, operatorId: string, asOf: string) {
  const [operator] = await db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, operatorId));
  if (!operator?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  const assigned = operator.role === 'supervisor'
    ? (await db.select({ id: userProjects.projectId }).from(userProjects).where(eq(userProjects.userId, operatorId))).map(row => row.id)
    : undefined;
  const sites = assigned?.length === 0 ? [] : await db.select({ id: projects.id, code: projects.code, name: projects.name })
    .from(projects).where(assigned ? inArray(projects.id, assigned) : undefined).orderBy(asc(projects.code), asc(projects.id));
  const ids = sites.map(site => site.id);
  const items: QualityWorkItem[] = [];
  if (!ids.length) return { asOf, projects: sites, items };

  const inspections = await db.select({
    id: qaInspections.id, projectId: qaInspections.projectId, templateName: qaInspections.templateName,
    location: qaInspections.location, status: qaInspections.status,
    critical: sql<boolean>`exists (select 1 from ${qaInspectionItems} where ${qaInspectionItems.inspectionId} = "qa_inspections"."id" and ${qaInspectionItems.critical} and ${qaInspectionItems.result} = 'fail')`,
  }).from(qaInspections).where(and(inArray(qaInspections.projectId, ids), or(
    eq(qaInspections.status, 'submitted'),
    and(eq(qaInspections.status, 'posted'), eq(qaInspections.result, 'fail'), isNull(qaInspections.resolvedBy)),
  )));
  for (const row of inspections) items.push({
    id: row.id, kind: 'inspection', projectId: row.projectId, title: `${row.templateName} · ${row.location}`,
    state: row.status === 'submitted' ? 'review' : 'open', dueDate: null, critical: row.critical, fixId: null,
  });

  // A repair is part of its source's journey. Keep only its live link, never add a second card.
  const fixes = await db.select({ id: rectifications.id, type: rectifications.subjectType, subjectId: rectifications.subjectId, projectId: rectifications.projectId, status: rectifications.status })
    .from(rectifications).where(and(inArray(rectifications.projectId, ids), inArray(rectifications.status, ['draft', 'submitted'])));
  const bySubject = new Map(fixes.map(fix => [`${fix.type}:${fix.projectId}:${fix.subjectId}`, fix]));
  const defects = await db.select({ id: snags.id, projectId: snags.projectId, docNo: snags.docNo, unit: snags.unit, description: snags.description, status: snags.status, dueDate: snags.dueDate, severity: snags.severity })
    .from(snags).where(and(inArray(snags.projectId, ids), inArray(snags.status, ['open', 'fixed'])));
  for (const row of defects) {
    const fix = bySubject.get(`snag:${row.projectId}:${row.id}`);
    items.push({ id: row.id, kind: 'snag', projectId: row.projectId, title: `${row.docNo} · ${row.unit} · ${row.description}`,
      state: row.status === 'fixed' || fix?.status === 'submitted' ? 'review' : 'open', dueDate: row.dueDate,
      critical: row.severity === 'critical', fixId: fix?.id ?? null });
  }
  const tickets = await db.select({ id: dlpTickets.id, projectId: dlpTickets.projectId, docNo: dlpTickets.docNo, description: dlpTickets.description, status: dlpTickets.status, dueDate: dlpTickets.dueDate, severity: dlpTickets.severity })
    .from(dlpTickets).where(and(inArray(dlpTickets.projectId, ids), inArray(dlpTickets.status, ['open', 'fixed'])));
  for (const row of tickets) {
    const fix = bySubject.get(`dlp_ticket:${row.projectId}:${row.id}`);
    items.push({ id: row.id, kind: 'ticket', projectId: row.projectId, title: `${row.docNo} · ${row.description}`,
      state: row.status === 'fixed' || fix?.status === 'submitted' ? 'review' : 'open', dueDate: row.dueDate,
      critical: row.severity === 'critical', fixId: fix?.id ?? null });
  }
  const certificates = await db.select({ id: handovers.id, projectId: handovers.projectId, unit: handovers.unit })
    .from(handovers).where(and(inArray(handovers.projectId, ids), eq(handovers.status, 'submitted')));
  for (const row of certificates) items.push({ id: row.id, kind: 'handover', projectId: row.projectId,
    title: `Handover · ${row.unit}`, state: 'review', dueDate: null, critical: false, fixId: null });
  items.sort((a, b) => a.projectId.localeCompare(b.projectId) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return { asOf, projects: sites, items };
}

export function qualityWorklist(db: Db, operatorId: string, asOf = todayIst()) {
  return db.transaction(tx => qualityWorklistSnapshot(tx, operatorId, asOf), { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/** The source detail endpoints allow every authenticated role, scoped by assigned site for supervisors. */
export async function qualityWorklistRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/quality/worklist', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return qualityWorklist(app.db, req.user.id);
  });
}
