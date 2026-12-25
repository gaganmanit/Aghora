import { documentViewers, pendingDocumentHandoffs, ticketScope } from '../dms/visibility.js';
/**
 * Escalation matrix (M12).
 *
 * Hook interface for other modules
 * --------------------------------
 * 1. Watch something with SLA rules: call `registerEscalationSource(id, source)` once at module
 *    load. `source.list(db, rule, now)` returns every item that is currently pending, each with
 *    the time it became pending (`since`). Owners then add rules for that source in the
 *    Escalations screen (hours and roles per level). The evaluator opens a ticket when an item
 *    passes level 1, raises it as it passes levels 2 and 3 (notifying that level's role), and
 *    resolves it once the item no longer appears in the list.
 * 2. Raise or clear a one-off exception without a rule: `raiseEscalation(db, {...})` /
 *    `resolveEscalation(db, source, entityType, entityId)`.
 * 3. Run something on every evaluation (e.g. expiry reminders): `registerEvaluatorStep(name, fn)`.
 *
 * The evaluator runs in-process: on a timer started by the server (setting
 * `escalation.interval_minutes`, 0 = off) and on request (POST /api/escalations/evaluate).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, inArray, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { can, DOC_TYPES, ESCALATION_SOURCE_LABEL, escalationRuleSchema, pendingAction, type DocStatus, type Role } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { getDocType, isRegisteredDocType } from '../approvals/workflow.js';
import type { Db, DbOrTx } from '../db/client.js';
import { escalationRules, escalationTickets } from '../db/schema/alerts.js';
import { approvalActions } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { activeUsersWithRoles, docLabel, docLink, notify } from './notifications.js';
import { siteAndMoneySources } from './siteAndMoneySources.js';

export type EscalationRule = typeof escalationRules.$inferSelect;

export interface EscalationItem {
  entityType: string;
  entityId: string;
  title: string;
  link: string | null;
  projectId: string | null;
  /** When it became pending; the rule's hours count from here. */
  since: Date;
}

export interface EscalationSource {
  label: string;
  /** Items pending now; `rule.condition` may narrow them (meaning is the source's). */
  list(db: DbOrTx, rule: EscalationRule, now: Date): Promise<EscalationItem[]>;
}

const sources = new Map<string, EscalationSource>();
const steps = new Map<string, (db: Db, now: Date) => Promise<number>>();

export function registerEscalationSource(id: string, source: EscalationSource): void {
  sources.set(id, source);
}

export function escalationSources(): Array<{ id: string; label: string }> {
  return [...sources.entries()].map(([id, s]) => ({ id, label: s.label ?? ESCALATION_SOURCE_LABEL[id] ?? id }));
}

/** Runs on every evaluation; returns how many alerts it sent. */
export function registerEvaluatorStep(name: string, fn: (db: Db, now: Date) => Promise<number>): void {
  steps.set(name, fn);
}

const HOUR = 3_600_000;

/** The level an item of this age has reached (0: still within the SLA). */
export function levelFor(rule: Pick<EscalationRule, 'level1Hours' | 'level2Hours' | 'level3Hours'>, ageHours: number): 0 | 1 | 2 | 3 {
  if (ageHours >= rule.level3Hours) return 3;
  if (ageHours >= rule.level2Hours) return 2;
  if (ageHours >= rule.level1Hours) return 1;
  return 0;
}

const roleAt = (rule: EscalationRule, level: number) => [rule.level1Role, rule.level2Role, rule.level3Role][level - 1] as Role;

