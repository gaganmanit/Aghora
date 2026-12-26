import type { FastifyInstance } from 'fastify';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { can, ERROR_MESSAGES, gstOn, normalizeMilestone, stageSiteLinkSchema } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import { salesInvoices } from '../db/schema/bills.js';
import type { DbOrTx } from '../db/client.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, bookingStages } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { stageBeforeErpSql } from './beforeErp.js';
import { siteEvidence, type SiteDone } from './bookings.js';
import { isAdvanceStage, worksEvidence, type WorksStage } from '../works/stages.js';
import { actorAndAudit, notFound, officeOnly } from './common.js';

/**
 * Pass 9, 2.3 (research B1): each client stage may name the site milestones that finish it, and
 * the stages done on site that nobody has demanded yet are listed (Receivables, Ready to demand),
 * escalated, and read by Group 4's dashboard design 9 through `readyToDemand`.
 */

export interface SiteMilestone {
  name: string;
  /** When the site recorded it done (the earliest record), or null. */
  doneOn: string | null;
}

/**
 * The milestone names of a project a stage can be linked to: the milestones of its issued work
 * orders and the milestone keys of its inspections, once each (by normalised name), with the
 * date the site recorded each done.
 */
export async function siteMilestones(db: DbOrTx, projectId: string): Promise<SiteMilestone[]> {
  const rows = await db.execute<{ name: string }>(sql`
    select m.name from work_order_milestones m join work_orders wo on wo.id = m.work_order_id
    where wo.project_id = ${projectId} and wo.status = 'posted'
    union all
    select q.milestone_key from qa_inspections q
    where q.project_id = ${projectId} and q.status <> 'cancelled' and q.milestone_key is not null`);
  const done = await siteEvidence(db, projectId);
  const seen = new Map<string, SiteMilestone>();
  for (const r of rows.rows) {
    const key = normalizeMilestone(r.name);
    if (!seen.has(key)) seen.set(key, { name: r.name.trim().replace(/\s+/g, ' '), doneOn: done(r.name)?.date ?? null });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface ReadyToDemandRow {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientPartyId: string;
  clientName: string;
  stageId: string;
  lineNo: number;
  stageName: string;
  /** The stage's part of the agreement value, before GST, and its GST. */
  amountPaise: number;
  gstPaise: number;
  /** When the site evidence was complete (the latest linked milestone, or the name match). */
  siteDoneOn: string;
  siteMilestones: string[] | null;
}

/**
 * Stages of live bookings whose site evidence is complete and that have no live demand (none, or
 * only a cancelled invoice), oldest site date first; none of a works booking whose final account is
 * signed (re-review N-1). Office data: it names money.
 */
export async function readyToDemand(db: DbOrTx, opts: { projectId?: string } = {}): Promise<ReadyToDemandRow[]> {
  const rows = await db
    .select({
      bookingId: bookings.id,
      bookingNo: bookings.bookingNo,
      projectId: bookings.projectId,
      projectCode: projects.code,
      clientPartyId: bookings.clientPartyId,
      clientName: parties.name,
      gstBps: bookings.gstBps,
      stageId: bookingStages.id,
      lineNo: bookingStages.lineNo,
      stageName: bookingStages.name,
      amountPaise: bookingStages.amountPaise,
      siteMilestones: bookingStages.siteMilestones,
      worksTrigger: bookingStages.worksTrigger,
      billingMode: bookings.billingMode,
      works: sql<boolean>`exists (select 1 from quotations q where q.id = ${bookings.quotationId} and q.kind = 'works')`,
    })
    .from(bookingStages)
    .innerJoin(bookings, eq(bookings.id, bookingStages.bookingId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
    .where(and(
      ne(bookings.stage, 'cancelled'),
      sql`(${bookingStages.salesInvoiceId} is null or ${salesInvoices.status} = 'cancelled')`,
      // Pass 11, 2.3: a stage demanded before the ERP is not demanded again.
      sql`not ${stageBeforeErpSql(bookingStages.id)}`,
      // Re-review N-1: a signed works final account bills the rest of the job; its stages are not demanded.
      sql`not exists (select 1 from works_final_accounts fa where fa.booking_id = ${bookings.id} and fa.status = 'signed')`,
      opts.projectId ? eq(bookings.projectId, opts.projectId) : undefined,
    ))
    .orderBy(asc(bookings.bookingNo), asc(bookingStages.lineNo));
  const evidence = new Map<string, (stage: WorksStage) => SiteDone>();
  const out: ReadyToDemandRow[] = [];
  for (const r of rows) {
    // Pass 12, 2.1: a works booking billed by measurement demands only its advance stages; the rest is running bills.
    if (r.works && r.billingMode === 'measurement' && !isAdvanceStage(r)) continue;
    // A works booking's stages are read by their triggers, per booking; any other by the project's names.
    const key = r.works ? `booking:${r.bookingId}` : `project:${r.projectId}`;
    if (!evidence.has(key)) evidence.set(key, r.works ? await worksEvidence(db, r.bookingId) : await siteEvidence(db, r.projectId));
    const done = evidence.get(key)!({ name: r.stageName, siteMilestones: r.siteMilestones, worksTrigger: r.worksTrigger });
    if (!done) continue;
    const { gstBps, worksTrigger: _t, billingMode: _m, works: _w, ...row } = r;
    out.push({ ...row, gstPaise: gstOn(r.amountPaise, gstBps).gstPaise, siteDoneOn: done.date });
  }
  return out.sort((a, b) => a.siteDoneOn.localeCompare(b.siteDoneOn) || a.bookingNo.localeCompare(b.bookingNo) || a.lineNo - b.lineNo);
}

/**
 * "Stage done, not demanded": each stage of `readyToDemand`, timed from the start of its site
 * date (IST); the rule's first level is 3 days. It names money, so it carries no project and
 * supervisors never see it. Raising the demand takes it off the list, which resolves it.
 */
registerEscalationSource('demand_not_raised', {
  label: 'Stage done, not demanded',
  async list(db) {
    return (await readyToDemand(db)).map((r) => ({
      entityType: 'booking_stage',
      entityId: r.stageId,
      title: `Stage done, not demanded: ${r.clientName}, ${r.stageName} stage of ${r.bookingNo}, done on site ${dateText(r.siteDoneOn)}`,
      link: `/bookings/${r.bookingId}`,
      projectId: null,
      since: new Date(Date.parse(`${r.siteDoneOn}T00:00:00+05:30`)),
    }));
  },
});

const projectParams = z.object({ id: z.string().uuid() });
const stageParams = z.object({ id: z.string().uuid(), stageId: z.string().uuid() });
const readyQuery = z.object({ projectId: z.string().uuid().optional() });

export async function readyToDemandRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);

  app.get('/api/projects/:id/site-milestones', { preHandler: readers }, async (req) => {
    const { id } = projectParams.parse(req.params);
    const [p] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!p) throw notFound('Project');
    return siteMilestones(app.db, id);
  });

  app.get('/api/sales/ready-to-demand', { preHandler: readers }, async (req) => readyToDemand(app.db, readyQuery.parse(req.query)));

  /** Done when: the stage's milestones (bills.create or crm.manage), or null for the name match. */
  app.put('/api/bookings/:id/stages/:stageId/site-link', {
    preHandler: [app.authenticate, async (req) => {
      if (!can(req.user.role, 'bills.create') && !can(req.user.role, 'crm.manage')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    }],
  }, async (req) => {
    const { id, stageId } = stageParams.parse(req.params);
    const { siteMilestones: picked } = stageSiteLinkSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [b] = await tx.select({ projectId: bookings.projectId }).from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b) throw notFound('Booking');
      const [s] = await tx.select().from(bookingStages).where(and(eq(bookingStages.id, stageId), eq(bookingStages.bookingId, id))).for('update');
      if (!s) throw notFound('Stage');
      let names: string[] | null = null;
      if (picked) {
        const known = new Map((await siteMilestones(tx, b.projectId)).map((m) => [normalizeMilestone(m.name), m.name]));
        names = [];
        for (const p of picked) {
          const name = known.get(normalizeMilestone(p));
          if (!name) throw new DomainError('SITE_MILESTONE_UNKNOWN', 422, ERROR_MESSAGES.SITE_MILESTONE_UNKNOWN);
          if (!names.includes(name)) names.push(name);
        }
      }
      await tx.update(bookingStages).set({ siteMilestones: names }).where(eq(bookingStages.id, stageId));
      await writeAudit(tx, { actor, ...audit, action: 'site_link', entity: 'booking_stages', entityId: stageId, before: { siteMilestones: s.siteMilestones }, after: { siteMilestones: names } });
      return { stageId, siteMilestones: names };
    });
  });
}
