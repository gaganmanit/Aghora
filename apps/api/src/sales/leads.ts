import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aliasedTable, and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  activityCreateSchema,
  can,
  followUpCreateSchema,
  followUpDoneSchema,
  fyOf,
  LEAD_PREFIX,
  LEAD_SOURCE_LABEL,
  LEAD_STAGE_LABEL,
  LOST_REASON_LABEL,
  ERROR_MESSAGES,
  LEAD_STAGES,
  leadCreateSchema,
  leadPatchSchema,
  leadStageSchema,
  OPEN_LEAD_STAGES,
  SALE_PATHS,
  type ActivityKind,
  type FollowUpCreate,
  type LeadCreate,
  type LeadStage,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import { attachmentsOf, registerDocType, todayIst, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, channelPartners, leadActivities, leadFollowUps, leads, quotations, quotationTiers } from '../db/schema/sales.js';
import { DomainError, conflict } from '../errors.js';
import { actorAndAudit, areaOut, notFound, officeOnly, type AuditInfo } from './common.js';
import { nextRevision, ifMatchRevision, revisionChanged } from '../db/revision.js';

// Previous clients send neither header. New clients pin both values when a form opens.

function checkLeadWrite(req: FastifyRequest, current?: Date) {
  const operator = req.headers['x-expected-operator-id'];
  const revision = req.headers['if-match'];
  if (operator === undefined && revision === undefined) return;
  const expectedActor = z.string().uuid().parse(operator);
  if (expectedActor.toLowerCase() !== req.user.id) {
    throw conflict('LEAD_OPERATOR_CHANGED');
  }
  if (!current) {
    z.undefined().parse(revision);
    return;
  }
  if (revisionChanged(ifMatchRevision.parse(revision), current)) {
    throw conflict('LEAD_CHANGED');
  }
}

/** Existing CRM writes take the lead first, then retain current authority before task locks or effects. */
async function currentCrmActor(tx: Tx, opening: Actor): Promise<Actor> {
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, opening.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (!can(current.role, 'crm.manage')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to change CRM records.');
  return { id: opening.id, role: current.role };
}

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ stage: z.enum(LEAD_STAGES).optional(), path: z.enum(SALE_PATHS).optional() });
const followUpQuery = z.object({
  view: z.enum(['overdue', 'today', 'upcoming', 'open', 'done']).default('open'),
  leadId: z.string().uuid().optional(),
});

/** Appends to a lead's activity log, in the caller's transaction. */
export async function logActivity(
  tx: DbOrTx,
  leadId: string,
  kind: ActivityKind,
  body: string,
  by: string,
  ref?: { type: string; id: string },
): Promise<void> {
  await tx.insert(leadActivities).values({ leadId, kind, body, by, refType: ref?.type ?? null, refId: ref?.id ?? null });
}

/**
 * Moves a lead forward to `stage` when it is earlier in the pipeline (quotation sent → quoted,
 * booking → won); never backwards, never out of won or lost. Logs the move.
 */
export async function advanceLead(tx: Tx, leadId: string, stage: LeadStage, actor: Actor, why: string): Promise<void> {
  const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, leadId)).for('update');
  if (!lead || lead.stage === 'won' || lead.stage === 'lost') return;
  if (LEAD_STAGES.indexOf(stage) <= LEAD_STAGES.indexOf(lead.stage)) return;
  await tx.update(leads).set({ stage, stageChangedAt: new Date(), updatedAt: nextRevision(leads.updatedAt) }).where(eq(leads.id, leadId));
  await logActivity(tx, leadId, 'stage', `${LEAD_STAGE_LABEL[lead.stage]} → ${LEAD_STAGE_LABEL[stage]}: ${why}`, actor.id);
}