async function alertLevel(db: DbOrTx, ticket: Pick<typeof escalationTickets.$inferSelect, 'id' | 'title' | 'link' | 'projectId' | 'entityType' | 'entityId'>, rule: EscalationRule, level: number, ageHours: number) {
  const role = roleAt(rule, level);
  const holders = (r: Role) => (ticket.entityType === 'dms_document' ? documentViewers(db, ticket.entityId, r) : activeUsersWithRoles(db, [r], ticket.projectId));
  let recipients = await holders(role);
  // Pass 11, 4.6 (research D1): a level whose role has nobody active goes to the active owners.
  let note = '';
  if (recipients.length === 0 && role !== 'owner') {
    recipients = await holders('owner');
    note = ` (no active ${role}: sent to the owner)`;
  }
  return notify(db, recipients, {
    kind: 'escalation',
    severity: level >= 3 ? 'critical' : 'warning',
    title: `Escalation level ${level}: ${ticket.title}${note}`,
    body: `${rule.name} · pending ${ageHours >= 48 ? `${Math.floor(ageHours / 24)} days` : `${Math.floor(ageHours)} hours`}`,
    link: ticket.link ?? '/escalations',
    entityType: 'escalation_ticket',
    entityId: ticket.id,
    dedupeKey: `esc:${ticket.id}:L${level}`,
  });
}

export interface EvaluationResult {
  rules: number;
  opened: number;
  escalated: number;
  resolved: number;
  alerts: number;
  ranAt: string;
}

const running = new WeakMap<Db, Promise<EvaluationResult>>();

/** Coalesce an in-process timer and a simultaneous manual request for the same database. */
export function evaluateEscalations(db: Db, now = new Date()): Promise<EvaluationResult> {
  const active = running.get(db);
  if (active) return active;
  const next = runEvaluation(db, now).finally(() => {
    running.delete(db);
  });
  running.set(db, next);
  return next;
}

async function runEvaluation(db: Db, now: Date): Promise<EvaluationResult> {
  const out: EvaluationResult = { rules: 0, opened: 0, escalated: 0, resolved: 0, alerts: 0, ranAt: now.toISOString() };
  const rules = await db.select({ id: escalationRules.id }).from(escalationRules).where(eq(escalationRules.active, true));
  for (const { id } of rules) {
    await db.transaction(async (tx) => {
      // Timers on separate instances and a manual check may overlap. Serialize each rule
      // before listing its items, and honour any change made while waiting for the lock.
      const [rule] = await tx.select().from(escalationRules).where(eq(escalationRules.id, id)).for('update');
      if (!rule?.active) return;
      const source = sources.get(rule.source);
      if (!source) return;
      out.rules++;
      const items = await source.list(tx, rule, now);
      const open = await tx
        .select()
        .from(escalationTickets)
        .where(and(eq(escalationTickets.ruleId, rule.id), eq(escalationTickets.status, 'open')));
      const openByKey = new Map(open.map((t) => [`${t.entityType}:${t.entityId}`, t]));
      const seen = new Set<string>();
      const unchanged = new Map<string, { ticket: typeof open[number]; ageHours: number }>();
      for (const item of items) {
        const key = `${item.entityType}:${item.entityId}`;
        const ageHours = (now.getTime() - item.since.getTime()) / HOUR;
        const level = levelFor(rule, ageHours);
        if (level > 0 || item.entityType !== 'dms_document') seen.add(key);
        if (level === 0) continue;
        const existing = openByKey.get(key);
        if (!existing) {
          const [t] = await tx
            .insert(escalationTickets)
            .values({
              ruleId: rule.id,
              source: rule.source,
              entityType: item.entityType,
              entityId: item.entityId,
              title: item.title,
              link: item.link,
              projectId: item.projectId,
              since: item.since,
              level,
              escalatedAt: now,
            })
            .returning();
          out.opened++;
          out.alerts += await alertLevel(tx, t!, rule, level, ageHours);
        } else if (item.entityType === 'dms_document' && item.since.getTime() !== existing.since.getTime()) {
          // Reconcile pre-upgrade cases timed from the start of the expiry date.
          await tx.update(escalationTickets).set({ since: item.since, level, title: item.title, escalatedAt: now }).where(eq(escalationTickets.id, existing.id));
          if (level > existing.level) {
            out.escalated++;
            out.alerts += await alertLevel(tx, { ...existing, title: item.title }, rule, level, ageHours);
          }
        } else if (level > existing.level) {
          await tx.update(escalationTickets).set({ level, escalatedAt: now, title: item.title }).where(eq(escalationTickets.id, existing.id));
          out.escalated++;
          out.alerts += await alertLevel(tx, { ...existing, title: item.title }, rule, level, ageHours);
        } else {
          if (existing.title !== item.title) {
            await tx.update(escalationTickets).set({ title: item.title }).where(eq(escalationTickets.id, existing.id));
          }
          if (item.entityType === 'dms_document' && existing.level === level) {
            unchanged.set(existing.id, { ticket: { ...existing, title: item.title }, ageHours });
          }
        }
      }
      // A new viewer can become responsible without a change in level. Keep the
      // ticket's age and acknowledgement. Recheck the audience at delivery too.
      if (unchanged.size) {
        for (const level of [1, 2, 3]) {
          const ids = Array.from(unchanged.values()).filter(x => x.ticket.level === level).map(x => x.ticket.id);
          for (const id of await pendingDocumentHandoffs(tx, ids, level, roleAt(rule, level))) {
            const { ticket, ageHours } = unchanged.get(id)!;
            out.alerts += await alertLevel(tx, ticket, rule, level, ageHours);
          }
        }
      }
      const cleared = open.filter((t) => !seen.has(`${t.entityType}:${t.entityId}`)).map((t) => t.id);
      if (cleared.length > 0) {
        await tx
          .update(escalationTickets)
          .set({ status: 'resolved', resolvedAt: now, resolution: 'Cleared: no longer pending' })
          .where(inArray(escalationTickets.id, cleared));
        out.resolved += cleared.length;
      }
    });
  }
  for (const fn of steps.values()) out.alerts += await fn(db, now);
  return out;
}

