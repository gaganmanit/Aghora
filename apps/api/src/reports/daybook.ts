import { and, asc, between, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';

export interface DaybookLine {
  accountCode: string;
  accountName: string;
  partyId: string | null;
  partyName: string | null;
  projectId: string | null;
  projectCode: string | null;
  debitPaise: number;
  creditPaise: number;
}

export interface DaybookEntry {
  id: string;
  entryNo: string;
  date: string;
  narration: string;
  sourceType: string;
  lines: DaybookLine[];
}

/** Every journal entry dated in [from, to] (inclusive) with its lines, by date then entry number. */
export async function daybook(db: DbOrTx, from: string, to: string): Promise<DaybookEntry[]> {
  const entries = await db
    .select({
      id: journalEntries.id,
      entryNo: journalEntries.entryNo,
      date: journalEntries.date,
      narration: journalEntries.narration,
      sourceType: journalEntries.sourceType,
    })
    .from(journalEntries)
    .where(between(journalEntries.date, from, to))
    .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo));
  if (entries.length === 0) return [];

  const rows = await db
    .select({
      entryId: journalLines.entryId,
      accountCode: accounts.code,
      accountName: accounts.name,
      partyId: journalLines.partyId,
      partyName: parties.name,
      projectId: journalLines.projectId,
      projectCode: projects.code,
      debitPaise: journalLines.debitPaise,
      creditPaise: journalLines.creditPaise,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .leftJoin(parties, eq(parties.id, journalLines.partyId))
    .leftJoin(projects, eq(projects.id, journalLines.projectId))
    .where(
      and(
        inArray(
          journalLines.entryId,
          entries.map((e) => e.id),
        ),
      ),
    )
    // Debits first within an entry, then by account code: a stable, readable order.
    .orderBy(asc(journalLines.entryId), asc(accounts.code), asc(journalLines.debitPaise), asc(journalLines.id));

  const byEntry = new Map<string, DaybookLine[]>();
  for (const { entryId, ...line } of rows) {
    const list = byEntry.get(entryId) ?? [];
    list.push(line);
    byEntry.set(entryId, list);
  }
  return entries.map((e) => ({ ...e, lines: byEntry.get(e.id) ?? [] }));
}