async function assertRefs(db: DbOrTx, l: Partial<LeadCreate>): Promise<void> {
  if (l.channelPartnerId) {
    const [p] = await db.select({ id: channelPartners.id, active: channelPartners.active }).from(channelPartners).where(eq(channelPartners.id, l.channelPartnerId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown channel partner');
    if (!p.active) throw new DomainError('PARTNER_INACTIVE', 422, 'The channel partner is inactive');
  }
  if (l.projectId) {
    const [p] = await db.select({ type: projects.type }).from(projects).where(eq(projects.id, l.projectId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
    if (p.type !== 'development') throw new DomainError('NOT_A_DEVELOPMENT', 422, 'Unit leads are for development projects');
  }
  // Pass 13, 2.6: the client who sent a referral lead.
  if (l.referredByPartyId) {
    if (l.source !== 'referral') throw new DomainError('REFERRER_NOT_REFERRAL', 422, ERROR_MESSAGES.REFERRER_NOT_REFERRAL);
    const [p] = await db.select({ type: parties.type }).from(parties).where(eq(parties.id, l.referredByPartyId));
    if (p?.type !== 'client') throw new DomainError('REFERRER_NOT_CLIENT', 422, ERROR_MESSAGES.REFERRER_NOT_CLIENT);
  }
  if (l.assignedTo) {
    const [u] = await db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, l.assignedTo));
    if (!u || !u.active || u.role === 'supervisor') throw new DomainError('UNKNOWN_REFERENCE', 422, 'Assign the lead to an active office user');
  }
}

const assignee = aliasedTable(users, 'assignee');

const leadColumns = {
  id: leads.id,
  leadNo: leads.leadNo,
  name: leads.name,
  phone: leads.phone,
  email: leads.email,
  location: leads.location,
  source: leads.source,
  channelPartnerId: leads.channelPartnerId,
  channelPartnerName: channelPartners.name,
  referredByPartyId: leads.referredByPartyId,
  referredByName: sql<string | null>`(select rp.name from parties rp where rp.id = "leads"."referred_by_party_id")`,
  path: leads.path,
  plotAreaSqft: leads.plotAreaSqft,
  plotDimensions: leads.plotDimensions,
  budgetPaise: leads.budgetPaise,
  tierInterest: leads.tierInterest,
  projectId: leads.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  assignedTo: leads.assignedTo,
  assignedName: assignee.name,
  stage: leads.stage,
  stageChangedAt: leads.stageChangedAt,
  lostReason: leads.lostReason,
  lostReasonCode: leads.lostReasonCode,
  notes: leads.notes,
  createdBy: leads.createdBy,
  createdAt: leads.createdAt,
  updatedAt: leads.updatedAt,
};

function leadBase(db: DbOrTx) {
  return db
    .select({
      ...leadColumns,
      nextFollowUp: sql<string | null>`(select min(f.due_date)::text from lead_follow_ups f where f.lead_id = "leads"."id" and f.status = 'open')`,
      openFollowUps: sql<number>`(select count(*)::int from lead_follow_ups f where f.lead_id = "leads"."id" and f.status = 'open')`,
      lastActivityAt: sql<string | null>`(select to_json(max(a.at)) #>> '{}' from lead_activities a where a.lead_id = "leads"."id")`,
      quoteCount: sql<number>`(select count(*)::int from quotations q where q.lead_id = "leads"."id" and q.status <> 'cancelled')`,
    })
    .from(leads)
    .leftJoin(channelPartners, eq(channelPartners.id, leads.channelPartnerId))
    .leftJoin(projects, eq(projects.id, leads.projectId))
    .leftJoin(assignee, eq(assignee.id, leads.assignedTo));
}

type LeadRow = Awaited<ReturnType<ReturnType<typeof leadBase>['where']>>[number];
const leadOut = (r: LeadRow) => ({ ...r, plotAreaSqft: areaOut(r.plotAreaSqft) });

export async function listLeads(db: DbOrTx, f: { stage?: LeadStage; path?: (typeof SALE_PATHS)[number] }) {
  const conds: Array<SQL | undefined> = [f.stage ? eq(leads.stage, f.stage) : undefined, f.path ? eq(leads.path, f.path) : undefined];
  const rows = await leadBase(db)
    .where(and(...conds))
    .orderBy(desc(leads.updatedAt));
  return rows.map(leadOut);
}

/** A lead with its follow-ups, activity log (newest first), quotations and bookings. */
export async function getLead(db: DbOrTx, id: string) {
  const [row] = await leadBase(db).where(eq(leads.id, id));
  if (!row) throw notFound('Lead');
  const doer = aliasedTable(users, 'doer');
  const followUps = await db
    .select({
      id: leadFollowUps.id,
      dueDate: leadFollowUps.dueDate,
      purpose: leadFollowUps.purpose,
      assignedTo: leadFollowUps.assignedTo,
      assignedName: assignee.name,
      status: leadFollowUps.status,
      outcome: leadFollowUps.outcome,
      doneAt: leadFollowUps.doneAt,
      doneByName: doer.name,
      createdAt: leadFollowUps.createdAt,
    })
    .from(leadFollowUps)
    .leftJoin(assignee, eq(assignee.id, leadFollowUps.assignedTo))
    .leftJoin(doer, eq(doer.id, leadFollowUps.doneBy))
    .where(eq(leadFollowUps.leadId, id))
    .orderBy(asc(leadFollowUps.status), asc(leadFollowUps.dueDate));
  const activities = await db
    .select({ id: leadActivities.id, kind: leadActivities.kind, body: leadActivities.body, refType: leadActivities.refType, refId: leadActivities.refId, at: leadActivities.at, byName: users.name })
    .from(leadActivities)
    .innerJoin(users, eq(users.id, leadActivities.by))
    .where(eq(leadActivities.leadId, id))
    .orderBy(desc(leadActivities.at));
  const quotes = await db
    .select({
      id: quotations.id,
      docNo: quotations.docNo,
      version: quotations.version,
      status: quotations.status,
      outcome: quotations.outcome,
      acceptedTier: quotations.acceptedTier,
      quoteDate: quotations.quoteDate,
      validUntil: quotations.validUntil,
      sentAt: quotations.sentAt,
      builtUpSqft: quotations.builtUpSqft,
      // Pass 11, 2b.8: whole house or trade works, and a works quotation's total.
      kind: quotations.kind,
      worksTotalPaise: quotations.worksTotalPaise,
    })
    .from(quotations)
    .where(and(eq(quotations.leadId, id), ne(quotations.status, 'cancelled')))
    .orderBy(desc(quotations.createdAt));
  const totals = quotes.length
    ? await db
        .select({ quotationId: quotationTiers.quotationId, tier: quotationTiers.tier, totalPaise: quotationTiers.totalPaise })
        .from(quotationTiers)
        .where(inArray(quotationTiers.quotationId, quotes.map((q) => q.id)))
    : [];
  const sales = await db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, stage: bookings.stage, kind: bookings.kind, agreementValuePaise: bookings.agreementValuePaise, bookingDate: bookings.bookingDate })
    .from(bookings)
    .where(eq(bookings.leadId, id))
    .orderBy(desc(bookings.createdAt));
  return {
    ...leadOut(row),
    followUps,
    activities,
    quotations: quotes.map((q) => ({
      ...q,
      builtUpSqft: areaOut(q.builtUpSqft),
      tiers: Object.fromEntries(totals.filter((t) => t.quotationId === q.id).map((t) => [t.tier, t.totalPaise])),
    })),
    bookings: sales,
    /** Pass 9, 2.2: photos and files from the site visit. */
    attachments: await attachmentsOf(db, 'lead', id),
  };
}

