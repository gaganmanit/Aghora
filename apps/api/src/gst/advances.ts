import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { CLIENT_ADVANCES_ACCOUNT, CLIENT_DEBTORS_ACCOUNT, splitInclusive, taxOn, voucherCreateSchema } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { companyStateCode } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { gstAdvanceAdjustments, gstAdvances } from '../db/schema/gst.js';
import { parties, projects } from '../db/schema/masters.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { createVoucher, registerVoucherGuard } from '../vouchers/service.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

/** The ledger that carries output GST paid on advances until the tax invoice sets it off. */
export const GST_ON_ADVANCES_ACCOUNT = '1450';
const OUTPUT = { cgst: '2130', sgst: '2131', igst: '2132' } as const;

const notFound = () => new DomainError('ADVANCE_NOT_FOUND', 404, 'Advance not found');

/**
 * How much of a client's credit on a posted receipt is an advance for a future supply: what it
 * credits to 2160 Client Advances, plus what it credits to 1130 Sundry Debtors beyond the
 * client's invoiced balance (1130 in credit for the client as at the receipt date). A receipt
 * that only settles invoices already raised is not an advance: its GST is on the invoice.
 */
async function advanceableOn(db: DbOrTx, receipt: { id: string; date: string }, partyId: string): Promise<number> {
  const [r] = await db
    .select({
      toAdvances: sql<number>`coalesce(sum(${voucherLines.creditPaise}) filter (where ${accounts.systemKey} = ${CLIENT_ADVANCES_ACCOUNT}), 0)::bigint`.mapWith(Number),
      toDebtors: sql<number>`coalesce(sum(${voucherLines.creditPaise}) filter (where ${accounts.systemKey} = ${CLIENT_DEBTORS_ACCOUNT}), 0)::bigint`.mapWith(Number),
    })
    .from(voucherLines)
    .innerJoin(accounts, eq(accounts.id, voucherLines.accountId))
    .where(and(eq(voucherLines.voucherId, receipt.id), eq(voucherLines.partyId, partyId)));
  let excess = 0;
  if ((r?.toDebtors ?? 0) > 0) {
    // 1130 for the client up to the receipt date: credit − debit is what was paid beyond the invoices.
    const [bal] = await db
      .select({ v: sql<number>`coalesce(sum(${journalLines.creditPaise} - ${journalLines.debitPaise}), 0)::bigint`.mapWith(Number) })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(eq(accounts.systemKey, CLIENT_DEBTORS_ACCOUNT), eq(journalLines.partyId, partyId), lte(journalEntries.date, receipt.date)));
    excess = Math.min(r!.toDebtors, Math.max(0, bal?.v ?? 0));
  }
  return (r?.toAdvances ?? 0) + excess;
}

/**
 * Posted client receipts not yet in the GST-on-advances register that carry an advance for a
 * future supply (see advanceableOn): the candidates to mark, with the advance amount.
 */
export async function advanceCandidates(db: DbOrTx) {
  const rows = await db
    .select({
      voucherId: vouchers.id,
      docNo: vouchers.docNo,
      date: vouchers.date,
      narration: vouchers.narration,
      projectId: vouchers.projectId,
      partyId: voucherLines.partyId,
      partyName: parties.name,
    })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .innerJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(
      and(
        eq(vouchers.type, 'receipt'),
        eq(vouchers.status, 'posted'),
        eq(parties.type, 'client'),
        sql`${voucherLines.creditPaise} > 0`,
        sql`not exists (select 1 from ${gstAdvances} a where a.receipt_voucher_id = ${vouchers.id} and a.party_id = ${voucherLines.partyId})`,
      ),
    )
    .groupBy(vouchers.id, vouchers.docNo, vouchers.date, vouchers.narration, vouchers.projectId, voucherLines.partyId, parties.name)
    .orderBy(desc(vouchers.date))
    .limit(200);
  const out = [];
  for (const r of rows) {
    const amountPaise = await advanceableOn(db, { id: r.voucherId, date: r.date }, r.partyId!);
    if (amountPaise > 0) out.push({ ...r, amountPaise });
  }
  return out;
}

