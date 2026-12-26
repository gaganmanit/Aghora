import { notificationScope, ticketVisibility } from './visibility.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { checkDocTransition, pendingAction, type DocStatus, type DocType, type Role, type TransitionContext } from '@aghora/shared';
import { getDocType, inboxFor, onTransition, type TransitionEvent } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { escalationTickets, notifications } from '../db/schema/alerts.js';
import { projects } from '../db/schema/masters.js';
import { openInvoices } from '../analytics/outstanding.js';
import { userProjects, users } from '../db/schema/identity.js';
import { DomainError, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { rupeesText, summaryLineOf, summaryText, type SummaryLine } from './text.js';

export const NOTIFICATION_SEVERITIES = ['info', 'success', 'warning', 'critical'] as const;
export type Severity = (typeof NOTIFICATION_SEVERITIES)[number];

export interface NewNotification {
  kind: string;
  severity?: Severity;
  title: string;
  body?: string | null;
  /** In-app path of the record (deep link). */
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** Same key to the same user twice is dropped (e.g. one expiry alert per threshold). */
  dedupeKey?: string | null;
}

/** Sends a notification to each user (duplicates by dedupe key are skipped). Returns how many were written. */
export async function notify(db: DbOrTx, userIds: readonly string[], n: NewNotification): Promise<number> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return 0;
  const rows = await db
    .insert(notifications)
    .values(
      ids.map((userId) => ({
        userId,
        kind: n.kind,
        severity: n.severity ?? 'info',
        title: n.title.slice(0, 200),
        body: n.body?.slice(0, 1000) ?? null,
        link: n.link ?? null,
        entityType: n.entityType ?? null,
        entityId: n.entityId ?? null,
        dedupeKey: n.dedupeKey ?? null,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  return rows.length;
}

/**
 * Active users holding any of `roles`. With `projectId`, supervisors are kept only when they
 * are assigned to that project (office roles see every project).
 */
export async function activeUsersWithRoles(db: DbOrTx, roles: readonly Role[], projectId?: string | null): Promise<string[]> {
  if (roles.length === 0) return [];
  const rows = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, [...roles])));
  const supervisors = rows.filter((r) => r.role === 'supervisor').map((r) => r.id);
  let onProject = new Set<string>();
  if (supervisors.length > 0 && projectId) {
    onProject = new Set(
      (
        await db
          .select({ userId: userProjects.userId })
          .from(userProjects)
          .where(and(eq(userProjects.projectId, projectId), inArray(userProjects.userId, supervisors)))
      ).map((r) => r.userId),
    );
  }
  return rows.filter((r) => r.role !== 'supervisor' || (projectId ? onProject.has(r.id) : false)).map((r) => r.id);
}

/** Display name of each workflow document type (types added later fall back to their id). */
const DOC_LABEL: Record<string, string> = {
  voucher: 'Voucher',
  purchase_bill: 'Purchase bill',
  sales_invoice: 'Sales invoice',
  wage_sheet: 'Wage sheet',
  indent: 'Indent',
  purchase_order: 'Purchase order',
  grn: 'Delivery (GRN)',
  vendor_verification: 'Vendor visit',
};
export const docLabel = (t: string) => DOC_LABEL[t] ?? t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** In-app path of each document type's detail screen (other streams' types fall back to the approvals inbox). */
const DOC_PATH: Record<string, string> = {
  voucher: '/vouchers/',
  purchase_bill: '/bills/',
  sales_invoice: '/invoices/',
  wage_sheet: '/labour/wage-sheets/',
  indent: '/indents/',
  purchase_order: '/purchase-orders/',
  grn: '/deliveries/',
};
export const docLink = (t: string, id: string) => (DOC_PATH[t] ? `${DOC_PATH[t]}${id}` : '/approvals');

async function hasActiveManager(db: DbOrTx): Promise<boolean> {
  return (await db.select({ id: users.id }).from(users).where(and(eq(users.role, 'manager'), eq(users.active, true))).limit(1)).length > 0;
}

/**
 * The users who must act next on a document now in `status`: the same people the approval inbox
 * would list it for (owners and managers allowed by the maker-checker rules, never its creator
 * unless the owner may self-approve; the owner hears about submitted documents only when a
 * manager made them or there is no active manager to verify).
 */
