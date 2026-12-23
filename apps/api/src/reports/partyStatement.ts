import { and, asc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { openInvoices, type OpenDocument } from '../analytics/outstanding.js';
import { openPayables, type OpenPayable } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { salesInvoices } from '../db/schema/bills.js';
import { DomainError } from '../errors.js';

/** Pass 8, 1.8: a party's account as our books show it. Group 2 uses it for clients. */
export interface PartyStatement {
  party: { id: string; name: string; type: string; phone: string | null };
  from: string;
  to: string;
  openingPaise: number;
  rows: Array<{ date: string; docNo: string; narration: string; debitPaise: number; creditPaise: number; balancePaise: number }>;
  closingPaise: number;
  /** we_owe: a supplier's or contractor's credit, or a client's advance; they_owe: the other way. */
  side: 'we_owe' | 'they_owe';
  /**
   * Review M-7: of the closing balance, the contractor's retention held on 2150 (credit), which is
   * not yet due. "Payable to you" leaves it out. Always 0 for a client.
   */
  retentionHeldPaise: number;
  open: OpenPayable[] | OpenDocument[];
}

/** The party ledgers a statement reads, by party type (system keys). */
export const STATEMENT_LEDGERS = {
  vendor: ['2110', '1140', '2150'],
  contractor: ['2110', '1140', '2150'],
  client: ['1130', '2160'],
} as const;

/**
 * A line on the project: tagged with it, or (Group 4 fix b) an untagged line of an entry posted
 * from a sales invoice of that project. A demand invoice posts Dr 1130 without a project, and
 * journal lines are append-only, so the project is found through the invoice the entry came
 * from. A reversal keeps its original's source, so a cancelled demand stays with its project.
 */
const onProject = (projectId: string) => sql`(${journalLines.projectId} = ${projectId} or (${journalLines.projectId} is null
  and ${journalEntries.sourceType} = 'sales_invoice'
  and exists (select 1 from ${salesInvoices} where ${salesInvoices.id} = ${journalEntries.sourceId} and ${salesInvoices.projectId} = ${projectId})))`;

const partyNotFound = () => new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');

/**
 * Posted journal lines of the party on its ledgers (STATEMENT_LEDGERS), dated `from`-`to`, by date
 * then entry number, with the running balance: credit minus debit for a supplier or contractor
 * (what we owe), debit minus credit for a client (what they owe). `projectId` narrows the lines.
 * `open` lists the documents still unpaid: bills for suppliers and contractors, invoices for clients.
 */
export async function partyStatement(db: DbOrTx, partyId: string, q: { from: string; to: string; projectId?: string }): Promise<PartyStatement> {
  const [party] = await db.select({ id: parties.id, name: parties.name, type: parties.type, phone: parties.phone }).from(parties).where(eq(parties.id, partyId));
  if (!party) throw partyNotFound();
  if (party.type !== 'vendor' && party.type !== 'contractor' && party.type !== 'client') {
    throw new DomainError('STATEMENT_PARTY_TYPE', 422, ERROR_MESSAGES.STATEMENT_PARTY_TYPE);
  }
  const client = party.type === 'client';
  const ledgerIds = (await Promise.all(STATEMENT_LEDGERS[party.type].map((k) => systemAccount(db, k)))).map((a) => a.id);
  const sign = client ? 1 : -1; // balance = sign × (debit − credit)
  const scope = and(eq(journalLines.partyId, partyId), inArray(journalLines.accountId, ledgerIds), q.projectId ? onProject(q.projectId) : undefined);

  const [opening] = await db
    .select({ net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(scope, lt(journalEntries.date, q.from)));
  const lines = await db
    .select({ date: journalEntries.date, docNo: journalEntries.entryNo, narration: journalEntries.narration, debitPaise: journalLines.debitPaise, creditPaise: journalLines.creditPaise })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(scope, gte(journalEntries.date, q.from), lte(journalEntries.date, q.to)))
    .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo), asc(journalLines.id));

  const openingPaise = sign * (opening?.net ?? 0);
  let balance = openingPaise;
  const rows = lines.map((l) => {
    balance += sign * (l.debitPaise - l.creditPaise);
    return { ...l, balancePaise: balance };
  });
  const closingPaise = balance;
  const owedToUs = client ? closingPaise > 0 : closingPaise < 0;
  const open = client
    ? (await openInvoices(db, q.projectId)).filter((d) => d.partyId === partyId)
    : (await openPayables(db, { partyId })).filter((d) => !q.projectId || d.projectId === q.projectId);
  let retentionHeldPaise = 0;
  if (!client) {
    const retention = await systemAccount(db, '2150');
    const [held] = await db
      .select({ net: sql<number>`coalesce(sum(${journalLines.creditPaise} - ${journalLines.debitPaise}), 0)::bigint`.mapWith(Number) })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(scope, eq(journalLines.accountId, retention.id), lte(journalEntries.date, q.to)));
    retentionHeldPaise = Math.max(0, held?.net ?? 0);
  }
  return { party, from: q.from, to: q.to, openingPaise, rows, closingPaise, side: owedToUs ? 'they_owe' : 'we_owe', retentionHeldPaise, open };
}
