import { and, asc, between, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { projects } from '../db/schema/masters.js';
import { monthRange } from './gst-summary.js';

export interface InputReversal {
  sourceType: 'purchase_bill' | 'ra_bill';
  billId: string;
  docNo: string;
  projectId: string | null;
  /** Current project label, identified by projectId. */
  projectName: string | null;
  postingDate: string;
  reversalDate: string;
  postingEntryId: string;
  reversalEntryId: string;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/**
 * Cross-month input-tax movements for reconciliation, using debits less credits.
 * Only actual canonical input-GST lines count, excluding tax expensed as cost.
 * Report routes pass a read-only repeatable-read transaction for both sources.
 */
export async function inputReversals(db: DbOrTx, month: string): Promise<InputReversal[]> {
  const { from, to } = monthRange(month);
  const original = alias(journalEntries, 'input_original');
  const reversal = alias(journalEntries, 'input_reversal');
  const originalInMonth = between(original.date, from, to);
  const tax = (key: string) => sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise})
    filter (where ${accounts.systemKey} = ${key}), 0)::bigint`.mapWith(Number);

  const selectSource = async (sourceType: InputReversal['sourceType']): Promise<InputReversal[]> => {
    const bill = sourceType === 'ra_bill' ? raBills : purchaseBills;
    const rows = await db
      .select({
        billId: bill.id,
        docNo: bill.docNo,
        projectId: bill.projectId,
        projectName: projects.name,
        postingDate: original.date,
        reversalDate: reversal.date,
        postingEntryId: original.id,
        reversalEntryId: reversal.id,
        cgstPaise: tax('1170'),
        sgstPaise: tax('1171'),
        igstPaise: tax('1172'),
      })
      .from(bill)
      .innerJoin(original, and(
        eq(original.id, bill.journalEntryId),
        eq(original.sourceType, sourceType),
        eq(original.sourceId, bill.id),
      ))
      .innerJoin(reversal, and(
        eq(reversal.reversalOf, original.id),
        eq(reversal.sourceType, sourceType),
        eq(reversal.sourceId, bill.id),
      ))
      .innerJoin(journalLines, sql`${journalLines.entryId} = case when ${originalInMonth}
        then ${original.id} else ${reversal.id} end`)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .leftJoin(projects, eq(projects.id, bill.projectId))
      .where(and(
        isNotNull(bill.docNo),
        inArray(accounts.systemKey, ['1170', '1171', '1172']),
        ne(sql`date_trunc('month', ${original.date}::timestamp)`, sql`date_trunc('month', ${reversal.date}::timestamp)`),
        or(originalInMonth, between(reversal.date, from, to)),
      ))
      .groupBy(bill.id, bill.docNo, bill.projectId, projects.name, original.id, original.date, reversal.id, reversal.date)
      .orderBy(asc(original.date), asc(bill.docNo), asc(bill.id));
    return rows.map((row) => ({ ...row, sourceType, docNo: row.docNo! }));
  };

  const documents = [...await selectSource('purchase_bill'), ...await selectSource('ra_bill')];
  return documents.sort((a, b) => a.postingDate.localeCompare(b.postingDate) || a.docNo.localeCompare(b.docNo)
    || a.sourceType.localeCompare(b.sourceType) || a.billId.localeCompare(b.billId));
}