/** The register with what has been set off against invoices so far. */
export async function listAdvances(db: DbOrTx) {
  const rows = await db
    .select({
      id: gstAdvances.id,
      receiptVoucherId: gstAdvances.receiptVoucherId,
      receiptNo: sql<string | null>`(select v.doc_no from vouchers v where v.id = ${gstAdvances.receiptVoucherId})`,
      partyId: gstAdvances.partyId,
      partyName: parties.name,
      projectId: gstAdvances.projectId,
      projectCode: projects.code,
      receivedOn: gstAdvances.receivedOn,
      amountPaise: gstAdvances.amountPaise,
      gstBps: gstAdvances.gstBps,
      placeOfSupply: gstAdvances.placeOfSupply,
      interState: gstAdvances.interState,
      taxablePaise: gstAdvances.taxablePaise,
      cgstPaise: gstAdvances.cgstPaise,
      sgstPaise: gstAdvances.sgstPaise,
      igstPaise: gstAdvances.igstPaise,
      taxVoucherId: gstAdvances.taxVoucherId,
      taxVoucherStatus: vouchers.status,
      taxVoucherNo: vouchers.docNo,
      note: gstAdvances.note,
      createdAt: gstAdvances.createdAt,
    })
    .from(gstAdvances)
    .innerJoin(parties, eq(parties.id, gstAdvances.partyId))
    .leftJoin(projects, eq(projects.id, gstAdvances.projectId))
    .leftJoin(vouchers, eq(vouchers.id, gstAdvances.taxVoucherId))
    .orderBy(desc(gstAdvances.receivedOn), desc(gstAdvances.createdAt));
  const adjustments = rows.length
    ? await db
        .select({
          id: gstAdvanceAdjustments.id,
          advanceId: gstAdvanceAdjustments.advanceId,
          salesInvoiceId: gstAdvanceAdjustments.salesInvoiceId,
          invoiceNo: salesInvoices.docNo,
          date: gstAdvanceAdjustments.date,
          taxablePaise: gstAdvanceAdjustments.taxablePaise,
          cgstPaise: gstAdvanceAdjustments.cgstPaise,
          sgstPaise: gstAdvanceAdjustments.sgstPaise,
          igstPaise: gstAdvanceAdjustments.igstPaise,
          voucherId: gstAdvanceAdjustments.voucherId,
          voucherStatus: vouchers.status,
          voucherNo: vouchers.docNo,
        })
        .from(gstAdvanceAdjustments)
        .innerJoin(salesInvoices, eq(salesInvoices.id, gstAdvanceAdjustments.salesInvoiceId))
        .leftJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
        .where(inArray(gstAdvanceAdjustments.advanceId, rows.map((r) => r.id)))
        .orderBy(asc(gstAdvanceAdjustments.date))
    : [];
  return rows.map((r) => {
    const adj = adjustments.filter((a) => a.advanceId === r.id && a.voucherStatus !== 'cancelled');
    const adjustedTaxable = adj.reduce((s, a) => s + a.taxablePaise, 0);
    return {
      ...r,
      taxPaise: r.cgstPaise + r.sgstPaise + r.igstPaise,
      adjustments: adjustments.filter((a) => a.advanceId === r.id),
      adjustedTaxablePaise: adjustedTaxable,
      balanceTaxablePaise: r.taxablePaise - adjustedTaxable,
    };
  });
}

async function requireGstin(db: DbOrTx): Promise<void> {
  const gstin = await getSetting<string | null>(db, 'company.gstin');
  if (!gstin) throw new DomainError('GST_NOT_REGISTERED', 422, 'Enter the company GSTIN in Settings first');
}

async function taxLines(tx: Tx, t: { cgstPaise: number; sgstPaise: number; igstPaise: number }, side: 'debit' | 'credit') {
  const out: Array<{ accountId: string; debitPaise?: number; creditPaise?: number }> = [];
  for (const head of ['cgst', 'sgst', 'igst'] as const) {
    const v = t[`${head}Paise`];
    if (v > 0) out.push({ accountId: (await systemAccount(tx, OUTPUT[head])).id, [side === 'debit' ? 'debitPaise' : 'creditPaise']: v });
  }
  return out;
}

/**
 * Marks (part of) a client's posted receipt as an advance for a future supply and raises the
 * journal voucher that books its GST (Dr 1450 GST on Advances, Cr output CGST/SGST or IGST).
 * The voucher is a draft: it goes through the usual submit, verify and approve steps.
 */
