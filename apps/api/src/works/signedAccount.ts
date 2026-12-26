import { eq } from 'drizzle-orm';
import { ERROR_MESSAGES } from '@aghora/shared';
import type { Tx } from '../db/client.js';
import { worksFinalAccounts } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';

/**
 * Pass 12 re-review N-1: whether the booking's works final account is signed, read with its row
 * locked FOR UPDATE. Call it with the booking row already locked, so the lock order is the one
 * signing and reopening take (the booking, then its final account): a demand and a signature on
 * one booking run one after the other, and the second sees what the first did.
 */
export async function worksAccountSigned(tx: Tx, bookingId: string): Promise<boolean> {
  const [fa] = await tx.select({ status: worksFinalAccounts.status }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId)).for('update');
  return fa?.status === 'signed';
}

/** 409 WORKS_FINAL_ACCOUNT_SIGNED: the signed final account already bills this work. */
export const signedNoDemand = () => new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_NO_DEMAND);