export async function nextApprovers(
  db: DbOrTx,
  docType: DocType,
  doc: { status: DocStatus; createdBy: string; amountPaise?: number; rules?: Partial<TransitionContext>; ownerStep?: boolean },
): Promise<string[]> {
  const action = pendingAction(docType, doc.status);
  if (!action) return [];
  const [creator] = await db.select({ role: users.role }).from(users).where(eq(users.id, doc.createdBy));
  if (!creator) return [];
  const candidates = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, ['owner', 'manager'])));
  const ownerSelfApprove = (await getSetting<boolean>(db, 'approval.owner_self_approve')) === true;
  const threshold = (await getSetting<number | null>(db, 'po.owner_approval_threshold_paise').catch(() => null)) ?? null;
  const ownerVerifiesAll = !(await hasActiveManager(db));
  return candidates
    .filter((u) => {
      const isCreator = u.id === doc.createdBy;
      if (u.role === 'manager' && isCreator) return false;
      if (u.role === 'owner' && doc.status === 'submitted' && creator.role !== 'manager' && !ownerVerifiesAll && !doc.ownerStep) return false;
      return checkDocTransition(docType, u.role, action, {
        status: doc.status,
        isCreator,
        creatorRole: creator.role,
        ownerSelfApprove,
        amountPaise: doc.amountPaise,
        ownerApprovalThresholdPaise: typeof threshold === 'number' ? threshold : null,
        ...doc.rules,
      }).ok;
    })
    .map((u) => u.id);
}

const ACTION_PAST: Record<string, string> = { approve: 'approved', reject: 'sent back', cancel: 'cancelled', verify: 'verified' };

/** Notifies approvers of documents waiting for them, and creators of decisions on their documents. */
async function onWorkflowStep(tx: DbOrTx, e: TransitionEvent): Promise<void> {
  const def = getDocType(e.type);
  const summary = e.to === 'submitted' || e.to === 'verified' ? (await def.listByStatus(tx, [e.to])).find((d) => d.id === e.doc.id) : undefined;
  const label = docLabel(e.type);
  const link = docLink(e.type, e.doc.id);
  const what = summary ? `${summary.narration}${summary.amountPaise ? ` · ${rupeesText(summary.amountPaise)}` : ''}` : null;

  if (e.to === 'submitted' || e.to === 'verified') {
    const next = pendingAction(e.type, e.to);
    // The type's own rules (a quotation's discount against the managers' limit) decide who may act, as in the inbox.
    const rules = summary?.rules ?? (await def.load(tx, e.doc.id))?.rules;
    const approvers = (
      await nextApprovers(tx, e.type, { status: e.to, createdBy: e.doc.createdBy, amountPaise: summary?.amountPaise ?? e.doc.amountPaise, rules, ownerStep: summary?.ownerStep })
    ).filter(
      (id) => id !== e.actor.id,
    );
    await notify(tx, approvers, {
      kind: 'approval_request',
      severity: 'info',
      title: `${label} waiting for you to ${next ?? 'act'}`,
      body: what,
      link,
      entityType: e.type,
      entityId: e.doc.id,
    });
  }
  if (['approve', 'reject', 'cancel', 'verify'].includes(e.action) && e.doc.createdBy !== e.actor.id) {
    const severity: Severity = e.action === 'approve' ? 'success' : e.action === 'verify' ? 'info' : 'warning';
    const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, e.actor.id));
    await notify(tx, [e.doc.createdBy], {
      kind: 'approval_decision',
      severity,
      title: `Your ${label.toLowerCase()} was ${ACTION_PAST[e.action]}${e.docNo && e.action === 'approve' ? ` (${e.docNo})` : ''}`,
      body: [actor ? `By ${actor.name}` : null, e.comment ? `“${e.comment}”` : null].filter(Boolean).join(' · ') || null,
      link,
      entityType: e.type,
      entityId: e.doc.id,
    });
  }
}

onTransition(onWorkflowStep);

// Preserve the database microseconds. JavaScript Date truncates them, and
// a single notification batch can contain dozens of identical timestamps.
const cursor = z.string().max(72).transform(value => value.split('~'))
  .pipe(z.tuple([z.string().datetime({ precision: 6 }).refine(value => /^[0-9]{4}-/.test(value) && !value.startsWith('0000-')), z.string().uuid()]));
