import { formatINR } from '@aghora/shared';
import { sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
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
      throw new DomainError('RETENTION_EXCEEDED', 422, `Only ${display} of retention is available for this project and party on ${date}. ${next}`);
    }
  }
}
