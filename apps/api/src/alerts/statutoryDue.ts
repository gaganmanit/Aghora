import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  COMPLIANCE_KIND_SHORT,
  COMPLIANCE_KINDS,
  filingPeriodSchema,
  periodLabel,
  type DueOptions,
  type GstFilingFrequency,
  type QrmpDays,
  complianceFilingCorrectSchema,
  complianceFilingRemoveSchema,
  complianceFilingSchema,
  dueDates,
  ERROR_MESSAGES,
  monthSchema,
  monthsBetween,
  type DueItem,
} from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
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
export const periodText = periodLabel;

export interface DueWithFiling extends DueItem {
  filed: { filedOn: string; reference: string; filedByName: string | null } | null;
}

/** Pass 9, 4.5: GST filing monthly or quarterly (QRMP), with the quarterly days from Settings. */
export async function dueOptions(db: DbOrTx): Promise<DueOptions> {
  const frequency = (await getSetting<GstFilingFrequency>(db, 'gst.filing_frequency').catch(() => 'monthly' as const)) ?? 'monthly';
  const qrmpDays = (await getSetting<QrmpDays | null>(db, 'gst.qrmp_days').catch(() => null)) ?? { gstr1: null, gstr3b: null };
  return { frequency, qrmpDays };
}

/** Due items of the months `from`–`to` (and the quarters that end in them), each with its filing record if one exists. */
export async function complianceDue(db: DbOrTx, from: string, to: string): Promise<DueWithFiling[]> {
  const opts = await dueOptions(db);
  const items = monthsBetween(from, to).flatMap((m) => dueDates(m, opts));
  const periods = [...new Set(items.map((i) => i.period))];
  const filings = periods.length
    ? await db
        .select({ kind: complianceFilings.kind, period: complianceFilings.period, filedOn: complianceFilings.filedOn, reference: complianceFilings.reference, filedByName: users.name })
        .from(complianceFilings)
        .leftJoin(users, eq(users.id, complianceFilings.filedBy))
        .where(inArray(complianceFilings.period, periods))
    : [];
  const byKey = new Map(filings.map((f) => [`${f.kind}:${f.period}`, f]));
  return items.map((i) => {
    const f = byKey.get(`${i.kind}:${i.period}`);
    return { ...i, filed: f ? { filedOn: f.filedOn, reference: f.reference, filedByName: f.filedByName } : null };
  });
}

/**
 * The first month to track: the setting `compliance.start_period` (Settings, owner). Review I-4:
 * migration 0074 sets it to the month of the deploy, and an empty setting means the current month,
 * so the first run never raises a ticket for every month since the first journal.
 */
async function startPeriod(db: DbOrTx, today: string): Promise<string> {
  const set = await getSetting<string | null>(db, 'compliance.start_period').catch(() => null);
  return set || today.slice(0, 7);
}

registerEscalationSource('statutory_due', {
  label: 'Return or deposit due',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const from = await startPeriod(db, today);
    const items = await complianceDue(db, from, today.slice(0, 7));
    // A quarterly return whose day is not entered yet has no date to count from (the due list asks for it).
    return items
      .filter((i): i is DueWithFiling & { dueOn: string } => !i.filed && i.dueOn !== null && plusDays(i.dueOn, -WARN_DAYS) <= today)
      .map((i) => ({
        entityType: 'compliance_due',
        entityId: `${i.kind}:${i.period}`,
        title: `${COMPLIANCE_KIND_SHORT[i.kind]} for ${periodText(i.period)} due ${dateText(i.dueOn)}, not marked filed`,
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

  const owner = [app.authenticate, requireRole('owner')];
  const filingParams = z.object({ kind: z.enum(COMPLIANCE_KINDS), period: filingPeriodSchema });
  const filingKey = (p: z.infer<typeof filingParams>) => and(eq(complianceFilings.kind, p.kind), eq(complianceFilings.period, p.period));

  /** The owner corrects a wrong ARN, challan or date; the reason and the old row go to the audit log (review M-14). */
  app.patch('/api/compliance/filings/:kind/:period', { preHandler: owner }, async (req) => {
    const p = filingParams.parse(req.params);
    const body = complianceFilingCorrectSchema.parse(req.body);
    if (body.filedOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.FILED_IN_FUTURE);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(complianceFilings).where(filingKey(p)).for('update');
      if (!before) throw new DomainError('NOT_FOUND', 404, ERROR_MESSAGES.FILING_NOT_FOUND);
      const [r] = await tx.update(complianceFilings).set({ filedOn: body.filedOn, reference: body.reference }).where(filingKey(p)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'correct', entity: 'compliance_filings', entityId: `${p.kind}:${p.period}`, before, after: { ...r, reason: body.reason } });
      return r!;
    });
  });

  /** The owner removes a filing marked by mistake, so the item is due again and can be marked afresh (review M-14). */
  app.post('/api/compliance/filings/:kind/:period/remove', { preHandler: owner }, async (req) => {
    const p = filingParams.parse(req.params);
    const body = complianceFilingRemoveSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.delete(complianceFilings).where(filingKey(p)).returning();
      if (!before) throw new DomainError('NOT_FOUND', 404, ERROR_MESSAGES.FILING_NOT_FOUND);
      await writeAudit(tx, { ...auditContext(req), action: 'remove', entity: 'compliance_filings', entityId: `${p.kind}:${p.period}`, before, after: { reason: body.reason } });
      return { ok: true };
    });
  });

  app.get('/api/compliance/filings', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async () =>
    app.db.select().from(complianceFilings).orderBy(asc(complianceFilings.period), asc(complianceFilings.kind)),
  );
}
