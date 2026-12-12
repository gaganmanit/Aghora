import { and, asc, between, eq, isNotNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { salesInvoices } from '../db/schema/bills.js';
import { monthRange } from './gst-summary.js';

export interface InvoiceReversal {
  invoiceId: string;
  docNo: string;
  invoiceDate: string;
  reversalDate: string;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/**
 * Cross-month sales-invoice cancellations touching this month, for reconciliation.
 * Amounts are this month's journal credits minus debits on canonical output-GST
 * accounts. This does not change the status-based summaries or statutory treatment.
 */
export async function invoiceReversals(db: DbOrTx, month: string): Promise<InvoiceReversal[]> {
  const { from, to } = monthRange(month);
  const original = alias(journalEntries, 'invoice_original');
  const reversal = alias(journalEntries, 'invoice_reversal');
  const originalInMonth = between(original.date, from, to);
  const tax = (key: string) => sql<number>`coalesce(sum(case when ${accounts.systemKey} = ${key}
    then ${journalLines.creditPaise} - ${journalLines.debitPaise} else 0 end), 0)::bigint`.mapWith(Number);

  const rows = await db
    .select({
      invoiceId: salesInvoices.id,
      docNo: salesInvoices.docNo,
      invoiceDate: salesInvoices.invoiceDate,
      reversalDate: reversal.date,
      cgstPaise: tax('2130'),
      sgstPaise: tax('2131'),
      igstPaise: tax('2132'),
    })
    .from(salesInvoices)
    .innerJoin(original, and(
      eq(original.id, salesInvoices.journalEntryId),
      eq(original.sourceType, 'sales_invoice'),
      eq(original.sourceId, salesInvoices.id),
    ))
    .innerJoin(reversal, and(
      eq(reversal.reversalOf, original.id),
      eq(reversal.sourceType, 'sales_invoice'),
      eq(reversal.sourceId, salesInvoices.id),
    ))
    .innerJoin(journalLines, sql`${journalLines.entryId} = case when ${originalInMonth}
      then ${original.id} else ${reversal.id} end`)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(
      isNotNull(salesInvoices.docNo),
      sql`date_trunc('month', ${original.date}::timestamp) <> date_trunc('month', ${reversal.date}::timestamp)`,
      or(originalInMonth, between(reversal.date, from, to)),
    ))
    .groupBy(salesInvoices.id, salesInvoices.docNo, salesInvoices.invoiceDate, reversal.date)
    .orderBy(asc(salesInvoices.invoiceDate), asc(salesInvoices.docNo), asc(salesInvoices.id));

  // The SQL predicate excludes null document numbers; retain that guarantee in TS.
  return rows.map((row) => ({ ...row, docNo: row.docNo! }));
}
