import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  DOC_STATUSES,
  fyOf,
  inspectionOutcome,
  normalizeMilestone,
  QA_INSPECTION_PREFIX,
  QA_RESULTS,
  QA_STAGE_LABEL,
  QA_STAGES,
  qaInspectionCreateSchema,
  qaInspectionPatchSchema,
  type QaInspectionCreate,
  type QaInspectionPatch,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  hasAttachment,
  historyOf,
  registerDocType,
  todayIst,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { qaInspectionItems, qaInspections, qaTemplateItems, qaTemplates } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';
import { activeProject, idParams, workflowActionRoute } from '../inventory/common.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';
import { lockQualityProject } from './gate.js';
import { linkPlannedInspection } from './inspectionPlan.js';
import { placeOnSite } from './places.js';

const DOC_TYPE = 'qa_inspection';
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  projectId: z.string().uuid().optional(),
  stage: z.enum(QA_STAGES).optional(),
  result: z.enum(QA_RESULTS).optional(),
  open: z.enum(['1']).optional(),
});
const original = alias(qaInspections, 'original');
const resolver = alias(qaInspections, 'resolver');
const contractor = alias(parties, 'inspected_contractor');

const headerColumns = {
  id: qaInspections.id,
  docNo: qaInspections.docNo,
  projectId: qaInspections.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  templateId: qaInspections.templateId,
  templateName: qaInspections.templateName,
  stage: qaInspections.stage,
  inspectionDate: qaInspections.inspectionDate,
  location: qaInspections.location,
  placeId: qaInspections.placeId,
  milestone: qaInspections.milestone,
  workOrderId: qaInspections.workOrderId,
  workOrderNo: workOrders.docNo,
  workOrderTitle: workOrders.title,
  contractorName: contractor.name,
  projectWide: qaInspections.projectWide,
  reinspectionOf: qaInspections.reinspectionOf,
  reinspectionOfNo: original.docNo,
  resolvedBy: qaInspections.resolvedBy,
  resolvedByNo: resolver.docNo,
  result: qaInspections.result,
  note: qaInspections.note,
  status: qaInspections.status,
  postedAt: qaInspections.postedAt,
  createdBy: qaInspections.createdBy,
  createdAt: qaInspections.createdAt,
  updatedAt: qaInspections.updatedAt,
};