/**
 * Pass 9, 2.2: a lead takes photos and files (the plot, the road, the neighbours) while it is
 * not lost, from office roles; supervisors never see it (it has no site). No workflow.
 */
type LeadDoc = WorkflowDoc;
const leadDoc = (r: { id: string; stage: string; createdAt: Date; createdBy: string } | undefined): LeadDoc | null =>
  r ? { id: r.id, status: r.stage === 'lost' ? 'cancelled' : 'draft', date: todayIst(r.createdAt), projectId: null, createdBy: r.createdBy, journalEntryId: null } : null;
registerDocType<LeadDoc>('lead', {
  table: leads as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select({ id: leads.id, stage: leads.stage, createdAt: leads.createdAt, createdBy: leads.createdBy }).from(leads).where(eq(leads.id, id));
    return leadDoc(r);
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select({ id: leads.id, stage: leads.stage, createdAt: leads.createdAt, createdBy: leads.createdBy }).from(leads).where(eq(leads.id, id)).for('update');
    return leadDoc(r);
  },
  async post() {
    throw new Error('A lead has no approval');
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus() {
    return [];
  },
});

/** `id` is given only by the website enquiry form, so that a repeated send cannot add a second lead. */
export async function createLead(tx: Tx, input: LeadCreate, actor: Actor, audit: AuditInfo = {}, id?: string) {
  await assertRefs(tx, input);
  const leadNo = await nextNumber(tx, LEAD_PREFIX, fyOf(todayIst()));
  const [row] = await tx
    .insert(leads)
    .values({
      id,
      leadNo,
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      location: input.location ?? null,
      source: input.source,
      channelPartnerId: input.channelPartnerId ?? null,
      referredByPartyId: input.referredByPartyId ?? null,
      path: input.path,
      plotAreaSqft: input.plotAreaSqft ?? null,
      plotDimensions: input.plotDimensions ?? null,
      budgetPaise: input.budgetPaise ?? null,
      tierInterest: input.tierInterest ?? null,
      projectId: input.projectId ?? null,
      assignedTo: input.assignedTo ?? actor.id,
      notes: input.notes ?? null,
      createdBy: actor.id,
    })
    .returning({ id: leads.id });
  await logActivity(tx, row!.id, 'note', `Lead ${leadNo} created (${LEAD_SOURCE_LABEL[input.source]})`, actor.id);
  const after = await getLead(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'leads', entityId: row!.id, after: { leadNo, ...input } });
  return after;
}