/** Opens (or raises) a ticket without a rule, alerting the given roles. */
export async function raiseEscalation(
  db: DbOrTx,
  e: { source: string; entityType: string; entityId: string; title: string; link?: string | null; projectId?: string | null; level: 1 | 2 | 3; roles: Role[]; since?: Date },
): Promise<string> {
  const [existing] = await db
    .select()
    .from(escalationTickets)
    .where(and(sql`${escalationTickets.ruleId} is null`, eq(escalationTickets.entityType, e.entityType), eq(escalationTickets.entityId, e.entityId), eq(escalationTickets.status, 'open')));
  let id = existing?.id;
  if (existing && existing.level >= e.level) return existing.id;
  if (existing) await db.update(escalationTickets).set({ level: e.level, escalatedAt: new Date() }).where(eq(escalationTickets.id, existing.id));
  else {
    const [t] = await db
      .insert(escalationTickets)
      .values({ source: e.source, entityType: e.entityType, entityId: e.entityId, title: e.title, link: e.link ?? null, projectId: e.projectId ?? null, since: e.since ?? new Date(), level: e.level })
      .returning({ id: escalationTickets.id });
    id = t!.id;
  }
  await notify(db, await activeUsersWithRoles(db, e.roles, e.projectId), {
    kind: 'escalation',
    severity: e.level >= 3 ? 'critical' : 'warning',
    title: `Escalation level ${e.level}: ${e.title}`,
    link: e.link ?? '/escalations',
    entityType: 'escalation_ticket',
    entityId: id!,
    dedupeKey: `esc:${id}:L${e.level}`,
  });
  return id!;
}

/** Resolves open tickets of an item (rule-based or not). */
export async function resolveEscalation(db: DbOrTx, entityType: string, entityId: string, resolution = 'Resolved'): Promise<number> {
  const rows = await db
    .update(escalationTickets)
    .set({ status: 'resolved', resolvedAt: new Date(), resolution })
    .where(and(eq(escalationTickets.entityType, entityType), eq(escalationTickets.entityId, entityId), eq(escalationTickets.status, 'open')))
    .returning({ id: escalationTickets.id });
  return rows.length;
}

// --- built-in source: documents waiting in the approval workflow --------------------------------

