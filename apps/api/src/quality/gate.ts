import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, normalizeMilestone, QA_STAGE_LABEL } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { workOrderMilestones, workOrders } from '../db/schema/contracts.js';
import { qaInspectionItems, qaInspections } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';
import { requiredStagesWithoutPass } from './billingStages.js';

const gateQuery = z.object({ projectId: z.string().uuid(), milestone: z.string().trim().min(1).max(100).optional() });

export interface QualityGate {
  projectId: string;
  milestone: string | null;
  blocked: boolean;
  /** One line per failed inspection holding the milestone, for people. */
  reasons: string[];
  failures: Array<{ inspectionId: string; docNo: string | null; status: string; stage: string; location: string; milestone: string | null; inspectionDate: string; failedChecks: string[] }>;
}

/**
 * Whether billing a project's milestone is held by quality: any failed inspection of that
 * milestone (or, with no milestone, of the project) that is submitted or signed off and not yet
 * resolved by a passing re-inspection blocks it.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11-15" → "15 Nov 2026", as the screens show dates. */
const dayMonthYear = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
};

/** Acquire before inspection row locks and before any final quality decision. */
export async function lockQualityProject(tx: Tx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quality_gate'), hashtext(${projectId.toLowerCase()}))`);
}

/** The work order whose bills and stages a gate decides. */
export interface WorkOrderScope {
  id: string;
  projectId: string;
  contractorId: string;
}

/**
 * Which failed inspections concern a work order (code check 14 Dec, I-1):
 * - one linked to this work order;
 * - one marked as concerning the whole site (every contractor on that stage);
 * - an older inspection with no link, only when this contractor is the only one on the
 *   project with a stage of that name. A name shared with another contractor's order
 *   cannot say whose work failed, so it holds no contractor's bill.
 */
async function concerning(db: DbOrTx, wo: WorkOrderScope, keys: readonly string[]): Promise<SQL> {
  const stages = await db
    .select({ name: workOrderMilestones.name, contractorId: workOrders.contractorId })
    .from(workOrderMilestones)
    .innerJoin(workOrders, eq(workOrders.id, workOrderMilestones.workOrderId))
    .where(and(eq(workOrders.projectId, wo.projectId), ne(workOrders.status, 'cancelled')));
  const owners = new Map<string, Set<string>>();
  for (const s of stages) {
    const key = normalizeMilestone(s.name);
    owners.set(key, (owners.get(key) ?? new Set()).add(s.contractorId));
  }
  const own = keys.filter((key) => {
    const who = owners.get(key);
    return who?.size === 1 && who.has(wo.contractorId);
  });
  return or(
    eq(qaInspections.workOrderId, wo.id),
    eq(qaInspections.projectWide, true),
    own.length ? and(isNull(qaInspections.workOrderId), inArray(qaInspections.milestoneKey, own)) : undefined,
  )!;
}

/** One inspection query covers every named stage; an omitted list reads the whole project. */
async function loadQualityGate(db: DbOrTx, projectId: string, keys?: readonly string[], scope?: SQL): Promise<QualityGate> {
  const rows = await db
    .select({
      id: qaInspections.id,
      docNo: qaInspections.docNo,
      status: qaInspections.status,
      stage: qaInspections.stage,
      location: qaInspections.location,
      milestone: qaInspections.milestone,
      inspectionDate: qaInspections.inspectionDate,
    })
    .from(qaInspections)
    .where(
      and(
        eq(qaInspections.projectId, projectId),
        eq(qaInspections.result, 'fail'),
        isNull(qaInspections.resolvedBy),
        inArray(qaInspections.status, ['submitted', 'posted']),
        keys ? inArray(qaInspections.milestoneKey, [...keys]) : undefined,
        scope,
      ),
    )
    .orderBy(asc(qaInspections.inspectionDate));
  const failedItems = rows.length === 0 ? [] : await db
    .select({ inspectionId: qaInspectionItems.inspectionId, text: qaInspectionItems.text })
    .from(qaInspectionItems)
    .where(and(inArray(qaInspectionItems.inspectionId, rows.map((r) => r.id)), eq(qaInspectionItems.result, 'fail')))
    .orderBy(asc(qaInspectionItems.lineNo));
  const byInspection = new Map<string, string[]>();
  for (const item of failedItems) {
    const checks = byInspection.get(item.inspectionId) ?? [];
    checks.push(item.text);
    byInspection.set(item.inspectionId, checks);
  }
  const failures = rows.map((r) => ({ inspectionId: r.id, ...r, failedChecks: byInspection.get(r.id) ?? [] }));
  return {
    projectId,
    milestone: null,
    blocked: failures.length > 0,
    reasons: failures.map(
      (f) => `${f.docNo ?? 'Inspection'} (${QA_STAGE_LABEL[f.stage]}, ${f.location}) failed on ${dayMonthYear(f.inspectionDate)}${f.status === 'submitted' ? ', awaiting sign-off' : ''}: ${f.failedChecks.length} ${f.failedChecks.length === 1 ? 'check needs' : 'checks need'} rework and a passing re-inspection`,
    ),
    failures,
  };
}

