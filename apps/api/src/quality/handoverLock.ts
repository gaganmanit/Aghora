import { eq, sql } from 'drizzle-orm';
import { normalizeMilestone } from '@aghora/shared';
import type { Tx } from '../db/client.js';
import { handovers } from '../db/schema/quality.js';
import { DomainError } from '../errors.js';

/** Take these locks before defect or certificate row locks. Separate units remain independent. */
export async function lockHandoverUnits(tx: Tx, projectId: string, units: readonly string[]): Promise<void> {
  const keys = [...new Set(units.map(unit => projectId.toLowerCase() + ':' + normalizeMilestone(unit)))].sort();
  for (const key of keys) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('handover_unit'), hashtext(${key}))`);
  }
}

/** Recheck a unit reference after waiting instead of acquiring a new unit lock under a row lock. */
export async function lockHandover(tx: Tx, id: string, changedUnit?: string) {
  const [reference] = await tx.select({ projectId: handovers.projectId, unitKey: handovers.unitKey }).from(handovers).where(eq(handovers.id, id));
  if (!reference) return undefined;
  await lockHandoverUnits(tx, reference.projectId, changedUnit === undefined ? [reference.unitKey] : [reference.unitKey, changedUnit]);
  const [current] = await tx.select().from(handovers).where(eq(handovers.id, id)).for('update');
  if (!current) return undefined;
  if (current.projectId !== reference.projectId || current.unitKey !== reference.unitKey) {
    throw new DomainError('HANDOVER_CHANGED', 409, 'The handover unit changed while this action was waiting. Review the saved handover and try again.');
  }
  return current;
}
