import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import {
  advanceTaxDue,
  type AdvanceTaxEstimate,
  COMPLIANCE_KIND_SHORT,
  ownDateDoneSchema,
  ownDateSchema,
  FILING_KINDS,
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
import { complianceFilings, complianceOwnDates } from '../db/schema/compliance.js';
import { users } from '../db/schema/identity.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { registerEscalationSource } from './escalations.js';
import { dateText } from './text.js';
import { certificateState, makeCertificates, tdsCertificateRoutes } from './tdsCertificates.js';

type FilingKind = (typeof FILING_KINDS)[number];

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
  /** Pass 11, 4.10: a month before the upgrade, tracked from a registration date, with no filing recorded yet. */
  notRecorded?: true;
  filed: { filedOn: string; reference: string; filedByName: string | null } | null;
  /** Pass 10, 4.6: for the quarter's TDS certificates, how many are listed and still to give. */
  certificates?: { total: number; open: number; statementFiled: boolean };
  /** Pass 10, 4.7: advance tax due by this instalment (cumulative), from the CA's estimate; null with a note when there is none. */
  amountPaise?: number | null;
}

/** Pass 9, 4.5: GST filing monthly or quarterly (QRMP), with the quarterly days from Settings. */
export async function dueOptions(db: DbOrTx): Promise<DueOptions> {
  const frequency = (await getSetting<GstFilingFrequency>(db, 'gst.filing_frequency').catch(() => 'monthly' as const)) ?? 'monthly';
  const qrmpDays = (await getSetting<QrmpDays | null>(db, 'gst.qrmp_days').catch(() => null)) ?? { gstr1: null, gstr3b: null };
  return { frequency, qrmpDays };
}

/** Pass 11, 4.10: the first month tracked for each kind of return (each a YYYY-MM). */
export interface TrackingStarts {
  gst: string;
  tds: string;
  other: string;
}
const GST_KINDS: ReadonlySet<string> = new Set(['gstr1', 'gstr3b', 'iff']);
const TDS_KINDS: ReadonlySet<string> = new Set(['tds_deposit', 'tds_return', 'tds_certificate']);
const startOfKind = (s: TrackingStarts, kind: string) => (GST_KINDS.has(kind) ? s.gst : TDS_KINDS.has(kind) ? s.tds : s.other);

/**
 * Pass 11, 4.10 (research A4): GST kinds start at the earlier of `compliance.start_period` and the
 * month of `company.gst_registered_on`; TDS kinds the same with `company.tan_allotted_on`; other kinds
 * at `compliance.start_period`. A missing setting leaves the start as it was. CA to confirm.
 */
export async function trackingStarts(db: DbOrTx, today: string): Promise<TrackingStarts> {
  const other = await startPeriod(db, today);
  const monthOf = async (key: string) => ((await getSetting<string | null>(db, key).catch(() => null)) ?? null)?.slice(0, 7) ?? null;
  const earlier = (m: string | null) => (m && m < other ? m : other);
  return { gst: earlier(await monthOf('company.gst_registered_on')), tds: earlier(await monthOf('company.tan_allotted_on')), other };
}
const earliest = (s: TrackingStarts) => [s.gst, s.tds, s.other].sort()[0]!;

/**
 * Due items of the months `from`–`to` (and the quarters that end in them), each with its filing record if one exists.
 * Pass 11, 4.10: with `starts`, each item is kept from its own kind's start, and an unfiled month before the
 * upgrade month reads "not recorded", with no amount.
 */