/** Existing project-wide and single milestone read used by office billing screens. */
export async function qualityGate(db: DbOrTx, projectId: string, milestone?: string | null): Promise<QualityGate> {
  const gate = await loadQualityGate(db, projectId, milestone ? [normalizeMilestone(milestone)] : undefined);
  return { ...gate, milestone: milestone ?? null };
}

/** Failed inspections that concern a work order's named stages (see `concerning`). */
export async function qualityGateForWorkOrder(db: DbOrTx, wo: WorkOrderScope, milestones: readonly string[]): Promise<QualityGate> {
  const keys = [...new Set(milestones.map(normalizeMilestone).filter(Boolean))];
  if (keys.length === 0) return { projectId: wo.projectId, milestone: null, blocked: false, reasons: [], failures: [] };
  return loadQualityGate(db, wo.projectId, keys, await concerning(db, wo, keys));
}

/**
 * 409 QA_GATE_BLOCKED when a failed inspection that concerns this work order holds one of
 * the named stages. RA bill approval names the stages marked done (the work it pays for);
 * marking a stage done names that stage.
 */
export async function assertWorkOrderQuality(db: Tx, wo: WorkOrderScope, milestones: readonly string[]): Promise<void> {
  if (milestones.length === 0) return;
  await lockQualityProject(db, wo.projectId);
  const gate = await qualityGateForWorkOrder(db, wo, milestones);
  if (gate.blocked) {
    const failed = new Set(gate.failures.map((f) => normalizeMilestone(f.milestone ?? '')));
    const held = [...new Set(milestones.filter((m) => failed.has(normalizeMilestone(m))))];
    throw new DomainError('QA_GATE_BLOCKED', 409, 'Work on ' + held.map((name) => '"' + name + '"').join(', ') + ' is held by quality. ' + gate.reasons.join('; '));
  }
  // Stages the project ticked as needing a passed inspection (Pass 7): a pass of this
  // contractor's work, or of the whole site, must be signed off first.
  const keys = [...new Set(milestones.map(normalizeMilestone).filter(Boolean))];
  const missing = await requiredStagesWithoutPass(db, wo.projectId, keys, await concerning(db, wo, keys));
  if (missing.length) throw new DomainError('QA_PASS_REQUIRED', 409, ERROR_MESSAGES.QA_PASS_REQUIRED(missing.join(', ')));
}

/** 409 QA_GATE_BLOCKED when a failed inspection holds the milestone (used by the sales invoice approval). */
export async function assertQualityGate(db: Tx, projectId: string, milestone: string | null | undefined): Promise<void> {
  if (!milestone) return;
  await lockQualityProject(db, projectId);
  const gate = await qualityGate(db, projectId, milestone);
  if (gate.blocked) {
    throw new DomainError('QA_GATE_BLOCKED', 409, `Milestone "${milestone}" is held by quality: ${gate.reasons.join('; ')}`);
  }
}

/** GET /api/quality/gate?projectId=&milestone= → {blocked, reasons, failures} for billing flows (office roles). */
export async function qualityGateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/quality/gate', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const q = gateQuery.parse(req.query);
    return qualityGate(app.db, q.projectId, q.milestone);
  });

  /** Milestones named on a project's inspections, for the invoice form's suggestions. */
  app.get('/api/quality/milestones', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const q = z.object({ projectId: z.string().uuid() }).parse(req.query);
    const rows = await app.db
      .selectDistinct({ milestone: qaInspections.milestone, key: qaInspections.milestoneKey })
      .from(qaInspections)
      .where(and(eq(qaInspections.projectId, q.projectId), inArray(qaInspections.status, ['submitted', 'posted'])));
    const out = new Map<string, string>();
    for (const r of rows) if (r.key && r.milestone && !out.has(r.key)) out.set(r.key, r.milestone);
    const list = [];
    for (const m of out.values()) {
      const g = await qualityGate(app.db, q.projectId, m);
      list.push({ milestone: m, blocked: g.blocked });
    }
    return list.sort((a, b) => a.milestone.localeCompare(b.milestone));
  });
}