export async function markAdvance(
  tx: Tx,
  input: { voucherId: string; partyId: string; amountPaise?: number; gstBps: number; placeOfSupply?: string; note?: string },
  actor: Actor,
  audit: AuditInfo = {},
) {
  await requireGstin(tx);
  const [receipt] = await tx.select().from(vouchers).where(eq(vouchers.id, input.voucherId)).for('update');
  if (!receipt || receipt.type !== 'receipt') throw new DomainError('NOT_A_RECEIPT', 422, 'Choose a receipt voucher');
  if (receipt.status !== 'posted') throw new DomainError('RECEIPT_NOT_POSTED', 422, 'Only an approved receipt can be marked as an advance');
  const [party] = await tx.select().from(parties).where(eq(parties.id, input.partyId));
  if (!party || party.type !== 'client') throw new DomainError('BAD_PARTY', 422, 'The advance must be from a client');
  const [credited] = await tx
    .select({ paise: sql<number>`coalesce(sum(${voucherLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(voucherLines)
    .where(and(eq(voucherLines.voucherId, receipt.id), eq(voucherLines.partyId, party.id)));
  const received = credited?.paise ?? 0;
  if (received <= 0) throw new DomainError('BAD_PARTY', 422, `${party.name} is not credited on this receipt`);
  const advanceable = await advanceableOn(tx, receipt, party.id);
  if (advanceable <= 0) {
    throw new DomainError('NOT_AN_ADVANCE', 422, `This receipt settles ${party.name}'s invoices already raised; their GST is on those invoices`);
  }
  const amount = input.amountPaise ?? advanceable;
  if (amount > advanceable) {
    throw new DomainError('AMOUNT_EXCEEDS_RECEIPT', 422, `Only ${(advanceable / 100).toFixed(2)} of this receipt is an advance (paid to Client Advances or beyond the invoices raised)`);
  }
  const gstRates = await getSetting<number[]>(tx, 'gst.rates');
  if (!gstRates.includes(input.gstBps)) throw new DomainError('GST_RATE_NOT_ALLOWED', 422, `${input.gstBps / 100}% is not one of the GST rates in Settings`);

  let projectState: string | null = null;
  if (receipt.projectId) {
    const [p] = await tx.select({ stateCode: projects.stateCode }).from(projects).where(eq(projects.id, receipt.projectId));
    projectState = p?.stateCode ?? null;
  }
  const companyState = await companyStateCode(tx);
  const pos = input.placeOfSupply ?? projectState ?? companyState;
  const interState = pos !== companyState;
  const split = splitInclusive(amount, input.gstBps, interState);

  const [adv] = await tx
    .insert(gstAdvances)
    .values({
      receiptVoucherId: receipt.id,
      partyId: party.id,
      projectId: receipt.projectId,
      receivedOn: receipt.date,
      amountPaise: amount,
      gstBps: input.gstBps,
      placeOfSupply: pos,
      interState,
      ...split,
      note: input.note ?? null,
      createdBy: actor.id,
    })
    .onConflictDoNothing()
    .returning();
  if (!adv) throw new DomainError('ALREADY_MARKED', 409, 'This receipt is already in the advances register for this client');

  const tax = split.cgstPaise + split.sgstPaise + split.igstPaise;
  let taxVoucherId: string | null = null;
  if (tax > 0) {
    const v = await createVoucher(
      tx,
      voucherCreateSchema.parse({
        type: 'journal',
        date: receipt.date,
        narration: `GST on advance from ${party.name} (receipt ${receipt.docNo}): ${input.gstBps / 100}% on ${(split.taxablePaise / 100).toFixed(2)}`,
        projectId: receipt.projectId,
        lines: [{ accountId: (await systemAccount(tx, GST_ON_ADVANCES_ACCOUNT)).id, debitPaise: tax }, ...(await taxLines(tx, split, 'credit'))],
      }),
      actor,
      audit,
    );
    taxVoucherId = v.id;
    await tx.update(gstAdvances).set({ taxVoucherId }).where(eq(gstAdvances.id, adv.id));
  }
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'gst_advances', entityId: adv.id, after: { ...adv, taxVoucherId } });
  return { ...adv, taxVoucherId };
}

/**
 * Sets off part of an advance against a posted tax invoice to the same client, raising the
 * journal voucher that reverses the advance tax (Dr output GST, Cr 1450). The advance's own
 * tax voucher must be approved first. The last set-off takes the exact remaining tax.
 */
