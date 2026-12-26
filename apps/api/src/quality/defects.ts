import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  can,
  DEFECT_STATUSES,
  DLP_TICKET_PREFIX,
  dlpTicketCreateSchema,
  dlpTicketPatchSchema,
  fyOf,
  normalizeMilestone as normalizeKey,
  rectificationCreateSchema,
  SEVERITIES,
  SNAG_PREFIX,
  snagCreateSchema,
  snagPatchSchema,
  type DefectStatus,
  type RectificationSubject,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  hasAttachment,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { dateText } from '../alerts/text.js';
import { assertProjectAccess, projectIdsOf, requirePermission, type AuthUser } from '../auth/guard.js';
import { loadParty } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { dlpTickets, handovers, rectifications, snags } from '../db/schema/quality.js';
import { DomainError, isUniqueViolation, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { SHARE_LANGS, shareText, type ShareLang } from '../messages/shareTexts.js';
import { actionBody, actionParams, activeProject, idParams } from '../inventory/common.js';
import { actorAndAudit } from '../procurement/common.js';

import { lockHandoverUnits } from './handoverLock.js';
import { placeOnSite } from './places.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';

const assigneeUser = alias(users, 'assignee_user');
const assigneeParty = alias(parties, 'assignee_party');
const notifier = alias(users, 'notifier');
const snagQuery = z.object({
  projectId: z.string().uuid().optional(),
  unit: z.string().trim().min(1).max(60).optional(),
  status: z.enum(DEFECT_STATUSES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  /** Pass 11, 4.4: snags on one place of the site. */
  placeId: z.string().uuid().optional(),
});
const ticketQuery = z.object({
  projectId: z.string().uuid().optional(),
  handoverId: z.string().uuid().optional(),
  contractorId: z.string().uuid().optional(),
  status: z.enum(DEFECT_STATUSES).optional(),
});

const notFound = (what: string) => new DomainError('NOT_FOUND', 404, `${what} not found`);

const fixContext = z.object({ expectedOperatorId: z.string().uuid().optional(), expectedSubjectUpdatedAt: z.string().datetime().optional() }).passthrough();
const fixActionContext = fixContext.extend({ expectedAttachmentIds: z.array(z.string().uuid()).optional() });
async function currentFixActor(tx: Tx, user: AuthUser, expectedOperatorId?: string): Promise<AuthUser> {
  if (expectedOperatorId && expectedOperatorId.toLowerCase() !== user.id) throw conflict('RECTIFICATION_OPERATOR_CHANGED');
  // Project assignment writers also lock this user before replacing user_projects.
  const [current] = await tx.select({ id: users.id, role: users.role, active: users.active }).from(users).where(eq(users.id, user.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  return { id: current.id, role: current.role, projectIds: await projectIdsOf(tx, current.id) };
}
const subjectChanged = () => conflict('RECTIFICATION_SUBJECT_CHANGED');

/** Days to add to an ISO date. */
function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Pass 10, 4.2 (research J2): a defect ticket's due date. A typed date stands. A development
 * unit's ticket is due `dlp.development_ticket_days` (30) after it is reported; any other the
 * `dlp.ticket_sla_days` (7).
 */
export function dlpTicketDue(t: { development: boolean; reportedOn: string; typed?: string | null; slaDays: number; developmentDays: number }): string {
  if (t.typed) return t.typed;
  return plusDays(t.reportedOn, t.development ? t.developmentDays : t.slaDays);
}

async function checkAssignee(db: DbOrTx, type: 'user' | 'contractor' | undefined, userId?: string | null, contractorId?: string | null) {
  if (type === 'user') {
    const [u] = await db.select({ active: users.active, name: users.name }).from(users).where(eq(users.id, userId!));
    if (!u) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown user');
    if (!u.active) throw new DomainError('BAD_ASSIGNEE', 422, `${u.name} is inactive`);
  }
  if (type === 'contractor') await loadParty(db, contractorId!, ['contractor']);
}

/** Fixes recorded against a defect, newest first, with their photos and steps. */
async function fixesOf(db: DbOrTx, subjectType: RectificationSubject, subjectId: string) {
  const rows = await db
    .select({ id: rectifications.id, note: rectifications.note, status: rectifications.status, createdBy: rectifications.createdBy, byName: users.name, createdAt: rectifications.createdAt, updatedAt: rectifications.updatedAt })
    .from(rectifications)
    .innerJoin(users, eq(users.id, rectifications.createdBy))
    .where(and(eq(rectifications.subjectType, subjectType), eq(rectifications.subjectId, subjectId), inArray(rectifications.status, ['draft', 'submitted', 'posted'])))
    .orderBy(desc(rectifications.createdAt));
  const out = [];
  for (const r of rows) out.push({ ...r, attachments: await attachmentsOf(db, 'rectification', r.id), history: await withPeople(db, { createdBy: r.createdBy, history: await historyOf(db, 'rectification', r.id) }).then((x) => x.history) });
  return out;
}

/**
 * Re-derives a defect's status from its fixes: closed once a fix is accepted, fixed while one
 * awaits checking, otherwise open (a rejected fix reopens it).
 */
async function syncSubject(tx: Tx, subjectType: RectificationSubject, subjectId: string) {
  const fixes = await tx.select({ status: rectifications.status }).from(rectifications).where(and(eq(rectifications.subjectType, subjectType), eq(rectifications.subjectId, subjectId)));
  const status: DefectStatus = fixes.some((f) => f.status === 'posted') ? 'closed' : fixes.some((f) => f.status === 'submitted') ? 'fixed' : 'open';
  const table = subjectType === 'snag' ? snags : dlpTickets;
  const [cur] = await tx.select({ status: table.status, closedAt: table.closedAt }).from(table).where(eq(table.id, subjectId));
  if (cur!.status === status) return;
  await tx
    .update(table)
    .set({ status, closedAt: status === 'closed' ? (cur!.closedAt ?? new Date()) : null, updatedAt: nextRevision(table.updatedAt) })
    .where(eq(table.id, subjectId));
}

// --- snags --------------------------------------------------------------------------------------

const snagColumns = {
  id: snags.id,
  docNo: snags.docNo,
  projectId: snags.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  unit: snags.unit,
  location: snags.location,
  placeId: snags.placeId,
  description: snags.description,
  category: snags.category,
  severity: snags.severity,
  assigneeType: snags.assigneeType,
  assigneeUserId: snags.assigneeUserId,
  assigneeContractorId: snags.assigneeContractorId,
  assigneeName: sql<string>`coalesce(${assigneeUser.name}, ${assigneeParty.name})`,
  dueDate: snags.dueDate,
  status: snags.status,
  closedAt: snags.closedAt,
  createdBy: snags.createdBy,
  createdAt: snags.createdAt,
  updatedAt: snags.updatedAt,
  photoCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'snag' and a.doc_id = "snags"."id")`,
  /** Pass 8, 4.4: last sent to the contractor on WhatsApp, and by whom. */
  notifiedAt: snags.notifiedAt,
  notifiedByName: notifier.name,
};

function snagBase(db: DbOrTx) {
  return db
    .select(snagColumns)
    .from(snags)
    .innerJoin(projects, eq(projects.id, snags.projectId))
    .leftJoin(assigneeUser, eq(assigneeUser.id, snags.assigneeUserId))
    .leftJoin(assigneeParty, eq(assigneeParty.id, snags.assigneeContractorId))
    .leftJoin(notifier, eq(notifier.id, snags.notifiedBy));
}

/** The longest WhatsApp text Aghora fills in (Pass 7 rule). */
const SHARE_LIMIT = 1000;

/**
 * Pass 8, 4.4 (research QA2): a contractor's open snags on one site as a numbered WhatsApp text, in
 * due-date order (no date last), at most 1,000 characters, ending "…and N more in the list" when
 * cut. No money. With the contractor's phone, for a wa.me link.
 */
export async function snagShareText(
  db: DbOrTx,
  projectId: string,
  contractorId: string,
  asked?: ShareLang,
): Promise<{ text: string; phone: string | null; count: number; lang: ShareLang }> {
  const [party] = await db.select({ name: parties.name, phone: parties.phone, type: parties.type, language: parties.language }).from(parties).where(eq(parties.id, contractorId));
  if (!party || party.type !== 'contractor') throw notFound('Contractor');
  // Pass 13, 1.7: in the contractor's language unless the screen asks for the other one.
  const lang: ShareLang = asked ?? (party.language === 'hi' ? 'hi' : 'en');
  const [project] = await db.select({ code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, projectId));
  if (!project) throw notFound('Project');
  const rows = await db
    .select({ docNo: snags.docNo, unit: snags.unit, location: snags.location, description: snags.description, dueDate: snags.dueDate })
    .from(snags)
    .where(and(eq(snags.projectId, projectId), eq(snags.assigneeContractorId, contractorId), eq(snags.status, 'open')))
    .orderBy(sql`${snags.dueDate} asc nulls last`, snags.docNo);
  const where = { contractor: party.name, site: project.name, code: project.code };
  const head = rows.length ? shareText(lang, 'snag_head', { ...where, count: rows.length }) : shareText(lang, 'snag_none', where);
  const lines = rows.map((r, i) => shareText(lang, 'snag_line', {
    n: i + 1,
    docNo: r.docNo,
    unit: r.unit,
    location: r.location,
    description: r.description,
    by: r.dueDate ? shareText(lang, 'snag_by', { date: dateText(r.dueDate) }) : '',
  }));
  let text = [head, ...lines].join('\n');
  if (text.length > SHARE_LIMIT) {
    let shown = lines.length;
    const tail = (left: number) => `\n${shareText(lang, 'snag_more', { n: left })}`;
    while (shown > 0 && [head, ...lines.slice(0, shown)].join('\n').length + tail(lines.length - shown).length > SHARE_LIMIT) shown--;
    text = [head, ...lines.slice(0, shown)].join('\n') + tail(lines.length - shown);
  }
  return { text, phone: party.phone, count: rows.length, lang };
}

/** Records that the contractor's open snags on the site were sent (the button was pressed). */
export async function markSnagsNotified(tx: Tx, projectId: string, contractorId: string, userId: string): Promise<{ count: number; notifiedAt: Date | null }> {
  const now = new Date();
  // Not a content change: updatedAt (the edit revision) is left alone, so open forms are not refused.
  const rows = await tx
    .update(snags)
    .set({ notifiedAt: now, notifiedBy: userId })
    .where(and(eq(snags.projectId, projectId), eq(snags.assigneeContractorId, contractorId), eq(snags.status, 'open')))
    .returning({ id: snags.id });
  return { count: rows.length, notifiedAt: rows.length ? now : null };
}

const overdue = (r: { status: string; dueDate: string | null }, today: string) => r.status !== 'closed' && r.dueDate !== null && r.dueDate < today;

export async function listSnags(db: DbOrTx, f: z.infer<typeof snagQuery> & { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.projectId ? eq(snags.projectId, f.projectId) : undefined,
    f.unit ? eq(snags.unitKey, normalizeKey(f.unit)) : undefined,
    f.status ? eq(snags.status, f.status) : undefined,
    f.severity ? eq(snags.severity, f.severity) : undefined,
    f.placeId ? eq(snags.placeId, f.placeId) : undefined,
    f.projectIds ? inArray(snags.projectId, f.projectIds) : undefined,
  ];
  const today = todayIst();
  const rows = await snagBase(db).where(and(...conds)).orderBy(desc(snags.createdAt));
  return rows.map((r) => ({ ...r, overdue: overdue(r, today) }));
}

export async function getSnag(db: DbOrTx, id: string) {
  const [s] = await snagBase(db).where(eq(snags.id, id));
  if (!s) throw notFound('Snag');
  const [creator] = await db.select({ name: users.name }).from(users).where(eq(users.id, s.createdBy));
  return { ...s, createdByName: creator?.name ?? null, overdue: overdue(s, todayIst()), attachments: await attachmentsOf(db, 'snag', id), fixes: await fixesOf(db, 'snag', id) };
}

/** Snags (and DLP tickets) take photos while open; the register keeps its own statuses, so it has no workflow steps. */
registerDocType('snag', {
  table: snags as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select().from(snags).where(eq(snags.id, id));
    return r ? { id: r.id, status: r.status === 'closed' ? 'posted' : 'draft', date: r.createdAt.toISOString().slice(0, 10), projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(snags).where(eq(snags.id, id)).for('update');
    return r ? { id: r.id, status: r.status === 'closed' ? 'posted' : 'draft', date: r.createdAt.toISOString().slice(0, 10), projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new Error('Snags are closed by an accepted fix');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

registerDocType('dlp_ticket', {
  table: dlpTickets as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select().from(dlpTickets).where(eq(dlpTickets.id, id));
    return r ? { id: r.id, status: r.status === 'closed' ? 'posted' : 'draft', date: r.reportedOn, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(dlpTickets).where(eq(dlpTickets.id, id)).for('update');
    return r ? { id: r.id, status: r.status === 'closed' ? 'posted' : 'draft', date: r.reportedOn, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new Error('DLP tickets are closed by an accepted fix');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

// --- rectifications -----------------------------------------------------------------------------

type FixDoc = { updatedAt: Date; id: string; status: 'draft' | 'submitted' | 'verified' | 'posted' | 'cancelled'; date: string; projectId: string | null; createdBy: string; journalEntryId: null; subjectType: RectificationSubject; subjectId: string };

function fixDoc(r: typeof rectifications.$inferSelect | undefined): FixDoc | null {
  return r ? { updatedAt: r.updatedAt, id: r.id, status: r.status, date: r.createdAt.toISOString().slice(0, 10), projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null, subjectType: r.subjectType, subjectId: r.subjectId } : null;
}

registerDocType<FixDoc>('rectification', {
  table: rectifications as never,
  postsToLedger: false,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select().from(rectifications).where(eq(rectifications.id, id));
    return fixDoc(r);
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(rectifications).where(eq(rectifications.id, id)).for('update');
    return fixDoc(r);
  },
  /** "Mark fixed": an after-photo is required. */
  async beforeSubmit(tx, doc) {
    if (!(await hasAttachment(tx, 'rectification', doc.id))) throw new DomainError('ATTACHMENT_REQUIRED', 422, 'Add a photo of the finished repair before marking it fixed');
  },
  /** Fix accepted: the defect is closed. The defect's number becomes the fix's. */
  async post(tx, doc) {
    const table = doc.subjectType === 'snag' ? snags : dlpTickets;
    const [s] = await tx.select({ docNo: table.docNo }).from(table).where(eq(table.id, doc.subjectId));
    return { entryNo: s!.docNo, entryId: null };
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    const rows = await db
      .select({
        id: rectifications.id,
        status: rectifications.status,
        subjectType: rectifications.subjectType,
        snagNo: snags.docNo,
        snagUnit: snags.unit,
        snagText: snags.description,
        ticketNo: dlpTickets.docNo,
        ticketText: dlpTickets.description,
        projectCode: projects.code,
        projectId: rectifications.projectId,
        createdBy: rectifications.createdBy,
        createdAt: rectifications.createdAt,
      })
      .from(rectifications)
      .innerJoin(projects, eq(projects.id, rectifications.projectId))
      .leftJoin(snags, and(eq(rectifications.subjectType, 'snag'), eq(snags.id, rectifications.subjectId)))
      .leftJoin(dlpTickets, and(eq(rectifications.subjectType, 'dlp_ticket'), eq(dlpTickets.id, rectifications.subjectId)))
      .where(inArray(rectifications.status, statuses));
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      date: r.createdAt.toISOString().slice(0, 10),
      amountPaise: 0,
      narration:
        r.subjectType === 'snag'
          ? `Fix of snag ${r.snagNo} at ${r.projectCode} ${r.snagUnit}: ${r.snagText}`
          : `Fix of DLP ticket ${r.ticketNo} at ${r.projectCode}: ${r.ticketText}`,
      projectId: r.projectId,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    }));
  },
});

/** Starts a fix (draft) of an open defect; photos are attached next, then it is submitted ("mark fixed"). */
async function startFix(tx: Tx, subjectType: RectificationSubject, subjectId: string, note: string, user: AuthUser, expectedSubjectUpdatedAt?: string) {
  const table = subjectType === 'snag' ? snags : dlpTickets;
  const [s] = await tx.select({ id: table.id, projectId: table.projectId, status: table.status, updatedAt: table.updatedAt }).from(table).where(eq(table.id, subjectId)).for('update');
  if (!s) throw notFound(subjectType === 'snag' ? 'Snag' : 'Ticket');
  assertProjectAccess(user, s.projectId);
  if (revisionChanged(expectedSubjectUpdatedAt, s.updatedAt)) throw subjectChanged();
  if (s.status !== 'open') throw new DomainError('NOT_OPEN', 409, s.status === 'closed' ? 'This is already closed' : 'A fix is already waiting to be checked');
  try {
    const [r] = await tx.insert(rectifications).values({ subjectType, subjectId, projectId: s.projectId, note, createdBy: user.id }).returning();
    await writeAudit(tx, { actor: user, action: 'create', entity: 'rectifications', entityId: r!.id, after: r });
    return r!;
  } catch (err) {
    if (isUniqueViolation(err, 'rectifications_live_unique')) throw new DomainError('FIX_IN_PROGRESS', 409, 'A fix of this is already being recorded; finish or discard that one');
    throw err;
  }
}

// --- DLP tickets --------------------------------------------------------------------------------

const ticketColumns = {
  id: dlpTickets.id,
  docNo: dlpTickets.docNo,
  projectId: dlpTickets.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  handoverId: dlpTickets.handoverId,
  handoverNo: handovers.docNo,
  unit: handovers.unit,
  dlpEndsOn: handovers.dlpEndsOn,
  reportedOn: dlpTickets.reportedOn,
  reportedBy: dlpTickets.reportedBy,
  contact: dlpTickets.contact,
  description: dlpTickets.description,
  category: dlpTickets.category,
  severity: dlpTickets.severity,
  contractorId: dlpTickets.contractorId,
  contractorName: parties.name,
  dueDate: dlpTickets.dueDate,
  status: dlpTickets.status,
  closedAt: dlpTickets.closedAt,
  createdBy: dlpTickets.createdBy,
  createdAt: dlpTickets.createdAt,
  updatedAt: dlpTickets.updatedAt,
  photoCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'dlp_ticket' and a.doc_id = "dlp_tickets"."id")`,
};

function ticketBase(db: DbOrTx) {
  return db
    .select(ticketColumns)
    .from(dlpTickets)
    .innerJoin(projects, eq(projects.id, dlpTickets.projectId))
    .innerJoin(handovers, eq(handovers.id, dlpTickets.handoverId))
    .leftJoin(parties, eq(parties.id, dlpTickets.contractorId));
}

export async function listTickets(db: DbOrTx, f: z.infer<typeof ticketQuery> & { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.projectId ? eq(dlpTickets.projectId, f.projectId) : undefined,
    f.handoverId ? eq(dlpTickets.handoverId, f.handoverId) : undefined,
    f.contractorId ? eq(dlpTickets.contractorId, f.contractorId) : undefined,
    f.status ? eq(dlpTickets.status, f.status) : undefined,
    f.projectIds ? inArray(dlpTickets.projectId, f.projectIds) : undefined,
  ];
  const today = todayIst();
  const rows = await ticketBase(db).where(and(...conds)).orderBy(desc(dlpTickets.reportedOn), desc(dlpTickets.createdAt));
  return rows.map((r) => ({ ...r, overdue: overdue(r, today) }));
}

export async function getTicket(db: DbOrTx, id: string) {
  const [t] = await ticketBase(db).where(eq(dlpTickets.id, id));
  if (!t) throw notFound('Ticket');
  const [creator] = await db.select({ name: users.name }).from(users).where(eq(users.id, t.createdBy));
  return { ...t, createdByName: creator?.name ?? null, overdue: overdue(t, todayIst()), attachments: await attachmentsOf(db, 'dlp_ticket', id), fixes: await fixesOf(db, 'dlp_ticket', id) };
}

/**
 * Snag list (snags.manage: owner, manager, supervisor on their projects), client defect tickets
 * during the DLP (handover.manage logs and routes them), and the fixes of both: recorded with
 * after-photos and accepted or sent back by an owner or manager.
 */
export async function defectRoutes(app: FastifyInstance): Promise<void> {
  const snagWriters = [app.authenticate, requirePermission('snags.manage')];
  const ticketWriters = [app.authenticate, requirePermission('handover.manage')];

  app.get('/api/snags', { preHandler: app.authenticate }, async (req) => {
    const q = snagQuery.parse(req.query);
    return listSnags(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  const shareQuery = z.object({ projectId: z.string().uuid(), contractorId: z.string().uuid() }).strict();

  /** Pass 8, 4.4: a contractor's open snags on a site, as WhatsApp text (anyone on the site). */
  app.get('/api/snags/share-text', { preHandler: app.authenticate }, async (req, reply) => {
    const q = shareQuery.extend({ lang: z.enum(SHARE_LANGS).optional() }).parse(req.query);
    assertProjectAccess(req.user, q.projectId);
    reply.header('cache-control', 'no-store');
    return snagShareText(app.db, q.projectId, q.contractorId, q.lang);
  });

  /** Pass 8, 4.4: the list was sent on WhatsApp: records when and by whom on each open snag. */
  app.post('/api/snags/notified', { preHandler: snagWriters }, async (req) => {
    const body = shareQuery.parse(req.body);
    assertProjectAccess(req.user, body.projectId);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const out = await markSnagsNotified(tx, body.projectId, body.contractorId, req.user.id);
      await writeAudit(tx, { actor: req.user, ...audit, action: 'notify_contractor', entity: 'snags', entityId: body.contractorId, after: { projectId: body.projectId, count: out.count, notifiedAt: out.notifiedAt } });
      return out;
    });
  });

  app.get('/api/snags/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const s = await getSnag(app.db, id);
    assertProjectAccess(req.user, s.projectId);
    return s;
  });

  app.post('/api/snags', { preHandler: snagWriters }, async (req, reply) => {
    const body = snagCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const id = await app.db.transaction(async (tx) => {
      await activeProject(tx, body.projectId, req.user);
      await lockHandoverUnits(tx, body.projectId, [body.unit]);
      await checkAssignee(tx, body.assigneeType, body.assigneeUserId, body.assigneeContractorId);
      // Pass 11, 4.4: a picked place gives the location its name; Other keeps the typed text.
      const place = body.placeId ? await placeOnSite(tx, body.projectId, body.placeId) : null;
      const docNo = await nextNumber(tx, SNAG_PREFIX, fyOf(todayIst()));
      const [row] = await tx
        .insert(snags)
        .values({
          docNo,
          projectId: body.projectId,
          unit: body.unit,
          unitKey: normalizeKey(body.unit),
          location: place?.name ?? body.location,
          placeId: place?.id ?? null,
          description: body.description,
          category: body.category,
          severity: body.severity,
          assigneeType: body.assigneeType,
          assigneeUserId: body.assigneeType === 'user' ? body.assigneeUserId! : null,
          assigneeContractorId: body.assigneeType === 'contractor' ? body.assigneeContractorId! : null,
          dueDate: body.dueDate ?? null,
          createdBy: req.user.id,
        })
        .returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'create', entity: 'snags', entityId: row!.id, after: row });
      return row!.id;
    });
    return reply.status(201).send(await getSnag(app.db, id));
  });

  app.patch('/api/snags/:id', { preHandler: snagWriters }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = snagPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [reference] = await tx.select({ projectId: snags.projectId, unitKey: snags.unitKey }).from(snags).where(eq(snags.id, id));
      if (!reference) throw notFound('Snag');
      assertProjectAccess(req.user, reference.projectId);
      await lockHandoverUnits(tx, reference.projectId, patch.unit === undefined ? [reference.unitKey] : [reference.unitKey, patch.unit]);
      const [s] = await tx.select().from(snags).where(eq(snags.id, id)).for('update');
      if (!s) throw notFound('Snag');
      if (s.projectId !== reference.projectId || s.unitKey !== reference.unitKey) {
        throw conflict('SNAG_CHANGED');
      }
      assertProjectAccess(req.user, s.projectId);
      if (s.status === 'closed') throw new DomainError('NOT_EDITABLE', 409, 'A closed snag cannot be changed');
      const type = patch.assigneeType ?? s.assigneeType;
      if (patch.assigneeType) await checkAssignee(tx, type, patch.assigneeUserId, patch.assigneeContractorId);
      const set: Record<string, unknown> = { ...patch, updatedAt: nextRevision(snags.updatedAt) };
      if (patch.unit) set.unitKey = normalizeKey(patch.unit);
      if (patch.placeId) set.location = (await placeOnSite(tx, s.projectId, patch.placeId)).name;
      if (patch.assigneeType) {
        set.assigneeUserId = type === 'user' ? patch.assigneeUserId : null;
        set.assigneeContractorId = type === 'contractor' ? patch.assigneeContractorId : null;
      }
      const [after] = await tx.update(snags).set(set).where(eq(snags.id, id)).returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'snags', entityId: id, before: s, after });
    });
    return getSnag(app.db, id);
  });

  app.post('/api/snags/:id/fixes', { preHandler: snagWriters }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { expectedOperatorId, expectedSubjectUpdatedAt, ...input } = fixContext.parse(req.body);
    const body = rectificationCreateSchema.parse(input);
    const saved = await app.db.transaction(async tx => {
      const actor = await currentFixActor(tx, req.user, expectedOperatorId);
      if (!can(actor.role, 'snags.manage')) throw new DomainError('FORBIDDEN', 403, 'You cannot record repairs.');
      const created = await startFix(tx, 'snag', id, body.note, actor, expectedSubjectUpdatedAt);
      return { ...await getSnag(tx, id), createdFixId: created.id };
    });
    return reply.status(201).send(saved);
  });

  // --- DLP tickets ---

  app.get('/api/dlp-tickets', { preHandler: app.authenticate }, async (req) => {
    const q = ticketQuery.parse(req.query);
    return listTickets(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  app.get('/api/dlp-tickets/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const t = await getTicket(app.db, id);
    assertProjectAccess(req.user, t.projectId);
    return t;
  });

  app.post('/api/dlp-tickets', { preHandler: ticketWriters }, async (req, reply) => {
    const body = dlpTicketCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const id = await app.db.transaction(async (tx) => {
      const [h] = await tx.select().from(handovers).where(eq(handovers.id, body.handoverId)).for('share');
      if (!h || h.projectId !== body.projectId) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown handover for this project');
      if (h.status !== 'posted') throw new DomainError('NOT_HANDED_OVER', 422, 'The unit has not been handed over yet; log a snag instead');
      if (body.reportedOn < h.handoverDate) throw new DomainError('BAD_DATE', 422, 'A defect cannot be reported before the handover');
      if (body.reportedOn > h.dlpEndsOn) throw new DomainError('OUTSIDE_DLP', 422, `The defect liability period of ${h.unit} ended on ${h.dlpEndsOn}`);
      if (body.reportedOn > todayIst()) throw new DomainError('BAD_DATE', 422, 'A defect cannot be reported in the future');
      if (body.contractorId) await loadParty(tx, body.contractorId, ['contractor']);
      const sla = await getSetting<number>(tx, 'dlp.ticket_sla_days');
      const developmentDays = (await getSetting<number | null>(tx, 'dlp.development_ticket_days').catch(() => null)) ?? 30;
      const [p] = await tx.select({ type: projects.type }).from(projects).where(eq(projects.id, h.projectId));
      const dueDate = dlpTicketDue({ development: p?.type === 'development', reportedOn: body.reportedOn, typed: body.dueDate, slaDays: sla, developmentDays });
      const docNo = await nextNumber(tx, DLP_TICKET_PREFIX, fyOf(body.reportedOn));
      const [row] = await tx
        .insert(dlpTickets)
        .values({ ...body, contact: body.contact ?? null, contractorId: body.contractorId ?? null, dueDate, docNo, createdBy: req.user.id })
        .returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'create', entity: 'dlp_tickets', entityId: row!.id, after: row });
      return row!.id;
    });
    return reply.status(201).send(await getTicket(app.db, id));
  });

  app.patch('/api/dlp-tickets/:id', { preHandler: ticketWriters }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = dlpTicketPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const [t] = await tx.select().from(dlpTickets).where(eq(dlpTickets.id, id)).for('update');
      if (!t) throw notFound('Ticket');
      if (t.status === 'closed') throw new DomainError('NOT_EDITABLE', 409, 'A closed ticket cannot be changed');
      if (patch.contractorId) await loadParty(tx, patch.contractorId, ['contractor']);
      const { dueDate, ...rest } = patch;
      const [after] = await tx.update(dlpTickets).set({ ...rest, ...(dueDate ? { dueDate } : {}), updatedAt: nextRevision(dlpTickets.updatedAt) }).where(eq(dlpTickets.id, id)).returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'dlp_tickets', entityId: id, before: t, after });
    });
    return getTicket(app.db, id);
  });

  app.post('/api/dlp-tickets/:id/fixes', { preHandler: snagWriters }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { expectedOperatorId, expectedSubjectUpdatedAt, ...input } = fixContext.parse(req.body);
    const body = rectificationCreateSchema.parse(input);
    const saved = await app.db.transaction(async tx => {
      const actor = await currentFixActor(tx, req.user, expectedOperatorId);
      if (!can(actor.role, 'snags.manage')) throw new DomainError('FORBIDDEN', 403, 'You cannot record repairs.');
      const created = await startFix(tx, 'dlp_ticket', id, body.note, actor, expectedSubjectUpdatedAt);
      return { ...await getTicket(tx, id), createdFixId: created.id };
    });
    return reply.status(201).send(saved);
  });

  // --- fixes ---

  app.get('/api/rectifications/:id', { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    reply.header('cache-control', 'no-store');
    return app.db.transaction(async tx => {
      const def = getDocType('rectification');
      const doc = (await def.load(tx, id)) as FixDoc | null;
      if (!doc) throw docNotFound();
      assertCanRead(def, req.user, doc);
      const [fix] = await tx.select({ note: rectifications.note }).from(rectifications).where(eq(rectifications.id, id));
      return {
        id, status: doc.status, note: fix!.note, createdBy: doc.createdBy, projectId: doc.projectId, updatedAt: doc.updatedAt,
        subjectType: doc.subjectType, subjectId: doc.subjectId,
        attachments: await attachmentsOf(tx, 'rectification', id),
        subject: doc.subjectType === 'snag' ? await getSnag(tx, doc.subjectId) : await getTicket(tx, doc.subjectId),
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** Workflow steps on a fix (submit = mark fixed, approve = accept, reject = send back, discard); the defect follows. */
  app.post('/api/rectifications/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const { expectedOperatorId, expectedSubjectUpdatedAt, expectedAttachmentIds, ...input } = fixActionContext.parse(req.body ?? {});
    const body = actionBody.parse(input);
    const expectedRevision = req.headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(req.headers['if-match']);
    const { audit } = actorAndAudit(req);
    const def = getDocType('rectification');
    const doc = (await def.load(app.db, id)) as FixDoc | null;
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async (tx) => {
      const actor = await currentFixActor(tx, req.user, expectedOperatorId);
      // Every action follows subject -> repair. Creation already locks the subject first.
      const table = doc.subjectType === 'snag' ? snags : dlpTickets;
      const [subject] = await tx.select({ updatedAt: table.updatedAt }).from(table).where(eq(table.id, doc.subjectId)).for('update');
      if (!subject) throw docNotFound();
      const locked = (await def.loadForUpdate(tx, id)) as FixDoc | null;
      if (!locked) throw docNotFound();
      assertCanRead(def, actor, locked);
      if (revisionChanged(expectedRevision, locked.updatedAt)) throw conflict('RECTIFICATION_CHANGED');
      if (revisionChanged(expectedSubjectUpdatedAt, subject.updatedAt)) throw subjectChanged();
      if (expectedAttachmentIds) {
        // A draft upload locks this same repair but leaves its revision unchanged.
        // Compare the exact reviewed evidence under that lock, including an empty set.
        const expected = new Set(expectedAttachmentIds.map(value => value.toLowerCase()));
        const current = await attachmentsOf(tx, 'rectification', id);
        if (expected.size !== expectedAttachmentIds.length || expected.size !== current.length || current.some(file => !expected.has(file.id))) {
          throw conflict('RECTIFICATION_EVIDENCE_CHANGED');
        }
      }
      await transition(tx, 'rectification', id, action, actor as Actor, body.comment, { audit });
      await syncSubject(tx, doc.subjectType, doc.subjectId);
      return doc.subjectType === 'snag' ? getSnag(tx, doc.subjectId) : getTicket(tx, doc.subjectId);
    });
  });
}
