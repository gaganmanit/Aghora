import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, lte, min } from 'drizzle-orm';
import { z } from 'zod';
import {
  COMPLIANCE_KIND_LABEL,
  complianceFilingSchema,
  dueDates,
  ERROR_MESSAGES,
  monthSchema,
  monthsBetween,
  type ComplianceKind,
  type DueItem,
} from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries } from '../db/schema/accounting.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { users } from '../db/schema/identity.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { registerEscalationSource } from './escalations.js';
import { dateText } from './text.js';

/**
 * Pass 8, 4.6 (research D2): monthly GSTR-1, GSTR-3B and TDS deposit due dates, and the record that
 * each was filed (date and ARN or challan). The system does not file anything: the accountant marks
 * a return filed after filing it on the portal. Money and tax: never a supervisor's.
 */

/** Days before a due date that an unfiled item starts to escalate. */
const WARN_DAYS = 3;
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const periodText = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

export interface DueWithFiling extends DueItem {
  filed: { filedOn: string; reference: string; filedByName: string | null } | null;
}

/** Due items of the months `from`–`to`, each with its filing record if one exists. */
export async function complianceDue(db: DbOrTx, from: string, to: string): Promise<DueWithFiling[]> {
  const items = monthsBetween(from, to).flatMap(dueDates);
  const filings = await db
    .select({ kind: complianceFilings.kind, period: complianceFilings.period, filedOn: complianceFilings.filedOn, reference: complianceFilings.reference, filedByName: users.name })
    .from(complianceFilings)
    .leftJoin(users, eq(users.id, complianceFilings.filedBy))
    .where(and(gte(complianceFilings.period, from), lte(complianceFilings.period, to)));
  const byKey = new Map(filings.map((f) => [`${f.kind}:${f.period}`, f]));
  return items.map((i) => {
    const f = byKey.get(`${i.kind}:${i.period}`);
    return { ...i, filed: f ? { filedOn: f.filedOn, reference: f.reference, filedByName: f.filedByName } : null };
  });
}

/** The first month to track: the setting `compliance.start_period`, else the month of the first posted journal. */
async function startPeriod(db: DbOrTx): Promise<string | null> {
  const set = await getSetting<string | null>(db, 'compliance.start_period').catch(() => null);
  if (set) return set;
  const [first] = await db.select({ date: min(journalEntries.date) }).from(journalEntries);
  return first?.date ? first.date.slice(0, 7) : null;
}

registerEscalationSource('statutory_due', {
  label: 'Return or deposit due',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const from = await startPeriod(db);
    if (!from) return [];
    const items = await complianceDue(db, from, today.slice(0, 7));
    return items
      .filter((i) => !i.filed && plusDays(i.dueOn, -WARN_DAYS) <= today)
      .map((i) => ({
        entityType: 'compliance_due',
        entityId: `${i.kind}:${i.period}`,
        title: `${COMPLIANCE_KIND_LABEL[i.kind as ComplianceKind]} for ${periodText(i.period)} due ${dateText(i.dueOn)}, not marked filed`,
        link: '/escalations#due-dates',
        projectId: null,
        since: new Date(Date.parse(`${plusDays(i.dueOn, -WARN_DAYS)}T00:00:00+05:30`)),
      }));
  },
});

const dueQuery = z.object({ from: monthSchema, to: monthSchema }).strict().refine((q) => q.from <= q.to, { message: 'From must be before to', path: ['to'] });

export async function statutoryDueRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/compliance/due', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req, reply) => {
    const q = dueQuery.parse(req.query);
    reply.header('cache-control', 'no-store');
    return complianceDue(app.db, q.from, q.to);
  });

  /** Marks a return filed or a deposit made (accountant or owner); 409 ALREADY_FILED on a repeat. */
  app.post('/api/compliance/filings', { preHandler: [app.authenticate, requirePermission('gst.manage')] }, async (req, reply) => {
    const body = complianceFilingSchema.parse(req.body);
    if (body.filedOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.FILED_IN_FUTURE);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [r] = await tx.insert(complianceFilings).values({ ...body, filedBy: req.user.id }).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'compliance_filings', entityId: `${body.kind}:${body.period}`, after: r });
        return r!;
      });
      return reply.status(201).send(row);
    } catch (err) {
      if (isUniqueViolation(err, 'compliance_filings_pk')) throw new DomainError('ALREADY_FILED', 409, ERROR_MESSAGES.ALREADY_FILED);
      throw err;
    }
  });

  app.get('/api/compliance/filings', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async () =>
    app.db.select().from(complianceFilings).orderBy(asc(complianceFilings.period), asc(complianceFilings.kind)),
  );
}
