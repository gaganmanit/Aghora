import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';

/**
 * Pass 13, 2.8 (research J2): the buyer's money for stamp duty and registry on a booking: received
 * (posted pass-through receipts), paid out (posted payments of its charges) and held (the first
 * less the second; below 0 when we paid ahead of the buyer). Charges are what was agreed to pay.
 */
export async function buyersMoneyOf(db: DbOrTx, bookingId: string): Promise<{ chargesPaise: number; receivedPaise: number; paidOutPaise: number; heldPaise: number; owedPaise: number }> {
  const r = await db.execute<{ charges: string; received: string; paid: string }>(sql`
    select
      (select coalesce(sum(c.amount_paise), 0) from booking_pass_through c where c.booking_id = ${bookingId} and c.withdrawn_at is null)::text as charges,
      (select coalesce(sum(r.amount_paise), 0) from booking_receipts r join vouchers v on v.id = r.voucher_id
        where r.booking_id = ${bookingId} and r.kind = 'pass_through' and v.status = 'posted')::text as received,
      (select coalesce(sum(c.amount_paise), 0) from booking_pass_through c join vouchers v on v.id = c.paid_voucher_id
        where c.booking_id = ${bookingId} and v.status = 'posted')::text as paid`);
  const row = r.rows[0]!;
  const chargesPaise = Number(row.charges);
  const receivedPaise = Number(row.received);
  const paidOutPaise = Number(row.paid);
  return { chargesPaise, receivedPaise, paidOutPaise, heldPaise: receivedPaise - paidOutPaise, owedPaise: Math.max(0, chargesPaise - receivedPaise) };
}
