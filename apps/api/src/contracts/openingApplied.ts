import { eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { workOrderOpeningAdvances } from '../db/schema/contracts.js';

/**
 * Pass 12, 4.3: the opening advances applied to a work order: their total, the largest recovery share
 * among them (used when the order's own share is 0), and each one.
 */
export async function openingApplied(db: DbOrTx, woId: string) {
  const rows = await db
    .select({ id: workOrderOpeningAdvances.id, openingRowId: workOrderOpeningAdvances.openingRowId, amountPaise: workOrderOpeningAdvances.amountPaise, recoveryBps: workOrderOpeningAdvances.recoveryBps, appliedAt: workOrderOpeningAdvances.appliedAt })
    .from(workOrderOpeningAdvances)
    .where(eq(workOrderOpeningAdvances.workOrderId, woId))
    .orderBy(workOrderOpeningAdvances.appliedAt);
  return {
    appliedPaise: rows.reduce((s, r) => s + r.amountPaise, 0),
    recoveryBps: rows.reduce((m, r) => Math.max(m, r.recoveryBps), 0),
    rows,
  };
}

/** What of each opening row is applied to any order, by row. */
export async function appliedByRow(db: DbOrTx, rowIds: string[]): Promise<Map<string, number>> {
  if (rowIds.length === 0) return new Map();
  const rows = await db
    .select({ id: workOrderOpeningAdvances.openingRowId, paise: sql<string>`sum(${workOrderOpeningAdvances.amountPaise})::text` })
    .from(workOrderOpeningAdvances)
    .where(sql`${workOrderOpeningAdvances.openingRowId} in (${sql.join(rowIds.map((r) => sql`${r}::uuid`), sql`, `)})`)
    .groupBy(workOrderOpeningAdvances.openingRowId);
  return new Map(rows.map((r) => [r.id, Number(r.paise)]));
}
