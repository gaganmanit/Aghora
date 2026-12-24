import type { FastifyInstance } from 'fastify';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { can, ERROR_MESSAGES, fyOf, monthSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { fiscalPeriods } from '../db/schema/accounting.js';
import { DomainError } from '../errors.js';

/** Throws 422 BAD_DATE unless `date` is a real calendar date as YYYY-MM-DD. */
export function assertDate(date: string): void {
  try {
    fyOf(date);
  } catch {
    throw new DomainError('BAD_DATE', 422, `Invalid date: ${String(date)}`);
  }
}

/**
 * Postings and period locks of the same month are serialised with an advisory lock on
 * (hashtext('fiscal_periods'), yyyymm): postings take it shared (they never block each
 * other), a lock takes it exclusive. So a lock waits for postings already in flight in
 * that month, and postings that start after it see the lock. Needs READ COMMITTED
 * (the default), so the read after the wait sees the committed lock.
 */
function monthLockKey(month: string): number {
  return Number(month.slice(0, 4)) * 100 + Number(month.slice(5, 7));
}

/** Throws 422 PERIOD_LOCKED if the month of `date` is locked. Call inside the posting transaction. */
export async function assertPeriodOpen(tx: Tx, date: string): Promise<void> {
  assertDate(date);
  const month = `${date.slice(0, 7)}-01`;
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtext('fiscal_periods'), ${monthLockKey(month)}::int)`,
  );
  const [row] = await tx
    .select({ lockedAt: fiscalPeriods.lockedAt })
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.month, month));
  if (row?.lockedAt) {
    throw new DomainError('PERIOD_LOCKED', 422, `${date.slice(0, 7)} is locked; nothing can be posted in it`);
  }
}

/**
 * Pass 10, 1.1: `date` when its month is open, else the first day of the first later month that
 * is not locked. A late bill is posted there; no month is unlocked for it.
 */
export async function firstOpenDay(db: DbOrTx, date: string): Promise<string> {
  assertDate(date);
  const locked = new Set(
    (
      await db
        .select({ month: sql<string>`to_char(${fiscalPeriods.month}, 'YYYY-MM')` })
        .from(fiscalPeriods)
        .where(and(isNotNull(fiscalPeriods.lockedAt), sql`${fiscalPeriods.month} >= ${`${date.slice(0, 7)}-01`}::date`))
    ).map((r) => r.month),
  );
  let month = date.slice(0, 7);
  if (!locked.has(month)) return date;
  while (locked.has(month)) {
    const [y, m] = month.split('-').map(Number) as [number, number];
    month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  return `${month}-01`;
}

type PeriodRow = typeof fiscalPeriods.$inferSelect;

function periodDto(row: PeriodRow) {
  return { month: row.month.slice(0, 7), lockedAt: row.lockedAt, lockedBy: row.lockedBy };
}

const monthParams = z.object({ month: monthSchema });
const firstOpenQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export async function periodRoutes(app: FastifyInstance): Promise<void> {
  /** Locked months, oldest first. */
  app.get('/api/periods', { preHandler: app.authenticate }, async () => {
    const rows = await app.db
      .select()
      .from(fiscalPeriods)
      .where(isNotNull(fiscalPeriods.lockedAt))
      .orderBy(fiscalPeriods.month);
    return rows.map(periodDto);
  });

  /** Pass 10, 1.1: the first day a document dated `date` can be posted on (bill and voucher makers). */
  app.get('/api/periods/first-open', { preHandler: app.authenticate }, async (req) => {
    if (!can(req.user.role, 'bills.create') && !can(req.user.role, 'vouchers.create')) {
      throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    }
    const { date } = firstOpenQuery.parse(req.query);
    return { date: await firstOpenDay(app.db, date) };
  });

  app.post(
    '/api/periods/:month/lock',
    { preHandler: [app.authenticate, requirePermission('periods.lock')] },
    async (req) => {
      const { month } = monthParams.parse(req.params);
      const first = `${month}-01`;
      return app.db.transaction(async (tx) => {
        // Waits for in-flight postings in this month (see monthLockKey).
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fiscal_periods'), ${monthLockKey(first)}::int)`);
        // Pass 8, 4.8: a month with documents not yet posted is locked by the owner only (they can
        // then not be posted with a date in it). Loaded late: the workflow registry imports postings.
        if (req.user.role !== 'owner') {
          const { openDocumentCount } = await import('../analytics/monthClose.js');
          if ((await openDocumentCount(tx, month)) > 0) throw new DomainError('OPEN_DOCUMENTS_OWNER_LOCKS', 409, ERROR_MESSAGES.OPEN_DOCUMENTS_OWNER_LOCKS);
        }
        const [row] = await tx
          .insert(fiscalPeriods)
          .values({ month: first, lockedAt: sql`now()`, lockedBy: req.user.id })
          .onConflictDoUpdate({
            target: fiscalPeriods.month,
            set: { lockedAt: sql`now()`, lockedBy: req.user.id },
            setWhere: isNull(fiscalPeriods.lockedAt),
          })
          .returning();
        if (!row) throw new DomainError('PERIOD_ALREADY_LOCKED', 409, `${month} is already locked`);
        const after = periodDto(row);
        await writeAudit(tx, { ...auditContext(req), action: 'lock', entity: 'fiscal_periods', entityId: month, after });
        return after;
      });
    },
  );

  app.post('/api/periods/:month/unlock', { preHandler: [app.authenticate, requireRole('owner')] }, async (req) => {
    const { month } = monthParams.parse(req.params);
    return app.db.transaction(async (tx) => {
      const [row] = await tx
        .update(fiscalPeriods)
        .set({ lockedAt: null, lockedBy: null })
        .where(and(eq(fiscalPeriods.month, `${month}-01`), isNotNull(fiscalPeriods.lockedAt)))
        .returning();
      if (!row) throw new DomainError('PERIOD_NOT_LOCKED', 409, `${month} is not locked`);
      const after = periodDto(row);
      await writeAudit(tx, { ...auditContext(req), action: 'unlock', entity: 'fiscal_periods', entityId: month, after });
      return after;
    });
  });
}
