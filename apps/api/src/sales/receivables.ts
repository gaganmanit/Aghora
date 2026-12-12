import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ageReceivables, AGING_BUCKETS, CLIENT_ADVANCES_ACCOUNT, CLIENT_DEBTORS_ACCOUNT, dateSchema, type AgingBucket, type LedgerMove } from '@aghora/shared';
import { accountByCode } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { officeOnly } from './common.js';

const query = z.object({ asOf: dateSchema.optional() });

export interface ClientAging extends Record<AgingBucket, number> {
  partyId: string;
  name: string;
  phone: string | null;
  totalPaise: number;
  /** Receipts not yet matched to a demand (credit balance on the debtor ledger). */
  unappliedPaise: number;
  /** Token / advance held on 2160 for the client. */
  advancePaise: number;
  oldestDate: string | null;
  bookingNos: string[];
}

/**
 * Receivables aging from the ledger: each client's debits and credits on 1130 (Sundry Debtors)
 * up to `asOf`, settled first-in-first-out, open items bucketed by age (0-30, 31-60, 61-90,
 * 90+ days); with the advance held on 2160. Clients with nothing open and no advance are left out.
 */
export async function receivablesAging(db: DbOrTx, asOf = todayIst()) {
  const debtors = await accountByCode(db, CLIENT_DEBTORS_ACCOUNT);
  const advances = await accountByCode(db, CLIENT_ADVANCES_ACCOUNT);
  const rows = await db
    .select({ accountId: journalLines.accountId, partyId: journalLines.partyId, date: journalEntries.date, debitPaise: journalLines.debitPaise, creditPaise: journalLines.creditPaise })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(inArray(journalLines.accountId, [debtors.id, advances.id]), sql`${journalLines.partyId} is not null`, sql`${journalEntries.date} <= ${asOf}`));
  const moves = new Map<string, LedgerMove[]>();
  const advance = new Map<string, number>();
  for (const r of rows) {
    if (r.accountId === debtors.id) {
      const list = moves.get(r.partyId!) ?? [];
      list.push({ date: r.date, debitPaise: r.debitPaise, creditPaise: r.creditPaise });
      moves.set(r.partyId!, list);
    } else {
      advance.set(r.partyId!, (advance.get(r.partyId!) ?? 0) + r.creditPaise - r.debitPaise);
    }
  }
  const ids = [...new Set([...moves.keys(), ...advance.keys()])];
  const people = ids.length ? await db.select({ id: parties.id, name: parties.name, phone: parties.phone }).from(parties).where(inArray(parties.id, ids)) : [];
  const sales = ids.length
    ? await db.select({ partyId: bookings.clientPartyId, bookingNo: bookings.bookingNo }).from(bookings).where(and(inArray(bookings.clientPartyId, ids), ne(bookings.stage, 'cancelled')))
    : [];
  const clients: ClientAging[] = people
    .map((p) => {
      const aged = ageReceivables(moves.get(p.id) ?? [], asOf);
      return {
        partyId: p.id,
        name: p.name,
        phone: p.phone,
        ...aged,
        advancePaise: advance.get(p.id) ?? 0,
        bookingNos: sales.filter((s) => s.partyId === p.id).map((s) => s.bookingNo),
      };
    })
    .filter((c) => c.totalPaise > 0 || c.unappliedPaise > 0 || c.advancePaise > 0)
    .sort((a, b) => b.d90_plus - a.d90_plus || b.totalPaise - a.totalPaise || a.name.localeCompare(b.name));
  const totals = Object.fromEntries(AGING_BUCKETS.map((k) => [k, clients.reduce((s, c) => s + c[k], 0)])) as Record<AgingBucket, number>;
  return {
    asOf,
    clients,
    totals: {
      ...totals,
      totalPaise: clients.reduce((s, c) => s + c.totalPaise, 0),
      unappliedPaise: clients.reduce((s, c) => s + c.unappliedPaise, 0),
      advancePaise: clients.reduce((s, c) => s + c.advancePaise, 0),
    },
  };
}

export async function receivableRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales/receivables', { preHandler: officeOnly(app) }, async (req) => receivablesAging(app.db, query.parse(req.query).asOf));
}