registerEscalationSource('approval_pending', {
  label: ESCALATION_SOURCE_LABEL.approval_pending!,
  async list(db, rule) {
    const types = DOC_TYPES.filter((t) => isRegisteredDocType(t) && (!rule.condition || rule.condition === t));
    const items: EscalationItem[] = [];
    for (const docType of types) {
      const docs = (await getDocType(docType).listByStatus(db, ['submitted', 'verified'])).filter((d) => pendingAction(docType, d.status as DocStatus));
      if (docs.length === 0) continue;
      // The SLA clock starts when the document entered its current status.
      const entered = new Map(
        (
          await db
            .select({ docId: approvalActions.docId, at: max(approvalActions.at) })
            .from(approvalActions)
            .where(and(eq(approvalActions.docType, docType), inArray(approvalActions.docId, docs.map((d) => d.id))))
            .groupBy(approvalActions.docId)
        ).map((r) => [r.docId, r.at]),
      );
      for (const d of docs) {
        const next = pendingAction(docType, d.status);
        items.push({
          entityType: docType,
          entityId: d.id,
          title: `${docLabel(docType)} awaiting ${next === 'verify' ? 'verification' : 'approval'}: ${d.narration}`,
          link: docLink(docType, d.id),
          projectId: d.projectId,
          since: entered.get(d.id) ?? d.createdAt,
        });
      }
    }
    return items;
  },
});

// --- built-in sources: silent sites and overdue client demands (Pass 7) -----------------------

for (const [id, source] of Object.entries(siteAndMoneySources())) registerEscalationSource(id, source);

// --- routes ------------------------------------------------------------------------------------

const idParams = z.object({ id: z.string().uuid() });
const ticketQuery = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open') });