function base(db: DbOrTx) {
  return db
    .select({
      ...headerColumns,
      itemCount: sql<number>`(select count(*)::int from ${qaInspectionItems} i where i.inspection_id = "qa_inspections"."id")`,
      failCount: sql<number>`(select count(*)::int from ${qaInspectionItems} i where i.inspection_id = "qa_inspections"."id" and i.result = 'fail')`,
      checkedCount: sql<number>`(select count(*)::int from ${qaInspectionItems} i where i.inspection_id = "qa_inspections"."id" and i.result is not null)`,
      photoCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'qa_inspection' and a.doc_id = "qa_inspections"."id")`,
    })
    .from(qaInspections)
    .innerJoin(projects, eq(projects.id, qaInspections.projectId))
    .leftJoin(original, eq(original.id, qaInspections.reinspectionOf))
    .leftJoin(resolver, eq(resolver.id, qaInspections.resolvedBy))
    .leftJoin(workOrders, eq(workOrders.id, qaInspections.workOrderId))
    .leftJoin(contractor, eq(contractor.id, workOrders.contractorId));
}

/** An inspection with its checks (and their results), photos, history and outcome so far. */
export async function getInspection(db: DbOrTx, id: string) {
  const [h] = await base(db).where(eq(qaInspections.id, id));
  if (!h) throw docNotFound();
  const items = await db
    .select({ lineNo: qaInspectionItems.lineNo, text: qaInspectionItems.text, critical: qaInspectionItems.critical, hint: qaInspectionItems.hint, result: qaInspectionItems.result, remark: qaInspectionItems.remark })
    .from(qaInspectionItems)
    .where(eq(qaInspectionItems.inspectionId, id))
    .orderBy(asc(qaInspectionItems.lineNo));
  const reinspections = await db
    .select({ id: qaInspections.id, docNo: qaInspections.docNo, status: qaInspections.status, result: qaInspections.result, inspectionDate: qaInspections.inspectionDate })
    .from(qaInspections)
    .where(eq(qaInspections.reinspectionOf, id))
    .orderBy(desc(qaInspections.createdAt));
  return {
    ...h,
    outcome: inspectionOutcome(items.map((i) => i.result)),
    open: h.result === 'fail' && h.resolvedBy === null && (h.status === 'submitted' || h.status === 'posted'),
    items,
    reinspections,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type InspectionDetail = Awaited<ReturnType<typeof getInspection>>;

export async function listInspections(db: DbOrTx, f: z.infer<typeof listQuery> & { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(qaInspections.status, f.status) : undefined,
    f.projectId ? eq(qaInspections.projectId, f.projectId) : undefined,
    f.stage ? eq(qaInspections.stage, f.stage) : undefined,
    f.result ? eq(qaInspections.result, f.result) : undefined,
    f.open ? and(eq(qaInspections.result, 'fail'), isNull(qaInspections.resolvedBy), inArray(qaInspections.status, ['submitted', 'posted'])) : undefined,
    f.projectIds ? inArray(qaInspections.projectId, f.projectIds) : undefined,
  ];
  const rows = await base(db).where(and(...conds)).orderBy(desc(qaInspections.inspectionDate), desc(qaInspections.createdAt));
  return rows.map((r) => ({ ...r, open: r.result === 'fail' && r.resolvedBy === null && (r.status === 'submitted' || r.status === 'posted') }));
}

function recordedChecks(db: DbOrTx, inspectionId: string) {
  return db.select({ lineNo: qaInspectionItems.lineNo, text: qaInspectionItems.text, critical: qaInspectionItems.critical, hint: qaInspectionItems.hint })
    .from(qaInspectionItems).where(eq(qaInspectionItems.inspectionId, inspectionId)).orderBy(asc(qaInspectionItems.lineNo));
}

/**
 * A linked work order must be issued, on the inspection's site, and have the named stage, or
 * the failure could never hold the work it is about.
 */
async function assertWorkOrderLink(db: DbOrTx, workOrderId: string, projectId: string, milestone: string | null) {
  const [wo] = await db.select({ projectId: workOrders.projectId, status: workOrders.status }).from(workOrders).where(eq(workOrders.id, workOrderId));
  if (!wo || wo.projectId !== projectId || wo.status !== 'posted') {
    throw new DomainError('BAD_WORK_ORDER', 422, 'Choose an issued work order on this site');
  }
  if (!milestone) return;
  const stages = await db.select({ name: workOrderMilestones.name }).from(workOrderMilestones).where(eq(workOrderMilestones.workOrderId, workOrderId));
  if (!stages.some((st) => normalizeMilestone(st.name) === normalizeMilestone(milestone))) {
    throw new DomainError('BAD_WORK_ORDER', 422, `"${milestone}" is not a stage of this work order. Choose one of: ${stages.map((st) => st.name).join(', ') || 'none listed'}.`);
  }
}

/** Fresh inspections copy the active template. Re-inspections repeat the failed inspection's recorded checks and identity, even after template retirement. */
export async function createInspection(tx: Tx, input: QaInspectionCreate, user: AuthUser, audit: AuditInfo = {}) {
  await activeProject(tx, input.projectId, user);
  // Share the template row until its metadata and recorded checks have both been copied.
  const [t] = await tx.select().from(qaTemplates).where(eq(qaTemplates.id, input.templateId)).for('share');
  if (!t) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown checklist');
  if (!t.active && !input.reinspectionOf) throw new DomainError('TEMPLATE_INACTIVE', 422, `${t.name} is retired`);
  if (input.inspectionDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'An inspection cannot be dated in the future');
  let milestone = input.milestone ?? null;
  let workOrderId = input.workOrderId ?? null;
  let projectWide = input.projectWide ?? false;
  let source: typeof qaInspections.$inferSelect | undefined;
  if (input.reinspectionOf) {
    const [o] = await tx.select().from(qaInspections).where(eq(qaInspections.id, input.reinspectionOf));
    if (!o || o.projectId !== input.projectId) throw new DomainError('BAD_REINSPECTION', 422, 'The inspection being re-checked is not on this project');
    if (o.result !== 'fail' || o.status !== 'posted' || o.resolvedBy) throw new DomainError('BAD_REINSPECTION', 422, 'Only a signed-off failed inspection that is still open can be re-inspected');
    if (o.templateId !== input.templateId) throw new DomainError('BAD_REINSPECTION', 422, 'A re-inspection uses the same checklist');
    milestone = milestone ?? o.milestone;
    if (normalizeMilestone(milestone ?? '') !== normalizeMilestone(o.milestone ?? '')) {
      throw new DomainError('BAD_REINSPECTION', 422, 'A re-inspection must check the original milestone');
    }
    // A re-inspection checks the same contractor's work as the original.
    if ((input.workOrderId != null && input.workOrderId !== o.workOrderId) || (input.projectWide !== undefined && input.projectWide !== o.projectWide)) {
      throw new DomainError('BAD_REINSPECTION', 422, 'A re-inspection checks the same work order as the original');
    }
    workOrderId = o.workOrderId;
    projectWide = o.projectWide;
    source = o;
  } else if (workOrderId) {
    await assertWorkOrderLink(tx, workOrderId, input.projectId, milestone);
  }
  // Pass 11, 4.4: a picked place gives the location its name; Other keeps the typed text.
  const place = input.placeId ? await placeOnSite(tx, input.projectId, input.placeId) : null;
  const checks = source ? await recordedChecks(tx, source.id)
    : await tx.select().from(qaTemplateItems).where(eq(qaTemplateItems.templateId, t.id)).orderBy(asc(qaTemplateItems.lineNo));
  if (source && !checks.length) throw new DomainError('BAD_REINSPECTION', 422, 'The original inspection has no recorded checks to repeat');
  const [row] = await tx
    .insert(qaInspections)
    .values({
      projectId: input.projectId,
      templateId: t.id,
      templateName: source?.templateName ?? t.name,
      stage: source?.stage ?? t.stage,
      inspectionDate: input.inspectionDate,
      location: place?.name ?? input.location,
      placeId: place?.id ?? null,
      milestone,
      milestoneKey: milestone ? normalizeMilestone(milestone) : null,
      workOrderId,
      projectWide,
      reinspectionOf: input.reinspectionOf ?? null,
      note: input.note ?? null,
      createdBy: user.id,
    })
    .returning({ id: qaInspections.id });
  await tx.insert(qaInspectionItems).values(checks.map((c) => ({ inspectionId: row!.id, lineNo: c.lineNo, text: c.text, critical: c.critical, hint: c.hint })));
  // Pass 11, 4.5: the site's planned check for this checklist moves to Started.
  await linkPlannedInspection(tx, input.projectId, t.id, row!.id);
  const after = await getInspection(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'qa_inspections', entityId: row!.id, after: { ...after, history: undefined } });
  return after;
}

/** Revalidate older saved inspections as well as new requests before clearing a hold. */
async function assertReinspectionIdentity(db: DbOrTx, q: Pick<typeof qaInspections.$inferSelect, 'id' | 'projectId' | 'templateId' | 'templateName' | 'stage' | 'milestone' | 'reinspectionOf'>) {
  if (!q.reinspectionOf) return;
  const [o] = await db.select().from(qaInspections).where(eq(qaInspections.id, q.reinspectionOf));
  if (!o || o.projectId !== q.projectId || o.templateId !== q.templateId || normalizeMilestone(o.milestone ?? '') !== normalizeMilestone(q.milestone ?? '')) {
    throw new DomainError('BAD_REINSPECTION', 422, 'A re-inspection must use the original project, checklist and milestone');
  }
  if (o.result !== 'fail' || o.status !== 'posted' || (o.resolvedBy && o.resolvedBy !== q.id)) {
    throw new DomainError('BAD_REINSPECTION', 422, 'The original failed inspection must still be signed off and open');
  }
  const originalChecks = await recordedChecks(db, o.id);
  const currentChecks = await recordedChecks(db, q.id);
  if (q.templateName !== o.templateName || q.stage !== o.stage || !originalChecks.length || JSON.stringify(originalChecks) !== JSON.stringify(currentChecks)) {
    throw new DomainError('BAD_REINSPECTION', 422, 'These checks differ from the original inspection. Send this re-inspection back if needed, then discard it and start a new re-inspection from the original.');
  }
}

/** Fills in a draft (its maker): results and remarks per check, date, place, milestone, note. */
export async function updateInspection(tx: Tx, id: string, patch: QaInspectionPatch, user: AuthUser, audit: AuditInfo = {}) {
  const [q] = await tx.select().from(qaInspections).where(eq(qaInspections.id, id)).for('update');
  if (!q) throw docNotFound();
  if (q.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${q.status} inspection cannot be changed`);
  if (q.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the inspector can fill in the checklist');
  if (patch.inspectionDate && patch.inspectionDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'An inspection cannot be dated in the future');
  await assertReinspectionIdentity(tx, { ...q, ...(patch.milestone !== undefined ? { milestone: patch.milestone } : {}) });
  if (q.workOrderId && !q.reinspectionOf && patch.milestone) await assertWorkOrderLink(tx, q.workOrderId, q.projectId, patch.milestone);
  const { items, ...head } = patch;
  const set: Record<string, unknown> = { ...head, updatedAt: new Date() };
  if (head.milestone !== undefined) set.milestoneKey = head.milestone ? normalizeMilestone(head.milestone) : null;
  if (head.placeId) set.location = (await placeOnSite(tx, q.projectId, head.placeId)).name;
  await tx.update(qaInspections).set(set).where(eq(qaInspections.id, id));
  if (items) {
    const lines = new Set((await tx.select({ lineNo: qaInspectionItems.lineNo }).from(qaInspectionItems).where(eq(qaInspectionItems.inspectionId, id))).map((l) => l.lineNo));
    for (const i of items) {
      if (!lines.has(i.lineNo)) throw new DomainError('BAD_LINE', 422, `Check ${i.lineNo} is not on this checklist`);
      await tx
        .update(qaInspectionItems)
        .set({ result: i.result, remark: i.remark ?? null })
        .where(and(eq(qaInspectionItems.inspectionId, id), eq(qaInspectionItems.lineNo, i.lineNo)));
    }
  }
  const after = await getInspection(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'qa_inspections', entityId: id, after: patch });
  return after;
}

