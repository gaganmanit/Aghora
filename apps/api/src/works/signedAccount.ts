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
  return (await lockedWorksAccount(tx, bookingId))?.status === 'signed';
}

/** The booking's works final account (status, and the credits its signature counted), locked FOR UPDATE; null if none. */
export async function lockedWorksAccount(tx: Tx, bookingId: string): Promise<SignedCredits | null> {
  const [fa] = await tx.select({ status: worksFinalAccounts.status, signedCreditIds: worksFinalAccounts.signedCreditIds }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, bookingId)).for('update');
  return fa ?? null;
}

export interface SignedCredits {
  status: 'draft' | 'signed';
  signedCreditIds: string[] | null;
}

/**
 * Pass 13 T-2: whether a signed works final account counts the credit `creditId`, so took it off its
 * final bill or credit notes already. A credit agreed after signing is not among the credits the
 * signature counted: its own credit note gives it. An account signed before 0159 recorded none, and
 * then every agreed credit counts (the earlier, stricter rule).
 */
export function signatureCounts(fa: SignedCredits | null | undefined, creditId: string): boolean {
  if (fa?.status !== 'signed') return false;
  return fa.signedCreditIds == null || fa.signedCreditIds.some((id) => id.toLowerCase() === creditId.toLowerCase());
}

/** 409 WORKS_FINAL_ACCOUNT_SIGNED: the signed final account already bills this work. */
export const signedNoDemand = () => new DomainError('WORKS_FINAL_ACCOUNT_SIGNED', 409, ERROR_MESSAGES.WORKS_SIGNED_NO_DEMAND);
