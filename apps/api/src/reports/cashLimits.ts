import { inArray } from 'drizzle-orm';
import { CASH_LIMIT_LABEL, CASH_LIMIT_NOTE, cashPaymentOverLimit, cashReceiptOverLimit, type CashLimitKind } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { cashByPartyDay, cashLimits } from '../vouchers/cashLimits.js';

export interface CashLimitRow {
  kind: CashLimitKind;
  label: string;
  partyId: string;
  partyName: string;
  date: string;
  totalPaise: number;
  docNos: string[];
}

/** Last day of a YYYY-MM month. */
function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Pass 9, 1.2: Reports → Cash above the limits. For a month, each party and day whose posted cash
 * payments add up to more than the payment limit, or whose posted cash receipts reach the receipt
 * limit, with the voucher numbers. CA to confirm the 2025 Act sections.
 */
export async function cashLimitsReport(db: DbOrTx, month: string) {
  const from = `${month}-01`;
  const to = monthEnd(month);
  const limits = await cashLimits(db);
  const [pay, rec] = await Promise.all([
    cashByPartyDay(db, { kind: 'payment', statuses: ['posted'], from, to }),
    cashByPartyDay(db, { kind: 'receipt', statuses: ['posted'], from, to }),
  ]);
  const hits = [
    ...pay.filter((r) => cashPaymentOverLimit(r.totalPaise, limits.paymentPaise)).map((r) => ({ ...r, kind: 'payment' as const })),
    ...rec.filter((r) => cashReceiptOverLimit(r.totalPaise, limits.receiptPaise)).map((r) => ({ ...r, kind: 'receipt' as const })),
  ];
  const names = hits.length
    ? await db.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, [...new Set(hits.map((h) => h.partyId))]))
    : [];
  const byId = new Map(names.map((n) => [n.id, n.name]));
  const rows: CashLimitRow[] = hits
    .map((h) => ({
      kind: h.kind,
      label: CASH_LIMIT_LABEL[h.kind],
      partyId: h.partyId,
      partyName: byId.get(h.partyId) ?? '',
      date: h.date,
      totalPaise: h.totalPaise,
      docNos: h.docNos,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.partyName.localeCompare(b.partyName));
  return { month, from, to, paymentLimitPaise: limits.paymentPaise, receiptLimitPaise: limits.receiptPaise, note: CASH_LIMIT_NOTE, rows };
}

export type CashLimitsReport = Awaited<ReturnType<typeof cashLimitsReport>>;
