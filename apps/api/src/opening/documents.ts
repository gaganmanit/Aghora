import { and, eq, lte, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, fyOf, normalizeBillNo } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { DomainError } from '../errors.js';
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

/**
 * Review C-1: 409 BILL_IN_OPENING when the party's bill `billNo` (of the same financial year as
 * `billDate`) is already an old bill in the posted opening's party dues. The opening holds it, so
 * entering it again would count it twice.
 */
export async function assertBillNotInOpening(db: DbOrTx, partyId: string, billNo: string | null | undefined, billDate: string): Promise<void> {
  if (!billNo?.trim()) return;
  const norm = normalizeBillNo(billNo);
  const rows = await db
    .select({ docNo: openingBalanceRows.docNo, docDate: openingBalanceRows.docDate, openingNo: openingBalances.docNo })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .where(
      and(
        eq(openingBalances.status, 'posted'),
        eq(openingBalanceRows.partyId, partyId),
        eq(openingBalanceRows.section, 'party_dues'),
        sql`${openingBalanceRows.ref}->>'kind' = 'bill'`,
        sql`${openingBalanceRows.docNo} is not null`,
      ),
    );
  const fy = fyOf(billDate);
  const hit = rows.find((r) => normalizeBillNo(r.docNo!) === norm && (!r.docDate || fyOf(r.docDate) === fy));
  if (hit) throw new DomainError('BILL_IN_OPENING', 409, ERROR_MESSAGES.BILL_IN_OPENING(billNo.trim(), hit.openingNo ?? 'the opening'));
}