/** Keep matrix changes authorized until commit, before taking any rule or ticket locks. */
async function ruleManagerAudit(tx: DbOrTx, req: FastifyRequest) {
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, req.user.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (!can(current.role, 'escalations.manage')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to change escalation rules');
  return { ...auditContext(req), actor: { id: req.user.id, role: current.role } };
}

/** Escalation matrix: rules (owner edits; office roles read), tickets, and an on-demand evaluation. */
export async function escalationRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requireRole('owner', 'manager', 'accountant')];
  const managers = [app.authenticate, requirePermission('escalations.manage')];

  app.get('/api/escalations/sources', { preHandler: readers }, async () => escalationSources());

  app.get('/api/escalations/rules', { preHandler: readers }, async (req) => {
    const rules = await app.db.select().from(escalationRules).orderBy(asc(escalationRules.createdAt));
    const open = await app.db
      .select({ ruleId: escalationTickets.ruleId, n: sql<number>`count(*)::int` })
      .from(escalationTickets)
      .where(and(eq(escalationTickets.status, 'open'), ticketScope(req.user.id)))
      .groupBy(escalationTickets.ruleId);
    const byRule = new Map(open.map((o) => [o.ruleId, o.n]));
    // Pass 11, 4.6: roles of a rule with no active user; their alerts go to the owner.
    const filled = new Set(
      (await app.db.selectDistinct({ role: users.role }).from(users).where(eq(users.active, true))).map((u) => u.role as string),
    );
    return rules.map((r) => ({
      ...r,
      openTickets: byRule.get(r.id) ?? 0,
      unfilledRoles: [...new Set([r.level1Role, r.level2Role, r.level3Role])].filter((role) => !filled.has(role)),
    }));
  });

  const checkSource = (source: string) => {
    if (!sources.has(source)) throw new DomainError('UNKNOWN_SOURCE', 422, `Unknown escalation source: ${source}`);
  };

  app.post('/api/escalations/rules', { preHandler: managers }, async (req, reply) => {
    const body = escalationRuleSchema.parse(req.body);
    checkSource(body.source);
    const row = await app.db.transaction(async (tx) => {
      const audit = await ruleManagerAudit(tx, req);
      const [r] = await tx.insert(escalationRules).values({ ...body, condition: body.condition ?? null, createdBy: req.user.id }).returning();
      await writeAudit(tx, { ...audit, action: 'create', entity: 'escalation_rules', entityId: r!.id, after: r });
      return r!;
    });
    return reply.status(201).send({ ...row, openTickets: 0 });
  });

  app.put('/api/escalations/rules/:id', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = escalationRuleSchema.parse(req.body);
    checkSource(body.source);
    return app.db.transaction(async (tx) => {
      const audit = await ruleManagerAudit(tx, req);
      const [before] = await tx.select().from(escalationRules).where(eq(escalationRules.id, id)).for('update');
      if (!before) throw new DomainError('RULE_NOT_FOUND', 404, 'Escalation rule not found');
      const [after] = await tx
        .update(escalationRules)
        .set({ ...body, condition: body.condition ?? null, updatedAt: new Date() })
        .where(eq(escalationRules.id, id))
        .returning();
      if (!body.active) {
        await tx
          .update(escalationTickets)
          .set({ status: 'resolved', resolvedAt: new Date(), resolution: 'Rule turned off' })
          .where(and(eq(escalationTickets.ruleId, id), eq(escalationTickets.status, 'open')));
      }
      await writeAudit(tx, { ...audit, action: 'update', entity: 'escalation_rules', entityId: id, before, after });
      return after;
    });
  });

  app.get('/api/escalations/tickets', { preHandler: readers }, async (req) => {
    const q = ticketQuery.parse(req.query);
    const rows = await app.db
      .select({
        id: escalationTickets.id,
        ruleId: escalationTickets.ruleId,
        ruleName: escalationRules.name,
        source: escalationTickets.source,
        entityType: escalationTickets.entityType,
        entityId: escalationTickets.entityId,
        title: escalationTickets.title,
        link: escalationTickets.link,
        projectId: escalationTickets.projectId,
        since: escalationTickets.since,
        level: escalationTickets.level,
        status: escalationTickets.status,
        escalatedAt: escalationTickets.escalatedAt,
        acknowledgedAt: escalationTickets.acknowledgedAt,
        resolvedAt: escalationTickets.resolvedAt,
        resolution: escalationTickets.resolution,
      })
      .from(escalationTickets)
      .leftJoin(escalationRules, eq(escalationRules.id, escalationTickets.ruleId))
      .where(and(ticketScope(req.user.id), q.status === 'all' ? undefined : eq(escalationTickets.status, q.status)))
      .orderBy(desc(escalationTickets.level), asc(escalationTickets.since))
      .limit(500);
    return rows;
  });

  app.post('/api/escalations/tickets/:id/acknowledge', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db
      .update(escalationTickets)
      .set({ acknowledgedBy: req.user.id, acknowledgedAt: new Date() })
      .where(and(eq(escalationTickets.id, id), eq(escalationTickets.status, 'open'), ticketScope(req.user.id)))
      .returning();
    if (!row) throw new DomainError('TICKET_NOT_FOUND', 404, 'Open escalation not found');
    return row;
  });

  app.post('/api/escalations/evaluate', { preHandler: readers }, async () => evaluateEscalations(app.db));

  // Pass 8, 4.6: return and deposit due dates (loaded here, after this module, to register its source).
  const { statutoryDueRoutes } = await import('./statutoryDue.js');
  await app.register(statutoryDueRoutes);
}

/** Starts the periodic evaluator (server only, not tests); stops with the app. */
export function startEscalationTimer(app: FastifyInstance): void {
  let timer: NodeJS.Timeout | null = null;
  const schedule = async () => {
    const minutes = await getSetting<number>(app.db, 'escalation.interval_minutes').catch(() => 15);
    timer = setTimeout(
      () => {
        if (minutes > 0) evaluateEscalations(app.db).catch((err: unknown) => app.log.error({ err }, 'escalation evaluation failed'));
        void schedule();
      },
      Math.max(1, minutes || 15) * 60_000,
    );
    timer.unref();
  };
  void schedule();
  app.addHook('onClose', async () => {
    if (timer) clearTimeout(timer);
  });
}
