import { and, eq, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';

/** One old bill or invoice of a posted opening, as the dues screens allocate over it. */
export interface OpeningDocumentRow {
  id: string;
  docNo: string;
  partyId: string;
  projectId: string | null;
  projectName: string | null;
  date: string;
  createdAt: Date;
  amountPaise: number;
}

/**
 * The rows of a posted opening that carry a document number: old bills owed to suppliers and
 * contractors (payable) or old invoices owed by clients (receivable), with the unpaid part of a
 * stage demanded before the ERP (Pass 11, 2.3). `openBills`, `openInvoices`
 * and `openPayables` allocate over them with the app's own documents, first in first out, so an old
 * bill is listed and aged from its own date. `asOf` leaves out an opening that starts after it.
 */
export async function openingDocuments(
  db: DbOrTx,
  side: 'payable' | 'receivable',
  q: { asOf?: string; partyId?: string; vendorsOnly?: boolean } = {},
): Promise<OpeningDocumentRow[]> {
  const rows = await db
    .select({
      id: openingBalanceRows.id,
      docNo: openingBalanceRows.docNo,
      partyId: openingBalanceRows.partyId,
      projectId: openingBalanceRows.projectId,
      projectName: projects.name,
      date: openingBalanceRows.docDate,
      createdAt: openingBalances.createdAt,
      debitPaise: openingBalanceRows.debitPaise,
      creditPaise: openingBalanceRows.creditPaise,
    })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .innerJoin(parties, eq(parties.id, openingBalanceRows.partyId))
    .leftJoin(projects, eq(projects.id, openingBalanceRows.projectId))
    .where(
      and(
        eq(openingBalances.status, 'posted'),
        sql`${openingBalanceRows.docNo} is not null`,
        side === 'payable'
          ? sql`${openingBalanceRows.section} = 'party_dues' and ${openingBalanceRows.ref}->>'kind' = 'bill'`
          : // Pass 11, 2.3: a stage part-paid before the ERP is an old due of the client, like an old invoice.
            sql`((${openingBalanceRows.section} = 'party_dues' and ${openingBalanceRows.ref}->>'kind' = 'invoice')
              or (${openingBalanceRows.section} = 'client_stages' and ${openingBalanceRows.ref}->>'kind' = 'stage' and ${openingBalanceRows.debitPaise} > 0))`,
        q.asOf ? and(lte(openingBalances.asOf, q.asOf), lte(openingBalanceRows.docDate, q.asOf)) : undefined,
        q.partyId ? eq(openingBalanceRows.partyId, q.partyId) : undefined,
        q.vendorsOnly ? eq(parties.type, 'vendor') : undefined,
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    docNo: r.docNo!,
    partyId: r.partyId!,
    projectId: r.projectId,
    projectName: r.projectName,
    date: r.date!,
    createdAt: r.createdAt,
    amountPaise: side === 'payable' ? r.creditPaise : r.debitPaise,
  }));
}
