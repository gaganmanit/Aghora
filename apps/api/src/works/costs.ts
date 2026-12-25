import { areaValuePaise } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { jobLinesOf } from './jobLines.js';

/**
 * Pass 12, Group 4: a works job's cost. 4.6: the budget from its lines at our cost rate.
 */

/**
 * The job's budget at our cost: Σ round(agreed quantity × cost rate) over its lines (quoted and
 * extra). A line with no cost rate is left out and named in `notInBudget`.
 */
export async function jobBudgetPaise(db: DbOrTx, bookingId: string): Promise<{ totalPaise: number; notInBudget: Array<{ lineNo: number; description: string }> }> {
  const lines = await jobLinesOf(db, bookingId);
  let totalPaise = 0;
  const notInBudget: Array<{ lineNo: number; description: string }> = [];
  for (const l of lines) {
    if (l.costRatePaise === null || l.costRatePaise === undefined) notInBudget.push({ lineNo: l.lineNo, description: l.description });
    else totalPaise += areaValuePaise(l.agreedQty, l.costRatePaise);
  }
  return { totalPaise, notInBudget };
}
