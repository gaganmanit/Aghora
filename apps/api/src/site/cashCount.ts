import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { cashCountSchema, ERROR_MESSAGES, SITE_IMPREST_ACCOUNT, type CashCount } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { siteCashCounts, siteCashEntries } from '../db/schema/site.js';
import { conflict, DomainError } from '../errors.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';
import { cashHeld } from './siteCash.js';

/** Site cash recorded on site and not yet approved (any kind), which the books do not show yet. */
export async function spendsWaiting(db: DbOrTx, projectId: string): Promise<number> {
  const [row] = await db
    .select({ paise: sql<string>`coalesce(sum(${siteCashEntries.amountPaise}), 0)::text` })
    .from(siteCashEntries)
    // Pass 13, 1.2: a spend from the supervisor's own UPI never came from the site's cash.
    .where(and(eq(siteCashEntries.projectId, projectId), eq(siteCashEntries.paidFrom, 'site_cash'), inArray(siteCashEntries.status, ['draft', 'submitted', 'verified'])));
  return Number(row?.paise ?? 0);
}

const countColumns = {
  id: siteCashCounts.id,
  projectId: siteCashCounts.projectId,
  projectCode: projects.code,
  countedOn: siteCashCounts.countedOn,
  bookPaise: siteCashCounts.bookPaise,
  countedPaise: siteCashCounts.countedPaise,
  differencePaise: siteCashCounts.differencePaise,
  reason: siteCashCounts.reason,
  countedBy: siteCashCounts.countedBy,
  countedByName: users.name,
  createdAt: siteCashCounts.createdAt,
};

async function countView(db: DbOrTx, id: string) {
  const [row] = await db
    .select(countColumns)
    .from(siteCashCounts)
    .innerJoin(projects, eq(projects.id, siteCashCounts.projectId))
    .innerJoin(users, eq(users.id, siteCashCounts.countedBy))
    .where(eq(siteCashCounts.id, id));
  const waiting = await spendsWaiting(db, row!.projectId);
  return { ...row!, spendsWaitingPaise: waiting, spendsWaitingText: `Spends waiting for approval: ${rupeesText(waiting)}` };
}
export type CashCountView = Awaited<ReturnType<typeof countView>>;

/**
 * Pass 10, 3.5 (research R2, ruling 4): the cash counted at a site, against the books. The book
 * figure is the site's 1160 balance (`cashHeld`) on the count date, read under a lock on the site's counts; the
 * count, the book figure and the difference (counted − book) are stored. A difference needs a
 * reason (422 CASH_COUNT_REASON). It records and never posts: the accountant books a shortage or
 * an excess with an ordinary voucher that the owner approves. A retry with the same request id
 * returns the first count; the same id with other figures is refused (409 REQUEST_CHANGED). The
 * reply says what is recorded on site and not yet approved, so the supervisor sees why they differ.
 */
export async function recordCashCount(tx: Tx, input: CashCount, user: AuthUser, audit: AuditInfo = {}): Promise<{ count: CashCountView; replayed: boolean }> {
  assertProjectAccess(user, input.projectId);
  const reason = input.reason?.trim() || null;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ actorId: user.id.toLowerCase(), projectId: input.projectId, countedOn: input.countedOn, countedPaise: input.countedPaise, reason }))
    .digest('hex');
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('site_cash_count'), hashtext(${`${user.id.toLowerCase()}:${input.requestId}`}))`);
  const [first] = await tx
    .select({ id: siteCashCounts.id, fingerprint: siteCashCounts.requestFingerprint })
    .from(siteCashCounts)
    .where(and(eq(siteCashCounts.countedBy, user.id), eq(siteCashCounts.requestId, input.requestId)));
  if (first) {
    if (first.fingerprint !== fingerprint) throw conflict('CASH_COUNT_REQUEST_CHANGED', 'REQUEST_CHANGED');
    return { count: await countView(tx, first.id), replayed: true };
  }
  const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (input.countedOn > todayIst()) throw new DomainError('BAD_DATE', 422, 'A count cannot be dated after today');
  // The site's cash ledger is read once, with the site's counts serialised.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`site_cash_count:${input.projectId}`}))`);
  // Review M-1: the books on the count's own date, not today's.
  const book = await cashHeld(tx, input.projectId, input.countedOn);
  const difference = input.countedPaise - book;
  if (difference !== 0 && (!reason || reason.length < 5)) throw new DomainError('CASH_COUNT_REASON', 422, ERROR_MESSAGES.CASH_COUNT_REASON);
  const [row] = await tx
    .insert(siteCashCounts)
    .values({
      projectId: input.projectId,
      countedOn: input.countedOn,
      bookPaise: book,
      countedPaise: input.countedPaise,
      differencePaise: difference,
      reason,
      requestId: input.requestId,
      requestFingerprint: fingerprint,
      countedBy: user.id,
    })
    .returning({ id: siteCashCounts.id });
  const view = await countView(tx, row!.id);
  await writeAudit(tx, {
    actor: { id: user.id, role: user.role }, ...audit, action: 'count', entity: 'site_cash_counts', entityId: row!.id,
    after: { projectId: input.projectId, projectCode: project.code, countedOn: input.countedOn, bookPaise: book, countedPaise: input.countedPaise, differencePaise: difference, reason },
  });
  return { count: view, replayed: false };
}

