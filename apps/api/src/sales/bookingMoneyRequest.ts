import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { bookingReceipts } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';

type MoneyRequest = {
  date: string;
  amountPaise: number;
  requestId?: string;
  expectedOperatorId?: string;
} & ({ kind: 'token' | 'payment'; cashBankAccountId: string; narration?: string | null } | { kind: 'advance_adjustment' });

export function assertMoneyOperator(actor: string, expected?: string) {
  if (expected && expected.toLowerCase() !== actor) {
    throw new DomainError('BOOKING_MONEY_OPERATOR_CHANGED', 409, 'Return to the original account to check this booking payment.');
  }
}

/** Caller holds the booking lock. A discarded or reversed voucher still owns the reference. */
export async function readMoneyRequest(tx: Tx, bookingId: string, actor: string, requestId: string) {
  const [row] = await tx.select({
    voucherId: bookingReceipts.voucherId, status: vouchers.status, kind: bookingReceipts.kind,
    requestFingerprint: bookingReceipts.requestFingerprint,
  }).from(bookingReceipts).innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(eq(bookingReceipts.bookingId, bookingId), eq(bookingReceipts.createdBy, actor), eq(bookingReceipts.requestId, requestId)));
  return row;
}

/** Compare the original instructions before checking balances affected by the first request. */
export async function moneyRequest(tx: Tx, bookingId: string, actor: string, body: MoneyRequest) {
  if (!body.requestId) return { fields: {}, previous: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    bookingId: bookingId.toLowerCase(), actor, kind: body.kind, date: body.date, amountPaise: body.amountPaise,
    cashBankAccountId: body.kind === 'advance_adjustment' ? null : body.cashBankAccountId.toLowerCase(),
    narration: body.kind === 'advance_adjustment' ? null : body.narration ?? null,
  })).digest('hex');
  const row = await readMoneyRequest(tx, bookingId, actor, body.requestId);
  if (row && row.requestFingerprint !== requestFingerprint) {
    throw new DomainError('BOOKING_MONEY_REQUEST_CHANGED', 409, 'These entries differ from the saved request. Check the original voucher.');
  }
  return {
    fields: { requestId: body.requestId, requestFingerprint },
    previous: row ? { voucherId: row.voucherId, replayed: true } : null,
  };
}
