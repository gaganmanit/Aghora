import { and, eq, gt, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { purchaseBills, salesInvoices } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { cashPaise } from './cashLedger.js';
import { openingDocuments } from '../opening/documents.js';

/** Adds days to a YYYY-MM-DD date. */
export function plusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface OpenDocument {
  id: string;
  docNo: string | null;
  partyId: string;
  partyName: string;
  projectId: string | null;
  projectName: string | null;
  reversalDate?: string;
  date: string;
  dueDate: string;
  /** What is still unpaid on this document. */
  outstandingPaise: number;
}

/**
 * Party balances on control ledgers (vendor/contractor credit balances on the creditors ledgers,
 * client debit balances on the debtors ledger), allocated to the party's posted documents
 * newest first: payments are taken to settle the oldest bills, so what is still open is the
 * latest bills (first in, first out). Due date = document date + the party's credit days
 * (0 when not set).
 */
async function allocate(
  db: DbOrTx,
  side: 'payable' | 'receivable',
  docs: Array<{ id: string; docNo: string | null; partyId: string; projectId: string | null; projectName: string | null; date: string; createdAt: Date; reversalDate?: string | null; amountPaise: number }>,
  asOf?: string,
  /** Only ledger lines of entries that pass this filter count (review M-4: one payment's place in a day). */
  ledgerFilter?: SQL,
): Promise<OpenDocument[]> {
  if (docs.length === 0) return [];
  const partyIds = [...new Set(docs.map((d) => d.partyId))];
  const control =
    side === 'payable'
      ? sql`${accounts.kind} = 'liability' and ${accounts.controlPartyType} ~ '(^|,)(vendor|contractor)(,|$)'`
      : sql`${accounts.kind} = 'asset' and ${accounts.controlPartyType} ~ '(^|,)client(,|$)'`;
  const balances = await db
    .select({ partyId: journalLines.partyId, net: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text`.mapWith(cashPaise) })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(control, inArray(journalLines.partyId, partyIds), asOf ? lte(journalEntries.date, asOf) : undefined, ledgerFilter))
    .groupBy(journalLines.partyId);
  const owed = new Map(balances.map((b) => [b.partyId!, side === 'payable' ? -b.net : b.net]));
  const info = new Map(
    (await db.select({ id: parties.id, name: parties.name, creditDays: parties.creditDays }).from(parties).where(inArray(parties.id, partyIds))).map((p) => [p.id, p]),
  );
  const out: OpenDocument[] = [];
  const byParty = new Map<string, typeof docs>();
  for (const d of docs) {
    const group = byParty.get(d.partyId);
    if (group) group.push(d);
    else byParty.set(d.partyId, [d]);
  }
  for (const [partyId, list] of byParty) {
    let left = Math.max(0, owed.get(partyId) ?? 0);
    const p = info.get(partyId)!;
    for (const d of [...list].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))) {
      if (left <= 0) break;
      const open = Math.min(left, d.amountPaise);
      left -= open;
      out.push({ id: d.id, docNo: d.docNo, partyId, partyName: p.name, projectId: d.projectId, projectName: d.projectName, date: d.date, dueDate: plusDays(d.date, p.creditDays ?? 0), outstandingPaise: open, ...(d.reversalDate && asOf ? {reversalDate:d.reversalDate} : {}) });
    }
  }
  const created = new Map(docs.map(d => [d.id, d.createdAt.getTime()]));
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date) || created.get(a.id)! - created.get(b.id)! || a.id.localeCompare(b.id));
}

/** Pass 8, 1.2: the first-in-first-out allocation, for the payables helper (bills/payables.ts). */
export { allocate as allocateOpen };

/** Opt in to dated supplier review; forecasts retain known future documents and settlements. */
export interface OpenBillOptions { asOf?: string; vendorsOnly?: boolean }

/** Unpaid purchase bills (amount payable after TDS), oldest due first; allocate before filtering by project. */
export async function openBills(db: DbOrTx, projectId?: string, options: OpenBillOptions = {}): Promise<OpenDocument[]> {
  // A posted bill can be cancelled today with the reversing journal dated tomorrow.
  // Until then its original credit remains in the ledger. Label it in the dated view.
  const eligible = options.asOf
    ? or(eq(purchaseBills.status,'posted'),and(eq(purchaseBills.status,'cancelled'),gt(journalEntries.date,options.asOf)))
    : eq(purchaseBills.status,'posted');
  const rows = await db
    .select({ id: purchaseBills.id, reversalDate:journalEntries.date, docNo: purchaseBills.billNo, partyId: purchaseBills.partyId, projectId: purchaseBills.projectId, projectName: projects.name, date: purchaseBills.billDate, createdAt: purchaseBills.createdAt, amountPaise: purchaseBills.payablePaise })
    .from(purchaseBills)
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .leftJoin(journalEntries, eq(journalEntries.reversalOf,purchaseBills.journalEntryId))
    .leftJoin(projects, eq(projects.id, purchaseBills.projectId))
    .where(and(eligible, options.asOf ? lte(purchaseBills.billDate, options.asOf) : undefined, options.vendorsOnly ? eq(parties.type, 'vendor') : undefined));
  // Pass 11, 1.1: old bills of the opening, each from its own date.
  const old = await openingDocuments(db, 'payable', { asOf: options.asOf, vendorsOnly: options.vendorsOnly });
  const open = await allocate(db, 'payable', [...rows, ...old], options.asOf);
  return projectId ? open.filter((o) => o.projectId === projectId) : open;
}

/** Unpaid sales invoices, oldest due first. */
export async function openInvoices(db: DbOrTx, projectId?: string): Promise<OpenDocument[]> {
  const rows = await db
    .select({ id: salesInvoices.id, docNo: salesInvoices.docNo, partyId: salesInvoices.partyId, projectId: salesInvoices.projectId, projectName: projects.name, date: salesInvoices.invoiceDate, createdAt: salesInvoices.createdAt, amountPaise: salesInvoices.totalPaise })
    .from(salesInvoices)
    .leftJoin(projects, eq(projects.id, salesInvoices.projectId))
    .where(eq(salesInvoices.status, 'posted'));
  // Pass 11, 1.1: old invoices of the opening, each from its own date.
  const open = await allocate(db, 'receivable', [...rows, ...(await openingDocuments(db, 'receivable'))]);
  return projectId ? open.filter((o) => o.projectId === projectId) : open;
}

/** Outstanding by age since the document date: 0-15, 16-30, 31-45, over 45 days. */
export function agingBuckets(docs: OpenDocument[], asOf: string) {
  const buckets = [
    { label: '0-15 days', max: 15, paise: 0, count: 0 },
    { label: '16-30 days', max: 30, paise: 0, count: 0 },
    { label: '31-45 days', max: 45, paise: 0, count: 0 },
    { label: 'Over 45 days', max: Infinity, paise: 0, count: 0 },
  ];
  for (const d of docs) {
    const age = daysBetween(d.date, asOf);
    const b = buckets.find((x) => age <= x.max)!;
    b.paise += d.outstandingPaise;
    b.count += 1;
  }
  return buckets.map(({ label, paise, count }) => ({ label, paise, count }));
}