export async function addFollowUp(tx: Tx, leadId: string, f: FollowUpCreate, actor: Actor) {
  const [row] = await tx
    .insert(leadFollowUps)
    .values({ leadId, dueDate: f.dueDate, purpose: f.purpose, assignedTo: f.assignedTo ?? actor.id, createdBy: actor.id })
    .returning({ id: leadFollowUps.id });
  await logActivity(tx, leadId, 'follow_up', `Follow-up set for ${f.dueDate}: ${f.purpose}`, actor.id, { type: 'follow_up', id: row!.id });
  return row!.id;
}

/** Follow-up actions share lead -> current user -> task ordering with lead closure. */
async function lockFollowUp(tx: Tx, id: string, opening: Actor) {
  const [reference] = await tx.select({ leadId: leadFollowUps.leadId }).from(leadFollowUps).where(eq(leadFollowUps.id, id));
  if (!reference) throw notFound('Follow-up');
  const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, reference.leadId)).for('update');
  if (!lead) throw notFound('Lead');
  const actor = await currentCrmActor(tx, opening);
  const [followUp] = await tx.select().from(leadFollowUps).where(eq(leadFollowUps.id, id)).for('update');
  if (!followUp) throw notFound('Follow-up');
  if (followUp.leadId !== reference.leadId) throw conflict('FOLLOW_UP_CHANGED');
  if (followUp.status !== 'open') throw new DomainError('FOLLOW_UP_CLOSED', 409, 'This follow-up is already closed');
  return { lead, followUp, actor };
}

/** Open follow-ups by due date (overdue = before today, IST) or closed ones, with the lead. */
export async function listFollowUps(db: DbOrTx, view: z.infer<typeof followUpQuery>['view'], today = todayIst(), leadId?: string) {
  const dueCond: SQL | undefined =
    view === 'overdue'
      ? sql`${leadFollowUps.dueDate} < ${today}`
      : view === 'today'
        ? eq(leadFollowUps.dueDate, today)
        : view === 'upcoming'
          ? sql`${leadFollowUps.dueDate} > ${today}`
          : undefined;
  const rows = await db
    .select({
      id: leadFollowUps.id,
      leadId: leadFollowUps.leadId,
      leadNo: leads.leadNo,
      leadName: leads.name,
      phone: leads.phone,
      stage: leads.stage,
      dueDate: leadFollowUps.dueDate,
      purpose: leadFollowUps.purpose,
      assignedTo: leadFollowUps.assignedTo,
      assignedName: assignee.name,
      status: leadFollowUps.status,
      outcome: leadFollowUps.outcome,
      doneAt: leadFollowUps.doneAt,
    })
    .from(leadFollowUps)
    .innerJoin(leads, eq(leads.id, leadFollowUps.leadId))
    .leftJoin(assignee, eq(assignee.id, leadFollowUps.assignedTo))
    .where(and(view === 'done' ? ne(leadFollowUps.status, 'open') : eq(leadFollowUps.status, 'open'), dueCond, leadId ? eq(leadFollowUps.leadId, leadId) : undefined))
    .orderBy(view === 'done' ? desc(leadFollowUps.doneAt) : asc(leadFollowUps.dueDate))
    .limit(view === 'done' ? 200 : 1000);
  return rows.map((r) => ({ ...r, overdue: r.status === 'open' && r.dueDate < today }));
}