export async function adjustAdvance(tx: Tx, id: string, input: { salesInvoiceId: string; taxablePaise: number; date: string }, actor: Actor, audit: AuditInfo = {}) {
  const [adv] = await tx.select().from(gstAdvances).where(eq(gstAdvances.id, id)).for('update');
  if (!adv) throw notFound();
  if (adv.taxVoucherId) {
    const [tv] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, adv.taxVoucherId));
    if (tv?.status !== 'posted') throw new DomainError('ADVANCE_TAX_NOT_POSTED', 409, 'Approve the GST voucher of this advance before setting it off');
  }
  // Locked: two set-offs against one invoice at once must see each other.
  const [inv] = await tx.select().from(salesInvoices).where(eq(salesInvoices.id, input.salesInvoiceId)).for('update');
  if (!inv || inv.status !== 'posted') throw new DomainError('INVOICE_NOT_POSTED', 422, 'Choose an approved tax invoice');
  if (inv.partyId !== adv.partyId) throw new DomainError('INVOICE_PARTY_MISMATCH', 422, 'The invoice is to a different client');
  if (inv.interState !== adv.interState) {
    throw new DomainError('INTER_STATE_MISMATCH', 422, `The advance was taxed as ${adv.interState ? 'inter-state (IGST)' : 'intra-state (CGST + SGST)'} but the invoice is ${inv.interState ? 'inter-state' : 'intra-state'}`);
  }
  if (input.date < inv.invoiceDate) throw new DomainError('BAD_DATE', 422, 'The set-off cannot be dated before the invoice');

  const done = await tx
    .select({ taxable: gstAdvanceAdjustments.taxablePaise, cgst: gstAdvanceAdjustments.cgstPaise, sgst: gstAdvanceAdjustments.sgstPaise, igst: gstAdvanceAdjustments.igstPaise, status: vouchers.status })
    .from(gstAdvanceAdjustments)
    .leftJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
    .where(eq(gstAdvanceAdjustments.advanceId, adv.id));
  const live = done.filter((d) => d.status !== 'cancelled');
  const left = {
    taxable: adv.taxablePaise - live.reduce((s, d) => s + d.taxable, 0),
    cgst: adv.cgstPaise - live.reduce((s, d) => s + d.cgst, 0),
    sgst: adv.sgstPaise - live.reduce((s, d) => s + d.sgst, 0),
    igst: adv.igstPaise - live.reduce((s, d) => s + d.igst, 0),
  };
  if (input.taxablePaise > left.taxable) {
    throw new DomainError('EXCEEDS_ADVANCE', 422, `Only ${(left.taxable / 100).toFixed(2)} of this advance is left to set off`);
  }
  const tax =
    input.taxablePaise === left.taxable
      ? { cgstPaise: left.cgst, sgstPaise: left.sgst, igstPaise: left.igst }
      : (() => {
          const t = taxOn(input.taxablePaise, adv.gstBps, adv.interState);
          return { cgstPaise: Math.min(t.cgstPaise, left.cgst), sgstPaise: Math.min(t.sgstPaise, left.sgst), igstPaise: Math.min(t.igstPaise, left.igst) };
        })();
  // What all advances have already set off against this invoice (live set-offs only).
  const [onInvoice] = await tx
    .select({
      taxable: sql<number>`coalesce(sum(${gstAdvanceAdjustments.taxablePaise}), 0)::bigint`.mapWith(Number),
      cgst: sql<number>`coalesce(sum(${gstAdvanceAdjustments.cgstPaise}), 0)::bigint`.mapWith(Number),
      sgst: sql<number>`coalesce(sum(${gstAdvanceAdjustments.sgstPaise}), 0)::bigint`.mapWith(Number),
      igst: sql<number>`coalesce(sum(${gstAdvanceAdjustments.igstPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(gstAdvanceAdjustments)
    .leftJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
    .where(and(eq(gstAdvanceAdjustments.salesInvoiceId, inv.id), sql`(${vouchers.status} is null or ${vouchers.status} <> 'cancelled')`));
  const over =
    onInvoice!.taxable + input.taxablePaise > inv.taxablePaise ||
    onInvoice!.cgst + tax.cgstPaise > inv.cgstPaise ||
    onInvoice!.sgst + tax.sgstPaise > inv.sgstPaise ||
    onInvoice!.igst + tax.igstPaise > inv.igstPaise;
  if (over) {
    throw new DomainError(
      'EXCEEDS_INVOICE',
      422,
      `Invoice ${inv.docNo} has ${((inv.taxablePaise - onInvoice!.taxable) / 100).toFixed(2)} of taxable value (and its tax) left to set off against advances`,
    );
  }
  const [row] = await tx
    .insert(gstAdvanceAdjustments)
    .values({ advanceId: adv.id, salesInvoiceId: inv.id, date: input.date, taxablePaise: input.taxablePaise, ...tax, createdBy: actor.id })
    .returning();
  const total = tax.cgstPaise + tax.sgstPaise + tax.igstPaise;
  let voucherId: string | null = null;
  if (total > 0) {
    const [party] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, adv.partyId));
    const v = await createVoucher(
      tx,
      voucherCreateSchema.parse({
        type: 'journal',
        date: input.date,
        narration: `GST on advance from ${party?.name ?? 'client'} set off against invoice ${inv.docNo}`,
        projectId: adv.projectId,
        lines: [...(await taxLines(tx, tax, 'debit')), { accountId: (await systemAccount(tx, GST_ON_ADVANCES_ACCOUNT)).id, creditPaise: total }],
      }),
      actor,
      audit,
    );
    voucherId = v.id;
    await tx.update(gstAdvanceAdjustments).set({ voucherId }).where(eq(gstAdvanceAdjustments.id, row!.id));
  }
  await writeAudit(tx, { actor, ...audit, action: 'adjust', entity: 'gst_advances', entityId: adv.id, after: { ...row, voucherId } });
  return { ...row!, voucherId };
}

// A receipt whose advance tax is booked cannot be cancelled on its own: the output GST on it
// would stay in the books with no receipt behind it. Cancel the advance's GST voucher first.
registerVoucherGuard({
  async beforeCancel(tx, doc) {
    if (doc.type !== 'receipt') return;
    const live = await tx
      .select({ docNo: vouchers.docNo })
      .from(gstAdvances)
      .innerJoin(vouchers, eq(vouchers.id, gstAdvances.taxVoucherId))
      .where(and(eq(gstAdvances.receiptVoucherId, doc.id), sql`${vouchers.status} <> 'cancelled'`));
    if (live.length > 0) {
      throw new DomainError(
        'RECEIPT_HAS_GST_ADVANCE',
        409,
        `GST on this advance is booked (${live.map((l) => l.docNo ?? 'draft voucher').join(', ')}); cancel that voucher first`,
      );
    }
  },
});

/** GST on advances in a month (approved vouchers only): tax booked on receipts and tax set off on invoices. */
export async function advancesForMonth(db: DbOrTx, from: string, to: string) {
  const [rec] = await db
    .select({ tax: sql<number>`coalesce(sum(${gstAdvances.cgstPaise} + ${gstAdvances.sgstPaise} + ${gstAdvances.igstPaise}), 0)::bigint`.mapWith(Number) })
    .from(gstAdvances)
    .innerJoin(vouchers, eq(vouchers.id, gstAdvances.taxVoucherId))
    .where(and(eq(vouchers.status, 'posted'), sql`${gstAdvances.receivedOn} between ${from} and ${to}`));
  const [adj] = await db
    .select({ tax: sql<number>`coalesce(sum(${gstAdvanceAdjustments.cgstPaise} + ${gstAdvanceAdjustments.sgstPaise} + ${gstAdvanceAdjustments.igstPaise}), 0)::bigint`.mapWith(Number) })
    .from(gstAdvanceAdjustments)
    .innerJoin(vouchers, eq(vouchers.id, gstAdvanceAdjustments.voucherId))
    .where(and(eq(vouchers.status, 'posted'), sql`${gstAdvanceAdjustments.date} between ${from} and ${to}`));
  const [open] = await db
    .select({
      tax: sql<number>`coalesce(sum(a.cgst_paise + a.sgst_paise + a.igst_paise) - coalesce((select sum(j.cgst_paise + j.sgst_paise + j.igst_paise) from gst_advance_adjustments j join vouchers jv on jv.id = j.voucher_id where jv.status = 'posted' and j.date <= ${to}), 0), 0)::bigint`.mapWith(Number),
    })
    .from(sql`gst_advances a join vouchers v on v.id = a.tax_voucher_id`)
    .where(sql`v.status = 'posted' and a.received_on <= ${to}`);
  return { taxOnAdvancesPaise: rec?.tax ?? 0, setOffPaise: adj?.tax ?? 0, openBalancePaise: open?.tax ?? 0 };
}
