import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeMilestone, QA_STAGE_LABEL } from '@aghora/shared';
import { requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { qaInspectionItems, qaInspections } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';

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

export async function qualityGate(db: DbOrTx, projectId: string, milestone?: string | null): Promise<QualityGate> {
  const key = milestone ? normalizeMilestone(milestone) : null;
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
        key ? eq(qaInspections.milestoneKey, key) : undefined,
      ),
    )
    .orderBy(asc(qaInspections.inspectionDate));
  const failures = [];
  for (const r of rows) {
    const failed = await db
      .select({ text: qaInspectionItems.text })
      .from(qaInspectionItems)
      .where(and(eq(qaInspectionItems.inspectionId, r.id), eq(qaInspectionItems.result, 'fail')))
      .orderBy(asc(qaInspectionItems.lineNo));
    failures.push({ inspectionId: r.id, ...r, failedChecks: failed.map((f) => f.text) });
  }
  return {
    projectId,
    milestone: milestone ?? null,
    blocked: failures.length > 0,
    reasons: failures.map(
      (f) => `${f.docNo ?? 'Inspection'} (${QA_STAGE_LABEL[f.stage]}, ${f.location}) failed on ${dayMonthYear(f.inspectionDate)}${f.status === 'submitted' ? ', awaiting sign-off' : ''}: ${f.failedChecks.length} ${f.failedChecks.length === 1 ? 'check' : 'checks'} need rework and a passing re-inspection`,
    ),
    failures,
  };
}

/** 409 QA_GATE_BLOCKED when a failed inspection holds the milestone (used by the sales invoice approval). */
export async function assertQualityGate(db: DbOrTx, projectId: string, milestone: string | null | undefined): Promise<void> {
  if (!milestone) return;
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