export async function complianceDue(db: DbOrTx, from: string, to: string, starts?: TrackingStarts): Promise<DueWithFiling[]> {
  const opts = await dueOptions(db);
  const tagged = monthsBetween(from, to).flatMap((m) => dueDates(m, opts).map((i) => ({ item: i, month: m })));
  const kept = starts ? tagged.filter(({ item, month }) => month >= startOfKind(starts, item.kind)) : tagged;
  const before = new Set(starts ? kept.filter(({ month }) => month < starts.other).map(({ item }) => `${item.kind}:${item.period}`) : []);
  const items = kept.map(({ item }) => item);
  const periods = [...new Set(items.map((i) => i.period))];
  const filings = periods.length
    ? await db
        .select({ kind: complianceFilings.kind, period: complianceFilings.period, filedOn: complianceFilings.filedOn, reference: complianceFilings.reference, filedByName: users.name })
        .from(complianceFilings)
        .leftJoin(users, eq(users.id, complianceFilings.filedBy))
        .where(inArray(complianceFilings.period, periods))
    : [];
  const byKey = new Map(filings.map((f) => [`${f.kind}:${f.period}`, f]));
  const out: DueWithFiling[] = [];
  let estimate: { value: AdvanceTaxEstimate } | undefined;
  for (const i of items) {
    if (i.kind === 'tds_certificate') {
      // Pass 10, 4.6: done once the statement is filed and every certificate is given.
      const { doneOn, ...certificates } = await certificateState(db, i.period);
      out.push({ ...i, certificates, filed: doneOn ? { filedOn: doneOn, reference: `${certificates.total} ${certificates.total === 1 ? 'certificate' : 'certificates'} given`, filedByName: null } : null });
      continue;
    }
    const f = byKey.get(`${i.kind}:${i.period}`);
    const filed = f ? { filedOn: f.filedOn, reference: f.reference, filedByName: f.filedByName } : null;
    if (i.kind === 'advance_tax') {
      // Pass 10, 4.7: the cumulative share of the CA's yearly estimate; the app works out no tax.
      estimate ??= { value: await getSetting<AdvanceTaxEstimate>(db, 'tax.advance_tax_estimate').catch(() => null) };
      out.push({ ...i, ...advanceTaxDue(i.period, estimate.value), filed });
      continue;
    }
    out.push({ ...i, filed });
  }
  return before.size ? out.map((i) => (!i.filed && before.has(`${i.kind}:${i.period}`) ? { ...i, notRecorded: true as const, ...(i.amountPaise !== undefined ? { amountPaise: null } : {}) } : i)) : out;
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
    // Pass 11, 4.10: from the earliest start, each kind from its own.
    const starts = await trackingStarts(db, today);
    const items = await complianceDue(db, earliest(starts), today.slice(0, 7), starts);
    // A quarterly return whose day is not entered yet has no date to count from (the due list asks for it).
    return items
      // Pass 10, 4.7: advance tax escalates only once the CA's estimate gives an amount to pay.
      .filter((i): i is DueWithFiling & { dueOn: string } => !i.filed && i.dueOn !== null && plusDays(i.dueOn, -WARN_DAYS) <= today && (i.kind !== 'advance_tax' || i.amountPaise != null))
      .map((i) => ({
        entityType: 'compliance_due',
        entityId: `${i.kind}:${i.period}`,
        title: i.kind === 'tds_certificate'
          ? `${COMPLIANCE_KIND_SHORT[i.kind]} for ${periodText(i.period)} due ${dateText(i.dueOn)}, ${i.certificates?.statementFiled ? `${i.certificates.open} not given` : 'statement not marked filed'}`
          : `${COMPLIANCE_KIND_SHORT[i.kind]} for ${periodText(i.period)} due ${dateText(i.dueOn)}, not marked ${i.kind === 'advance_tax' ? 'paid' : 'filed'}`,
        link: i.kind === 'tds_certificate' ? `/escalations/tds-certificates?quarter=${i.period}` : '/escalations#due-dates',
        projectId: null,
        since: new Date(Date.parse(`${plusDays(i.dueOn, -WARN_DAYS)}T00:00:00+05:30`)),
      }))
      .concat(await ownDatesDue(db, today));
  },
});

/** Pass 10, 4.7: the firm's own dates not marked done, from the day after the date, like any statutory due. */
async function ownDatesDue(db: DbOrTx, today: string) {
  const rows = await db.select().from(complianceOwnDates).where(and(isNull(complianceOwnDates.doneOn), lt(complianceOwnDates.dueOn, today)));
  return rows.map((d) => ({
    entityType: 'compliance_own_date',
    entityId: d.id,
    title: `${d.title} due ${dateText(d.dueOn)}, not marked done`,
    link: '/escalations#own-dates',
    projectId: null,
    since: new Date(Date.parse(`${plusDays(d.dueOn, 1)}T00:00:00+05:30`)),
  }));
}

const dueQuery = z.object({ from: monthSchema, to: monthSchema }).strict().refine((q) => q.from <= q.to, { message: 'From must be before to', path: ['to'] });

/** Months back that the tracked list keeps filed items for; an unfiled item stays until it is filed. */
const RECENT_MONTHS = 3;
const monthsBack = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) - n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

/**
 * Pass 11, 4.10: the due list as tracked, up to last month: from the earliest start, each kind from its
 * own, keeping the last three months and anything still not filed.
 */
export async function trackedDue(db: DbOrTx, today: string): Promise<DueWithFiling[]> {
  const starts = await trackingStarts(db, today);
  const to = monthsBack(today.slice(0, 7), 1);
  const from = earliest(starts);
  if (from > to) return [];
  const recent = monthsBack(today.slice(0, 7), RECENT_MONTHS);
  const items = await complianceDue(db, from, to, starts);
  const monthOfPeriod = (p: string) => {
    const q = /^(\d{4})-Q([1-4])$/.exec(p);
    if (!q) return p;
    const fy = Number(q[1]);
    return { '1': `${fy}-06`, '2': `${fy}-09`, '3': `${fy}-12`, '4': `${fy + 1}-03` }[q[2] as '1']!;
  };
  return items.filter((i) => !i.filed || monthOfPeriod(i.period) >= recent);
}