type InspectionDoc = WorkflowDoc & { docNo: string | null };
const docColumns = {
  id: qaInspections.id,
  status: qaInspections.status,
  date: qaInspections.inspectionDate,
  projectId: qaInspections.projectId,
  createdBy: qaInspections.createdBy,
  docNo: qaInspections.docNo,
};

registerDocType<InspectionDoc>(DOC_TYPE, {
  table: qaInspections as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(qaInspections).where(eq(qaInspections.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [scope] = await tx.select({ projectId: qaInspections.projectId }).from(qaInspections).where(eq(qaInspections.id, id));
    if (!scope) return null;
    // This precedes the inspection row lock, including the original row a passing
    // re-inspection resolves, so cancellation and resolution cannot form a cycle.
    await lockQualityProject(tx, scope.projectId);
    const [r] = await tx.select(docColumns).from(qaInspections).where(eq(qaInspections.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  /** Every check judged (CHECKLIST_INCOMPLETE), each fail explained (REMARK_REQUIRED), a photo attached; numbered QI. */
  async beforeSubmit(tx, doc) {
    const [q] = await tx.select().from(qaInspections).where(eq(qaInspections.id, doc.id));
    await assertReinspectionIdentity(tx, q!);
    const items = await tx.select().from(qaInspectionItems).where(eq(qaInspectionItems.inspectionId, doc.id)).orderBy(asc(qaInspectionItems.lineNo));
    const unchecked = items.filter((i) => i.result === null).length;
    if (unchecked > 0) throw new DomainError('CHECKLIST_INCOMPLETE', 422, `${unchecked} ${unchecked === 1 ? 'check is' : 'checks are'} not marked pass, fail or not applicable`);
    const unexplained = items.find((i) => i.result === 'fail' && !i.remark);
    if (unexplained) throw new DomainError('REMARK_REQUIRED', 422, `Check ${unexplained.lineNo} failed: note what is wrong and the rework needed`);
    if (!(await hasAttachment(tx, DOC_TYPE, doc.id))) throw new DomainError('ATTACHMENT_REQUIRED', 422, 'Add at least one photo of the work inspected');
    const result = inspectionOutcome(items.map((i) => i.result)) as 'pass' | 'fail';
    const docNo = doc.docNo ?? (await nextNumber(tx, QA_INSPECTION_PREFIX, fyOf(doc.date)));
    await tx.update(qaInspections).set({ docNo, result }).where(eq(qaInspections.id, doc.id));
    doc.docNo = docNo;
  },
  async beforeApprove(tx, doc) {
    const [q] = await tx.select().from(qaInspections).where(eq(qaInspections.id, doc.id));
    await assertReinspectionIdentity(tx, q!);
  },
  /** Sign-off. A passing re-inspection resolves the failed inspection it re-checked (and so frees its milestone). */
  async post(tx, doc) {
    const [q] = await tx.select().from(qaInspections).where(eq(qaInspections.id, doc.id));
    await tx.update(qaInspections).set({ postedAt: new Date() }).where(eq(qaInspections.id, doc.id));
    if (q!.result === 'pass' && q!.reinspectionOf) {
      await tx.update(qaInspections).set({ resolvedBy: doc.id, updatedAt: new Date() }).where(and(eq(qaInspections.id, q!.reinspectionOf), isNull(qaInspections.resolvedBy)));
    }
    return { entryNo: doc.docNo!, entryId: null };
  },
  /** Cancel (owner): voids the inspection; a re-inspection it passed is reopened. */
  async cancel(tx, doc) {
    await tx.update(qaInspections).set({ resolvedBy: null, updatedAt: new Date() }).where(eq(qaInspections.resolvedBy, doc.id));
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    const rows = await db
      .select({
        id: qaInspections.id,
        status: qaInspections.status,
        date: qaInspections.inspectionDate,
        stage: qaInspections.stage,
        docNo: qaInspections.docNo,
        location: qaInspections.location,
        result: qaInspections.result,
        projectCode: projects.code,
        projectId: qaInspections.projectId,
        createdBy: qaInspections.createdBy,
        createdAt: qaInspections.createdAt,
      })
      .from(qaInspections)
      .innerJoin(projects, eq(projects.id, qaInspections.projectId))
      .where(inArray(qaInspections.status, statuses));
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      date: r.date,
      amountPaise: 0,
      narration: `QA ${r.docNo ?? ''}: ${QA_STAGE_LABEL[r.stage]} at ${r.projectCode}, ${r.location}${r.result ? ` (${r.result})` : ''}`,
      projectId: r.projectId,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    }));
  },
});

/** Inspections: site roles fill checklists on their projects (quality.inspect); an owner or manager signs off. */
export async function qaInspectionRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('quality.inspect')];
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    const q = await getInspection(db, id);
    return user.role === 'supervisor' ? q : withPeople(db, q);
  };

  app.get('/api/qa-inspections', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    return listInspections(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  app.get('/api/qa-inspections/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return view(app.db, id, req.user);
  });

  app.post('/api/qa-inspections', { preHandler: writers }, async (req, reply) => {
    const body = qaInspectionCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createInspection(tx, body, req.user, audit));
    return reply.status(201).send(await view(app.db, created.id, req.user));
  });

  app.patch('/api/qa-inspections/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = qaInspectionPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction((tx) => updateInspection(tx, id, patch, req.user, audit));
    return view(app.db, id, req.user);
  });

  workflowActionRoute(app, '/api/qa-inspections', DOC_TYPE, view);
}


