import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, formatINR, JV_ADVANCE_ACCOUNT, JV_DEPOSIT_ACCOUNT, jvTrancheRefSchema, type JvTrancheRef } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { PostLine } from '../accounting/posting.js';
import type { DbOrTx } from '../db/client.js';
import { openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { jvAgreements, jvTranchePayments, jvTranches } from '../db/schema/jv.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { registerOpeningSection, type OpeningRowRecord } from '../opening/openingBalances.js';

/**
 * Pass 11, 2.6: a land payment (JV tranche) made before the ERP, entered as a row of the opening's
 * `jv_tranches` section. The amount is a debit on 1400 (a refundable deposit) or 1410 (a land
 * advance) with the agreement's project, the same ledgers as a payment made in the app. No bank
 * line comes from the row: the money left the bank before the books, so it is already outside the
 * opening bank balance. The tranche's approvals gate is not checked (the money was already paid).
 */

/** A row's place in its section, as the screen numbers it. */
const rowNo = (r: OpeningRowRecord) => ((r.lineNo - 1) % 1000) + 1;
const bad = (code: string, message: string) => new DomainError(code, 422, message);
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/** One land payment before the ERP, from an opening that is not cancelled. */
export interface TrancheBeforeErp {
  trancheId: string;
  amountPaise: number;
  paidOn: string;
  reference: string;
  openingId: string;
  /** The opening's number once it is posted (OB/{fy}/{seq}). */
  openingNo: string | null;
  /** Counted as paid once the opening is posted; until then it is in approval. */
  posted: boolean;
}

/** The JV tranches rows of every opening that is not cancelled, for some tranches. */
export async function tranchesBeforeErp(db: DbOrTx, trancheIds: string[], exceptOpeningId?: string): Promise<TrancheBeforeErp[]> {
  if (trancheIds.length === 0) return [];
  const rows = await db
    .select({ ref: openingBalanceRows.ref, debitPaise: openingBalanceRows.debitPaise, openingId: openingBalances.id, openingNo: openingBalances.docNo, status: openingBalances.status })
    .from(openingBalanceRows)
    .innerJoin(openingBalances, eq(openingBalances.id, openingBalanceRows.openingId))
    .where(
      and(
        eq(openingBalanceRows.section, 'jv_tranches'),
        ne(openingBalances.status, 'cancelled'),
        inArray(sql`${openingBalanceRows.ref}->>'trancheId'`, trancheIds),
        exceptOpeningId ? ne(openingBalances.id, exceptOpeningId) : undefined,
      ),
    )
    .orderBy(asc(openingBalanceRows.lineNo));
  return rows.map((r) => {
    const ref = r.ref as JvTrancheRef;
    return { trancheId: ref.trancheId, amountPaise: r.debitPaise, paidOn: ref.paidOn, reference: ref.reference, openingId: r.openingId, openingNo: r.openingNo, posted: r.status === 'posted' };
  });
}

registerOpeningSection({
  key: 'jv_tranches',
  refSchema: jvTrancheRefSchema,
  async lines(db, rows, ctx) {
    if (rows.length === 0) return [];
    const refs = rows.map((r) => r.ref as JvTrancheRef);
    const trancheIds = [...new Set(refs.map((r) => r.trancheId))];
    const tranches = new Map(
      (
        await db
          .select({ id: jvTranches.id, kind: jvTranches.kind, amountPaise: jvTranches.amountPaise, projectId: jvAgreements.projectId })
          .from(jvTranches)
          .innerJoin(jvAgreements, eq(jvAgreements.id, jvTranches.agreementId))
          .where(inArray(jvTranches.id, trancheIds))
      ).map((t) => [t.id, t]),
    );
    // What the app itself has paid or has in approval on each tranche.
    const inApp = await db
      .select({ trancheId: jvTranchePayments.trancheId, amountPaise: jvTranchePayments.amountPaise })
      .from(jvTranchePayments)
      .innerJoin(vouchers, eq(vouchers.id, jvTranchePayments.voucherId))
      .where(and(inArray(jvTranchePayments.trancheId, trancheIds), inArray(vouchers.status, ['draft', 'submitted', 'verified', 'posted'])));
    const elsewhere = new Set((await tranchesBeforeErp(db, trancheIds, ctx.openingId)).map((r) => r.trancheId));
    const proofIds = [...new Set(refs.map((r) => r.proofDocumentId))];
    const proofs = new Map(
      (await db.select({ id: dmsDocuments.id, projectId: dmsDocuments.projectId, archivedAt: dmsDocuments.archivedAt }).from(dmsDocuments).where(inArray(dmsDocuments.id, proofIds))).map((d) => [d.id, d]),
    );
    const deposit = (await systemAccount(db, JV_DEPOSIT_ACCOUNT)).id;
    const advance = (await systemAccount(db, JV_ADVANCE_ACCOUNT)).id;
    const seen = new Set<string>();
    const out: PostLine[] = [];
    rows.forEach((r, i) => {
      const n = rowNo(r);
      const ref = refs[i]!;
      const t = tranches.get(ref.trancheId);
      if (!t || !t.projectId || r.projectId !== t.projectId || r.partyId) throw bad('OPENING_TRANCHE_ROW', ERROR_MESSAGES.OPENING_TRANCHE_ROW(n));
      if (r.debitPaise <= 0 || r.creditPaise !== 0 || ref.paidOn > ctx.asOf) throw bad('OPENING_TRANCHE_AMOUNT', ERROR_MESSAGES.OPENING_TRANCHE_AMOUNT(n));
      if (seen.has(t.id) || elsewhere.has(t.id)) throw new DomainError('TRANCHE_BEFORE_ERP_EXISTS', 409, ERROR_MESSAGES.TRANCHE_BEFORE_ERP_EXISTS(n));
      seen.add(t.id);
      const left = t.amountPaise - inApp.filter((p) => p.trancheId === t.id).reduce((s, p) => s + p.amountPaise, 0);
      if (r.debitPaise > left) throw bad('TRANCHE_EXCEEDED', ERROR_MESSAGES.TRANCHE_EXCEEDED_ROW(n, rupees(Math.max(0, left))));
      const proof = proofs.get(ref.proofDocumentId);
      if (!proof || proof.archivedAt || proof.projectId !== t.projectId) throw bad('BEFORE_ERP_NEEDS_PROOF', ERROR_MESSAGES.BEFORE_ERP_NEEDS_PROOF(n, "the agreement's project"));
      out.push({ accountId: t.kind === 'deposit' ? deposit : advance, projectId: t.projectId, debitPaise: r.debitPaise });
    });
    return out;
  },
});
