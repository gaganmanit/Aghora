import { and, eq, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, fyOf, normalizeBillNo } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { DomainError } from '../errors.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills, workOrders } from '../db/schema/contracts.js';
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

/** True when an old bill of the opening (`docNo` of `docDate`) and a bill in the app are the same bill. */
const sameBill = (due: { docNo: string; docDate: string | null }, billNo: string, billDate: string) =>
  normalizeBillNo(due.docNo) === normalizeBillNo(billNo) && (!due.docDate || fyOf(due.docDate) === fyOf(billDate));

/**
 * Review C-1: 409 BILL_IN_OPENING when the party's bill `billNo` (of the same financial year as
 * `billDate`) is already an old bill in the posted opening's party dues. The opening holds it, so
 * entering it again would count it twice.
 */
export async function assertBillNotInOpening(db: DbOrTx, partyId: string, billNo: string | null | undefined, billDate: string): Promise<void> {
  if (!billNo?.trim()) return;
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
  const hit = rows.find((r) => sameBill({ docNo: r.docNo!, docDate: r.docDate }, billNo, billDate));
  if (hit) throw new DomainError('BILL_IN_OPENING', 409, ERROR_MESSAGES.BILL_IN_OPENING(billNo.trim(), hit.openingNo ?? 'the opening'));
}

const STATUS_TEXT: Record<string, string> = { draft: 'a draft', submitted: 'submitted', verified: 'verified', posted: 'posted' };


/**
 * Pass 11 re-review N-1: 409 OPENING_BILLS_IN_APP, naming the bills, when an old bill in the
 * opening's party dues is also in the app as a supplier bill, or as an RA bill by the contractor's
 * own bill number, that is not cancelled (a draft and a bill waiting in approval count too): the
 * same party, bill number and financial year, as `assertBillNotInOpening` matches. Run in the
 * opening's approval after its exclusive lock, so the other direction is covered: a bill entered
 * before the opening is posted.
 */
export async function assertOpeningBillsNotInApp(db: DbOrTx, openingId: string): Promise<void> {
  const dues = (
    await db
      .select({ partyId: openingBalanceRows.partyId, docNo: openingBalanceRows.docNo, docDate: openingBalanceRows.docDate })
      .from(openingBalanceRows)
      .where(
        and(
          eq(openingBalanceRows.openingId, openingId),
          eq(openingBalanceRows.section, 'party_dues'),
          sql`${openingBalanceRows.ref}->>'kind' = 'bill'`,
          isNotNull(openingBalanceRows.docNo),
          isNotNull(openingBalanceRows.partyId),
        ),
      )
  ).map((d) => ({ partyId: d.partyId!, docNo: d.docNo!, docDate: d.docDate }));
  if (dues.length === 0) return;
  const partyIds = [...new Set(dues.map((d) => d.partyId))];
  const supplier = await db
    .select({ partyId: purchaseBills.partyId, partyName: parties.name, billNo: purchaseBills.billNo, billDate: purchaseBills.billDate, status: purchaseBills.status })
    .from(purchaseBills)
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .where(and(inArray(purchaseBills.partyId, partyIds), ne(purchaseBills.status, 'cancelled')));
  const ra = await db
    .select({ partyId: workOrders.contractorId, partyName: parties.name, billNo: raBills.contractorBillNo, billDate: raBills.billDate, status: raBills.status })
    .from(raBills)
    .innerJoin(workOrders, eq(workOrders.id, raBills.workOrderId))
    .innerJoin(parties, eq(parties.id, workOrders.contractorId))
    .where(and(inArray(workOrders.contractorId, partyIds), ne(raBills.status, 'cancelled'), isNotNull(raBills.contractorBillNo)));
  const hits = [
    ...supplier.map((b) => ({ ...b, kind: 'supplier bill' })),
    ...ra.map((b) => ({ ...b, kind: 'RA bill' })),
  ]
    .filter((b) => b.billNo?.trim() && dues.some((d) => d.partyId === b.partyId && sameBill(d, b.billNo!, b.billDate)))
    .map((b) => `${b.kind} ${b.billNo!.trim()} of ${b.partyName} (${STATUS_TEXT[b.status] ?? b.status})`)
    .sort();
  if (hits.length === 0) return;
  const shown = hits.length > 10 ? [...hits.slice(0, 10), `and ${hits.length - 10} more`] : hits;
  throw new DomainError('OPENING_BILLS_IN_APP', 409, ERROR_MESSAGES.OPENING_BILLS_IN_APP(shown.join('; ')));
}