/** Counts newest first, at most 100 (a supervisor's own sites; the office every site). */
export async function listCashCounts(db: DbOrTx, f: { projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  return db
    .select(countColumns)
    .from(siteCashCounts)
    .innerJoin(projects, eq(projects.id, siteCashCounts.projectId))
    .innerJoin(users, eq(users.id, siteCashCounts.countedBy))
    .where(and(f.projectId ? eq(siteCashCounts.projectId, f.projectId) : undefined, f.projectIds ? inArray(siteCashCounts.projectId, f.projectIds) : undefined))
    .orderBy(desc(siteCashCounts.countedOn), desc(siteCashCounts.createdAt))
    .limit(100);
}

/**
 * Pass 10, 3.5, for month close: active sites whose site cash (1160) at the month end is not
 * zero and that have no count dated in the month, by code.
 */
export async function sitesNotCounted(db: DbOrTx, from: string, to: string): Promise<Array<{ projectId: string; code: string; bookPaise: number }>> {
  const result = await db.execute<{ project_id: string; code: string; paise: string }>(sql`
    select p.id as project_id, p.code, sum(l.debit_paise - l.credit_paise)::text as paise
    from journal_lines l
    join journal_entries e on e.id = l.entry_id
    join accounts a on a.id = l.account_id
    join projects p on p.id = l.project_id
    where a.system_key = ${SITE_IMPREST_ACCOUNT} and e.date <= ${to}::date and p.status = 'active'
      and not exists (select 1 from site_cash_counts c where c.project_id = p.id and c.counted_on between ${from}::date and ${to}::date)
    group by p.id, p.code
    having sum(l.debit_paise - l.credit_paise) <> 0
    order by p.code`);
  return result.rows.map((r) => ({ projectId: r.project_id, code: r.code, bookPaise: Number(r.paise) }));
}

const listQuery = z.object({ projectId: z.string().uuid().optional() }).strict();

/** POST /api/site-cash/counts (site_cash.record, the user's own sites) and GET /api/site-cash/counts. */
export async function cashCountRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/site-cash/counts', { preHandler: [app.authenticate, requirePermission('site_cash.record')] }, async (req, reply) => {
    const body = cashCountSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const out = await app.db.transaction((tx) => recordCashCount(tx, body, req.user, audit));
    return reply.status(out.replayed ? 200 : 201).send(out.count);
  });

  app.get('/api/site-cash/counts', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = listQuery.parse(req.query);
    if (q.projectId) assertProjectAccess(req.user, q.projectId);
    const sup = req.user.role === 'supervisor';
    const rows = await listCashCounts(app.db, { projectId: q.projectId, projectIds: sup ? req.user.projectIds : undefined });
    const waiting = q.projectId ? await spendsWaiting(app.db, q.projectId) : null;
    return { rows, ...(waiting !== null ? { spendsWaitingPaise: waiting } : {}) };
  });
}