const listQuery = z.object({
  filter: z.enum(['all', 'unread']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  /** Older than this time (paging), ISO timestamp. */
  before: z.string().datetime({ offset: true }).optional(),
  cursor: cursor.optional(),
  kind: z.string().max(40).optional(),
}).refine(q => !q.cursor || !q.before, 'Use one page boundary.');
const idParams = z.object({ id: z.string().uuid() });

export async function unreadCount(db: DbOrTx, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), notificationScope(userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

/** The caller's own notifications: list, unread count, mark one or all read. */
export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  const signedIn = { preHandler: app.authenticate };

  app.get('/api/notifications', signedIn, async (req) => {
    const q = listQuery.parse(req.query);
    const rows = await app.db
      .select({
        id: notifications.id,
        kind: notifications.kind,
        severity: notifications.severity,
        title: notifications.title,
        body: notifications.body,
        link: notifications.link,
        entityType: notifications.entityType,
        entityId: notifications.entityId,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
        position: sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, req.user.id), notificationScope(req.user.id),
          q.filter === 'unread' ? isNull(notifications.readAt) : undefined,
          q.before ? lt(notifications.createdAt, new Date(q.before)) : undefined,
          q.cursor ? sql`(${notifications.createdAt}, ${notifications.id}) < (${q.cursor[0]}::timestamptz, ${q.cursor[1]}::uuid)` : undefined,
          q.kind ? eq(notifications.kind, q.kind) : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(q.limit + 1);
    const last = rows.length > q.limit ? rows[q.limit - 1] : undefined;
    return {
      items: rows.slice(0, q.limit).map(({ position: _position, ...row }) => row),
      hasMore: !!last,
      nextCursor: last ? last.position + '~' + last.id : null,
      unreadCount: await unreadCount(app.db, req.user.id),
    };
  });

  /**
   * Today's summary of open escalations, as plain text to share on WhatsApp. Each person sees
   * only the tickets they may see: a supervisor's has their own sites and no money.
   */
  app.get('/api/alerts/summary-text', signedIn, async (req) => {
    const rows = await app.db
      .select({ source: escalationTickets.source, entityId: escalationTickets.entityId, code: projects.code })
      .from(escalationTickets)
      .leftJoin(projects, eq(projects.id, escalationTickets.projectId))
      .where(and(eq(escalationTickets.status, 'open'), ticketVisibility(req.user.id)))
      .orderBy(projects.code);
    const lines = new Map<string, SummaryLine>();
    for (const r of rows) {
      const key = summaryLineOf(r.source, r.entityId);
      const line = lines.get(key) ?? { source: key, count: 0 };
      line.count++;
      if (r.source === 'dpr_missing' && r.code) line.codes = [...new Set([...(line.codes ?? []), r.code])];
      lines.set(key, line);
    }
    const demands = lines.get('demand_overdue');
    if (demands) {
      const ids = new Set(rows.filter((r) => r.source === 'demand_overdue').map((r) => r.entityId));
      demands.amountPaise = (await openInvoices(app.db)).filter((o) => ids.has(o.id)).reduce((s, o) => s + o.outstandingPaise, 0);
    }
    return { text: summaryText([...lines.values()]) };
  });

  /**
   * Pass 11, 4.7 (research D2): how many approvals and open tickets wait for this person, for the
   * tab title and the installed app's icon. Counts only: no names, no amounts. A supervisor
   * approves nothing and counts the tickets of his own sites.
   */
  app.get('/api/alerts/waiting-count', signedIn, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const approvals = req.user.role === 'supervisor' ? 0 : (await inboxFor(app.db, req.user)).length;
    const [t] = await app.db
      .select({ n: sql<number>`count(*)::int` })
      .from(escalationTickets)
      .where(and(eq(escalationTickets.status, 'open'), ticketVisibility(req.user.id)));
    const tickets = t?.n ?? 0;
    return { approvals, tickets, total: approvals + tickets };
  });

  app.get('/api/notifications/unread-count', signedIn, async (req) => ({ count: await unreadCount(app.db, req.user.id) }));

  app.post('/api/notifications/:id/read', signedIn, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, now())` })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.user.id), notificationScope(req.user.id)))
      .returning({ id: notifications.id, readAt: notifications.readAt });
    if (!row) throw new DomainError('NOTIFICATION_NOT_FOUND', 404, 'Notification not found');
    return { ...row, unreadCount: await unreadCount(app.db, req.user.id) };
  });

  const markAll = z.object({ expectedOperatorId: z.string().uuid().optional() }).strict();
  app.post('/api/notifications/read-all', signedIn, async (req) => {
    const { expectedOperatorId } = markAll.parse(req.body ?? {});
    if (expectedOperatorId && expectedOperatorId.toLowerCase() !== req.user.id) {
      throw conflict('NOTIFICATION_OPERATOR_CHANGED');
    }
    const done = await app.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, req.user.id), notificationScope(req.user.id), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { marked: done.length, unreadCount: await unreadCount(app.db, req.user.id) };
  });
}
