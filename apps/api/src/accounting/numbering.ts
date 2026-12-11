import { and, eq } from 'drizzle-orm';
import { docNumber } from '@aghora/shared';
import type { Tx } from '../db/client.js';
import { numberSeries } from '../db/schema/accounting.js';

/** Document prefixes are 1-4 capital letters (PV, RV, CV, JV, PB, SI, WS, REV, ...). */
const PREFIX_RE = /^[A-Z]{1,4}$/;

/**
 * Takes the next number of the (prefix, FY) series, e.g. "JV/26-27/00001".
 *
 * Gapless: the series row stays locked (SELECT ... FOR UPDATE) until the caller's
 * transaction ends, so concurrent callers queue for the same series, and a rolled-back
 * transaction gives its number back. Call it as late as possible in the transaction
 * (after all validation) to keep the lock short.
 */
export async function nextNumber(tx: Tx, prefix: string, fy: string): Promise<string> {
  if (!PREFIX_RE.test(prefix)) throw new Error(`invalid document prefix: "${prefix}"`);
  docNumber(prefix, fy, 1); // validates the FY before anything is written

  // A concurrent first insert of the same series waits here for the other transaction,
  // then does nothing; the locking read below then sees the committed row.
  await tx.insert(numberSeries).values({ prefix, fy, next: 1 }).onConflictDoNothing();
  const where = and(eq(numberSeries.prefix, prefix), eq(numberSeries.fy, fy));
  const [row] = await tx.select({ next: numberSeries.next }).from(numberSeries).where(where).for('update');
  if (!row) throw new Error(`number series ${prefix} ${fy} is missing`);
  const entryNo = docNumber(prefix, fy, row.next); // throws past the 16-character limit
  await tx.update(numberSeries).set({ next: row.next + 1 }).where(where);
  return entryNo;
}