export async function statutoryDueRoutes(app: FastifyInstance): Promise<void> {
  await app.register(tdsCertificateRoutes);
  app.get('/api/compliance/due', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    // Pass 11, 4.10: with no months asked for, the list as tracked from the registration dates.
    const raw = (req.query ?? {}) as Record<string, unknown>;
    if (raw.from === undefined && raw.to === undefined) return trackedDue(app.db, todayIst());
    const q = dueQuery.parse(req.query);
    return complianceDue(app.db, q.from, q.to);
  });

  /** Marks a return filed or a deposit made (accountant or owner); 409 ALREADY_FILED on a repeat. */
  app.post('/api/compliance/filings', { preHandler: [app.authenticate, requirePermission('gst.manage')] }, async (req, reply) => {
    // Pass 10, 4.6: certificates are marked given one by one, never as one filing.
    if ((req.body as { kind?: unknown } | null)?.kind === 'tds_certificate') throw new DomainError('CERTIFICATES_MARKED_EACH', 422, ERROR_MESSAGES.CERTIFICATES_MARKED_EACH);
    const body = complianceFilingSchema.parse(req.body);
    if (body.filedOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.FILED_IN_FUTURE);
    try {
      const row = await app.db.transaction(async (tx) => {
        const [r] = await tx.insert(complianceFilings).values({ ...body, kind: body.kind as FilingKind, filedBy: req.user.id }).returning();
        // Pass 10, 4.6: the quarter's statement lists the certificates to give, in the same transaction.
        if (body.kind === 'tds_return') await makeCertificates(tx, body.period);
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
  const filingParams = z.object({ kind: z.enum(FILING_KINDS), period: filingPeriodSchema });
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

  // Pass 10, 4.7: the firm's own dates (the audit, the income-tax return, the GST annual return).
  const ownDateFields = {
    id: complianceOwnDates.id, title: complianceOwnDates.title, dueOn: complianceOwnDates.dueOn, note: complianceOwnDates.note,
    doneOn: complianceOwnDates.doneOn, doneNote: complianceOwnDates.doneNote, doneByName: users.name,
  };
  app.get('/api/compliance/own-dates', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return app.db.select(ownDateFields).from(complianceOwnDates).leftJoin(users, eq(users.id, complianceOwnDates.doneBy)).orderBy(asc(complianceOwnDates.dueOn), asc(complianceOwnDates.title));
  });
  app.post('/api/compliance/own-dates', { preHandler: [app.authenticate, requirePermission('gst.manage')] }, async (req, reply) => {
    const body = ownDateSchema.parse(req.body);
    const row = await app.db.transaction(async (tx) => {
      const [r] = await tx.insert(complianceOwnDates).values({ title: body.title, dueOn: body.dueOn, note: body.note ?? null, createdBy: req.user.id }).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'compliance_own_dates', entityId: r!.id, after: r });
      return r!;
    });
    return reply.status(201).send(row);
  });
  app.post('/api/compliance/own-dates/:id/done', { preHandler: [app.authenticate, requirePermission('gst.manage')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = ownDateDoneSchema.parse(req.body);
    const note = body.note?.trim() ?? '';
    if (note.length < 3) throw new DomainError('OWN_DATE_NEEDS_NOTE', 422, ERROR_MESSAGES.OWN_DATE_NEEDS_NOTE);
    if (body.doneOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.DATE_IN_FUTURE);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(complianceOwnDates).where(eq(complianceOwnDates.id, id)).for('update');
      if (!before) throw new DomainError('NOT_FOUND', 404, 'Date not found');
      if (before.doneOn) throw new DomainError('ALREADY_DONE', 409, ERROR_MESSAGES.OWN_DATE_ALREADY_DONE);
      const [after] = await tx.update(complianceOwnDates).set({ doneOn: body.doneOn, doneNote: note, doneBy: req.user.id }).where(eq(complianceOwnDates.id, id)).returning();
      await writeAudit(tx, { ...auditContext(req), action: 'done', entity: 'compliance_own_dates', entityId: id, before, after });
      return after!;
    });
  });

  app.get('/api/compliance/filings', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async () =>
    app.db.select().from(complianceFilings).orderBy(asc(complianceFilings.period), asc(complianceFilings.kind)),
  );
}