/**
 * Leads (crm.manage writes; the office reads): the pipeline with stage moves (won only through
 * a booking; lost needs a reason), an append-only activity log, and follow-ups with an overdue view.
 */
export async function leadRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('crm.manage')];

  app.get('/api/leads', { preHandler: readers }, async (req) => listLeads(app.db, listQuery.parse(req.query)));

  app.get('/api/leads/:id', { preHandler: readers }, async (req) => getLead(app.db, idParams.parse(req.params).id));

  app.post('/api/leads', { preHandler: writers }, async (req, reply) => {
    checkLeadWrite(req);
    const body = leadCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return reply.status(201).send(await app.db.transaction(async tx => createLead(tx, body, await currentCrmActor(tx, actor), audit)));
  });

  app.patch('/api/leads/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = leadPatchSchema.parse(req.body);
    const { actor: opening, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(leads).where(eq(leads.id, id)).for('update');
      if (!before) throw notFound('Lead');
      const actor = await currentCrmActor(tx, opening);
      checkLeadWrite(req, before.updatedAt);
      const merged = leadCreateSchema.parse({
        ...Object.fromEntries(Object.entries(before).filter(([k]) => k in leadCreateSchema.innerType().shape)),
        ...patch,
      });
      await assertRefs(tx, merged);
      await tx
        .update(leads)
        .set({ ...merged, email: merged.email ?? null, updatedAt: nextRevision(leads.updatedAt) })
        .where(eq(leads.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'leads', entityId: id, before, after: merged });
      return getLead(tx, id);
    });
  });

  app.post('/api/leads/:id/stage', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { stage, reason: note, reasonCode } = leadStageSchema.parse(req.body);
    // Pass 8, 2.2: a lost lead names its reason from the list; the note stays optional except for "Other".
    if (stage === 'lost' && !reasonCode) throw new DomainError('LOST_REASON_REQUIRED', 422, ERROR_MESSAGES.LOST_REASON_REQUIRED);
    const lostCode = stage === 'lost' ? reasonCode! : null;
    const reason = lostCode ? (note ? (lostCode === 'other' ? note : `${LOST_REASON_LABEL[lostCode]}: ${note}`) : LOST_REASON_LABEL[lostCode]) : note;
    const { actor: opening, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, id)).for('update');
      if (!lead) throw notFound('Lead');
      const actor = await currentCrmActor(tx, opening);
      checkLeadWrite(req, lead.updatedAt);
      if (lead.stage === 'won') throw new DomainError('LEAD_WON', 409, 'This lead is won; its booking carries it from here');
      if (stage === 'won') throw new DomainError('WON_NEEDS_BOOKING', 422, 'A lead is won by booking it: convert it or book a unit');
      if (stage === lead.stage) throw new DomainError('SAME_STAGE', 409, `The lead is already ${LEAD_STAGE_LABEL[stage]}`);
      await tx
        .update(leads)
        .set({ stage, lostReason: stage === 'lost' ? reason! : null, lostReasonCode: lostCode, stageChangedAt: new Date(), updatedAt: nextRevision(leads.updatedAt) })
        .where(eq(leads.id, id));
      if (stage === 'lost') {
        await tx.update(leadFollowUps).set({ status: 'cancelled', doneAt: new Date(), doneBy: actor.id, outcome: 'Lead lost' }).where(and(eq(leadFollowUps.leadId, id), eq(leadFollowUps.status, 'open')));
      }
      const why = stage === 'lost' ? `: ${reason}` : reason ? `: ${reason}` : '';
      await logActivity(tx, id, 'stage', `${LEAD_STAGE_LABEL[lead.stage]} → ${LEAD_STAGE_LABEL[stage]}${why}`, actor.id);
      await writeAudit(tx, { actor, ...audit, action: 'stage', entity: 'leads', entityId: id, before: { stage: lead.stage }, after: { stage, reason: reason ?? null, reasonCode: lostCode } });
      return getLead(tx, id);
    });
  });

  app.post('/api/leads/:id/activities', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = activityCreateSchema.parse(req.body);
    const { actor: opening } = actorAndAudit(req);
    return reply.status(201).send(
      await app.db.transaction(async (tx) => {
        const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, id)).for('update');
        if (!lead) throw notFound('Lead');
        const actor = await currentCrmActor(tx, opening);
        await logActivity(tx, id, body.kind, body.body, actor.id);
        await tx.update(leads).set({ updatedAt: nextRevision(leads.updatedAt) }).where(eq(leads.id, id));
        // Logging a site visit on a lead still at new / contacted moves it to Site visit.
        if (body.kind === 'site_visit') await advanceLead(tx, id, 'site_visit', actor, 'site visit logged');
        else if (lead.stage === 'new' && (body.kind === 'call' || body.kind === 'whatsapp' || body.kind === 'meeting')) await advanceLead(tx, id, 'contacted', actor, `${body.kind === 'whatsapp' ? 'WhatsApp' : body.kind} logged`);
        return getLead(tx, id);
      }),
    );
  });

  app.post('/api/leads/:id/follow-ups', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = followUpCreateSchema.parse(req.body);
    const { actor: opening } = actorAndAudit(req);
    return reply.status(201).send(
      await app.db.transaction(async (tx) => {
        const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, id)).for('update');
        if (!lead) throw notFound('Lead');
        const actor = await currentCrmActor(tx, opening);
        if (!OPEN_LEAD_STAGES.includes(lead.stage)) throw new DomainError('LEAD_CLOSED', 409, 'Follow-ups are for leads still being worked');
        if (body.assignedTo) await assertRefs(tx, { assignedTo: body.assignedTo });
        await addFollowUp(tx, id, body, actor);
        await tx.update(leads).set({ updatedAt: nextRevision(leads.updatedAt) }).where(eq(leads.id, id));
        return getLead(tx, id);
      }),
    );
  });

  app.get('/api/follow-ups', { preHandler: readers }, async (req) => {
    const q = followUpQuery.parse(req.query);
    return listFollowUps(app.db, q.view, todayIst(), q.leadId);
  });

  app.post('/api/follow-ups/:id/done', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = followUpDoneSchema.parse(req.body ?? {});
    const { actor: opening } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const { lead, followUp: f, actor } = await lockFollowUp(tx, id, opening);
      if (body.next) {
        if (!OPEN_LEAD_STAGES.includes(lead.stage)) throw new DomainError('LEAD_CLOSED', 409, 'Follow-ups are for leads still being worked');
        if (body.next.assignedTo) await assertRefs(tx, { assignedTo: body.next.assignedTo });
      }
      await tx.update(leadFollowUps).set({ status: 'done', outcome: body.outcome ?? null, doneAt: new Date(), doneBy: actor.id }).where(eq(leadFollowUps.id, id));
      await logActivity(tx, f.leadId, 'follow_up', `Follow-up done: ${f.purpose}${body.outcome ? ` — ${body.outcome}` : ''}`, actor.id, { type: 'follow_up', id });
      if (body.next) await addFollowUp(tx, f.leadId, body.next, actor);
      await tx.update(leads).set({ updatedAt: nextRevision(leads.updatedAt) }).where(eq(leads.id, f.leadId));
      return getLead(tx, f.leadId);
    });
  });

  app.post('/api/follow-ups/:id/cancel', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor: opening } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const { followUp: f, actor } = await lockFollowUp(tx, id, opening);
      await tx.update(leadFollowUps).set({ status: 'cancelled', doneAt: new Date(), doneBy: actor.id }).where(eq(leadFollowUps.id, id));
      await logActivity(tx, f.leadId, 'follow_up', `Follow-up cancelled: ${f.purpose}`, actor.id, { type: 'follow_up', id });
      return getLead(tx, f.leadId);
    });
  });

  /** Office users a lead or follow-up can be assigned to. */
  app.get('/api/sales/people', { preHandler: readers }, async () =>
    app.db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(and(eq(users.active, true), ne(users.role, 'supervisor')))
      .orderBy(asc(users.name)),
  );
}
