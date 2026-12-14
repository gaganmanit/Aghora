import { formatINR } from '@aghora/shared';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';

interface Scope {
  projectId: string | null;
  partyId: string | null;
}

interface Line extends Scope {
  accountId: string;
  debitPaise: number;
  creditPaise: number;
}

/**
 * A backdated release reduces every daily closing balance from that date onwards.
 * Fold earlier movements into the first day, including an explicit zero when there
 * is no opening balance. A later credit cannot undo an intervening shortfall.
 * Untagged opening balances remain separate from named parties and projects.
 */
export async function retentionBalance(db: DbOrTx, accountId: string, scope: Scope, date: string) {
  const result = await db.execute<{ held: string; available: string }>(sql`
    with movements as (
      select greatest(${journalEntries.date}, ${date}::date) as day,
             ${journalLines.creditPaise} - ${journalLines.debitPaise} as change
      from ${journalLines}
      join ${journalEntries} on ${journalEntries.id} = ${journalLines.entryId}
      where ${journalLines.accountId} = ${accountId}
        and ${journalLines.projectId} is not distinct from ${scope.projectId}::uuid
        and ${journalLines.partyId} is not distinct from ${scope.partyId}::uuid
      union all select ${date}::date, 0
    ), closing as (
      select day, sum(sum(change)) over (order by day) as held from movements group by day
    )
    select max(held) filter (where day = ${date}::date)::text as held,
           greatest(0, min(held))::text as available from closing
  `);
  const { held, available } = result.rows[0]!;
  return { held: BigInt(held), available: BigInt(available) };
}

/**
 * Submission is a preview. Posting and reversal take the same transaction locks
 * before rereading the ledger under READ COMMITTED. Serialise only reductions
 * since concurrent credits can only increase the balance. Lock in stable order.
 */
export async function assertRetentionCovered(
  tx: Tx,
  accountId: string,
  lines: readonly Line[],
  date: string,
  mode: 'submit' | 'post' | 'reverse',
) {
  const groups = new Map<string, Scope & { reduction: bigint }>();
  for (const line of lines) {
    if (line.accountId.toLowerCase() !== accountId) continue;
    const projectId = line.projectId?.toLowerCase() ?? null;
    const partyId = line.partyId?.toLowerCase() ?? null;
    const key = `${projectId}:${partyId}`;
    const group = groups.get(key) ?? { projectId, partyId, reduction: 0n };
    group.reduction += BigInt(line.debitPaise) - BigInt(line.creditPaise);
    groups.set(key, group);
  }
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key)!;
    if (group.reduction <= 0n) continue;
    if (mode !== 'submit') {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('retention_payable'), hashtext(${key}))`);
    }
    const { available } = await retentionBalance(tx, accountId, group, date);
    if (group.reduction > available) {
      const display = available <= BigInt(Number.MAX_SAFE_INTEGER) ? formatINR(Number(available)) : `${available} paise`;
      const next = mode === 'reverse' ? 'Reverse the related release first.' : 'Check the payment date, project, party and amount.';
      throw new DomainError('RETENTION_EXCEEDED', 422, `Only ${display} of retention is available for this project and party on ${date}. ${next}${await untaggedHint(tx, accountId, group, date)}`);
    }
  }
}

/**
 * Retention that could belong to this project and contractor but was recorded without one of
 * them (opening balances, older entries). It is never borrowed automatically: the office moves
 * it with a journal voucher, which goes through the usual approvals (code check 14 Dec, M-5).
 */
async function untaggedHint(db: DbOrTx, accountId: string, scope: Scope, date: string): Promise<string> {
  if (!scope.projectId || !scope.partyId) return '';
  let total = 0n;
  for (const other of [{ projectId: scope.projectId, partyId: null }, { projectId: null, partyId: scope.partyId }, { projectId: null, partyId: null }]) {
    const { available } = await retentionBalance(db, accountId, other, date);
    total += available;
  }
  if (total <= 0n) return '';
  const display = total <= BigInt(Number.MAX_SAFE_INTEGER) ? formatINR(Number(total)) : `${total} paise`;
  return ` ${display} of retention is recorded without a project or contractor. If some of it is this contractor's, move it to them with a journal first (Reports › Retention to tag).`;
}

/** Retention payable balances with no project or no contractor, for the office to tag. */
export async function untaggedRetention(db: DbOrTx, accountId: string) {
  const rows = await db
    .select({
      projectId: journalLines.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      partyId: journalLines.partyId,
      partyName: parties.name,
      heldPaise: sql<string>`sum(${journalLines.creditPaise} - ${journalLines.debitPaise})::text`,
      firstDate: sql<string>`min(${journalEntries.date})::text`,
      lastDate: sql<string>`max(${journalEntries.date})::text`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(projects, eq(projects.id, journalLines.projectId))
    .leftJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(eq(journalLines.accountId, accountId), or(isNull(journalLines.projectId), isNull(journalLines.partyId))))
    .groupBy(journalLines.projectId, projects.code, projects.name, journalLines.partyId, parties.name)
    .having(sql`sum(${journalLines.creditPaise} - ${journalLines.debitPaise}) <> 0`)
    .orderBy(projects.code, parties.name);
  return rows.map((r) => ({ ...r, heldPaise: Number(r.heldPaise) }));
}
