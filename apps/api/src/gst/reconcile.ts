import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, isNull, not, sql } from 'drizzle-orm';
import {
  fyOf,
  fyRange,
  GST_RECON_TOLERANCE_PAISE,
  GSTR2B_CDNR_UNVERIFIED,
  Gstr2bFormatError,
  normalizeBillNo,
  parseGstr2b,
  type GstReconResolution,
  type GstReconStatus,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { debitNotes, purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { gstr2bImports, gstr2bRecords, gstReconItems } from '../db/schema/gst.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { monthRange } from '../reports/gst-summary.js';
import { getSetting } from '../masters/settings.js';
import { registerEscalationSource } from '../alerts/escalations.js';
import { rupeesText } from '../alerts/text.js';
import { decisionRevision, lockReconciliation, replaceReconciliation, requirePostedSource, staleReason, staleReview, staleSource } from './reconciliationEvidence.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

const formatRupees = rupeesText;

/** Imports a GSTR-2B JSON file for its period (or `period`), replacing an earlier import of that period, then reconciles it. */
export async function importGstr2b(
  tx: Tx,
  input: { content: string; fileName?: string; period?: string },
  actor: Actor,
  audit: AuditInfo = {},
) {
  let json: unknown;
  try {
    json = JSON.parse(input.content);
  } catch {
    throw new DomainError('GSTR2B_FORMAT', 422, 'The file is not valid JSON. Download the JSON (not Excel) from GSTR-2B on the GST portal.');
  }
  let parsed;
  try {
    parsed = parseGstr2b(json);
  } catch (err) {
    if (err instanceof Gstr2bFormatError) throw new DomainError('GSTR2B_FORMAT', 422, err.message);
    throw err;
  }
  const period = input.period ?? parsed.period;
  if (!period) throw new DomainError('PERIOD_REQUIRED', 422, 'The file has no return period; choose the month');
  if (input.period && parsed.period && input.period !== parsed.period) {
    throw new DomainError('PERIOD_MISMATCH', 422, `This file is for ${parsed.period}, not ${input.period}`);
  }

  for (const [rows, what] of [[parsed.invoices, 'invoice'], [parsed.creditNotes, 'credit note']] as const) {
    const seen = new Set<string>();
    for (const row of rows) {
      const key = JSON.stringify([row.ctin, row.invoiceNo, row.invoiceDate]);
      if (seen.has(key)) throw new DomainError('GSTR2B_DUPLICATE', 422, `The file repeats ${what} ${row.invoiceNo} for ${row.ctin} on ${row.invoiceDate}. Check the file and try again.`);
      seen.add(key);
    }
  }
  await lockReconciliation(tx);
  await tx.update(gstr2bImports).set({ replacedAt: new Date() }).where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const [imp] = await tx
    .insert(gstr2bImports)
    .values({
      period,
      fileName: input.fileName ?? null,
      gstin: parsed.gstin,
      generatedOn: parsed.generatedOn,
      invoiceCount: parsed.invoices.length,
      creditNoteCount: parsed.creditNotes.length,
      skipped: parsed.skipped,
      importedBy: actor.id,
    })
    .returning();

  const docs = [
    ...parsed.invoices.map((inv) => ({ ...inv, docType: 'invoice' as const })),
    ...parsed.creditNotes.map((n) => ({ ...n, docType: 'credit_note' as const })),
  ];
  const gstins = [...new Set(docs.map((i) => i.ctin))];
  const partyByGstin = new Map(
    gstins.length === 0
      ? []
      : (await tx.select({ id: parties.id, gstin: parties.gstin }).from(parties).where(inArray(parties.gstin, gstins))).map((p) => [p.gstin!, p.id]),
  );
  if (docs.length > 0) {
    // Inserted in chunks to stay well under the bind-parameter limit on large files.
    for (let i = 0; i < docs.length; i += 500) {
      await tx.insert(gstr2bRecords).values(
        docs.slice(i, i + 500).map((inv) => ({
          importId: imp!.id,
          period,
          docType: inv.docType,
          ctin: inv.ctin,
          supplierName: inv.supplierName,
          invoiceNo: inv.invoiceNo,
          invoiceNoNorm: normalizeBillNo(inv.invoiceNo),
          invoiceDate: inv.invoiceDate,
          invoiceValuePaise: inv.invoiceValuePaise,
          taxablePaise: inv.taxablePaise,
          igstPaise: inv.igstPaise,
          cgstPaise: inv.cgstPaise,
          sgstPaise: inv.sgstPaise,
          cessPaise: inv.cessPaise,
          placeOfSupply: inv.placeOfSupply,
          reverseCharge: inv.reverseCharge,
          itcAvailable: inv.itcAvailable,
          partyId: partyByGstin.get(inv.ctin) ?? null,
        })),
      );
    }
  }
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'import',
    entity: 'gstr2b_imports',
    entityId: imp!.id,
    after: { period, fileName: input.fileName ?? null, invoices: parsed.invoices.length, creditNotes: parsed.creditNotes.length, skipped: parsed.skipped, gstin: parsed.gstin },
  });
  const recon = await reconcilePeriod(tx, period, actor, audit);
  const warnings = gstinWarning(parsed.gstin, await companyGstin(tx));
  // Pass 8, 1.3: the credit-note field names are not yet checked against a real downloaded file.
  if (parsed.creditNotes.length > 0) warnings.push(GSTR2B_CDNR_UNVERIFIED);
  return { import: imp!, warnings, recon };
}

async function companyGstin(db: DbOrTx): Promise<string | null> {
  return (await getSetting<string | null>(db, 'company.gstin').catch(() => null)) ?? null;
}

function gstinWarning(fileGstin: string | null, ours: string | null): string[] {
  if (fileGstin && ours && fileGstin !== ours) return [`The file is for GSTIN ${fileGstin}, but the company GSTIN is ${ours}`];
  return [];
}

interface BookBill {
  /** A purchase bill, or a contractor's RA bill (its contractor bill number is the invoice). */
  kind: 'purchase' | 'ra';
  id: string;
  partyId: string;
  partyName: string;
  gstin: string;
  billNo: string;
  billNoNorm: string;
  billDate: string;
  taxablePaise: number;
  taxPaise: number;
  itcPaise: number;
}

/**
 * Inward supplies in the books: posted purchase bills from GST-registered suppliers, and posted
 * RA bills of GST-registered contractors (keyed by the contractor's own bill number), dated from
 * `from`. A run reads the period's financial year and the one before: input credit on an older
 * invoice can no longer be claimed, and reading every bill since inception grows without limit.
 */
async function bookBills(db: DbOrTx, from: string): Promise<BookBill[]> {
  const rows = await db
    .select({
      id: purchaseBills.id,
      partyId: purchaseBills.partyId,
      partyName: parties.name,
      gstin: parties.gstin,
      billNo: purchaseBills.billNo,
      billNoNorm: purchaseBills.billNoNorm,
      billDate: purchaseBills.billDate,
      taxablePaise: purchaseBills.taxablePaise,
      taxPaise: sql<number>`(${purchaseBills.cgstPaise} + ${purchaseBills.sgstPaise} + ${purchaseBills.igstPaise})::bigint`.mapWith(Number),
      itcPaise: sql<number>`coalesce((select sum(l.cgst_paise + l.sgst_paise + l.igst_paise) from ${purchaseBillLines} l where l.bill_id = ${purchaseBills.id} and l.itc_eligible), 0)::bigint`.mapWith(Number),
    })
    .from(purchaseBills)
    .innerJoin(parties, eq(parties.id, purchaseBills.partyId))
    .where(
      and(
        eq(purchaseBills.status, 'posted'),
        isNotNull(parties.gstin),
        sql`${purchaseBills.billDate} >= ${from}`,
      ),
    )
    .orderBy(asc(purchaseBills.billDate));
  const ra = await db
    .select({
      id: raBills.id,
      partyId: raBills.contractorId,
      partyName: parties.name,
      gstin: parties.gstin,
      billNo: sql<string>`coalesce(${raBills.contractorBillNo}, ${raBills.docNo})`,
      billDate: raBills.billDate,
      taxablePaise: raBills.grossPaise,
      taxPaise: sql<number>`(${raBills.cgstPaise} + ${raBills.sgstPaise} + ${raBills.igstPaise})::bigint`.mapWith(Number),
      itcEligible: raBills.itcEligible,
    })
    .from(raBills)
    .innerJoin(parties, eq(parties.id, raBills.contractorId))
    .where(
      and(
        eq(raBills.status, 'posted'),
        eq(raBills.gstRegistered, true),
        isNotNull(parties.gstin),
        sql`${raBills.billDate} >= ${from}`,
      ),
    )
    .orderBy(asc(raBills.billDate));
  return [
    ...rows.map((r) => ({ ...r, kind: 'purchase' as const, gstin: r.gstin!.toUpperCase() })),
    ...ra.map(({ itcEligible, ...r }) => ({
      ...r,
      kind: 'ra' as const,
      gstin: r.gstin!.toUpperCase(),
      billNoNorm: normalizeBillNo(r.billNo),
      itcPaise: itcEligible ? r.taxPaise : 0,
    })),
  ].sort((a, b) => a.billDate.localeCompare(b.billDate));
}

/** First day of the financial year before the one `period` (YYYY-MM) falls in. */
function previousFyStart(period: string): string {
  const { from } = fyRange(fyOf(`${period}-01`));
  return `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`;
}

/**
 * Supplier invoice numbers restart every financial year, so one number is the same invoice
 * only in the same year, or a few days apart across 31 March (books 31 Mar, invoice 1 Apr).
 */
const NEAR_YEAR_END_DAYS = 7;
const sameInvoiceWindow = (booksDate: string, portalDate: string) =>
  fyOf(booksDate) === fyOf(portalDate) || Math.abs(Date.parse(booksDate) - Date.parse(portalDate)) <= NEAR_YEAR_END_DAYS * 86_400_000;

/** The books-side reference of a reconciliation row. */
const bookRef = (b: BookBill) => (b.kind === 'ra' ? { raBillId: b.id } : { billId: b.id });

const near = (a: number, b: number) => Math.abs(a - b) <= GST_RECON_TOLERANCE_PAISE;

type NewItem = typeof gstReconItems.$inferInsert;

/**
 * Rebuilds the reconciliation of a period: each GSTR-2B invoice of the current import is
 * matched to a posted purchase bill or contractor RA bill by supplier GSTIN + bill number (same financial
 * year, or within a week across 31 March; suppliers
 * often report late); then by bill number and amounts under another GSTIN; else it is
 * missing in the books. Bills dated in the period that no current 2B record (of any period)
 * matches are missing in 2B. Values within ₹1 count as equal. The accountant's resolution
 * on a row survives a re-run when its evidence is unchanged.
 */
export async function reconcilePeriod(tx: Tx, period: string, actor: Actor, audit: AuditInfo = {}) {
  await lockReconciliation(tx);
  const [imp] = await tx
    .select()
    .from(gstr2bImports)
    .where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const allRecords = imp ? await tx.select().from(gstr2bRecords).where(eq(gstr2bRecords.importId, imp.id)) : [];
  const records = allRecords.filter((r) => r.docType === 'invoice');
  const all = await bookBills(tx, previousFyStart(period));
  const byKey = new Map<string, BookBill[]>();
  const byNo = new Map<string, BookBill[]>();
  for (const b of all) {
    const k = `${b.gstin}|${b.billNoNorm}`;
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
    byNo.set(b.billNoNorm, [...(byNo.get(b.billNoNorm) ?? []), b]);
  }
  const used = new Set<string>();
  const items: NewItem[] = [];

  // Reserve literal references first. The order of invoices in a portal download
  // must not let a normalized or wrong-GSTIN fallback take a stronger match.
  const ordered = records.map(r => {
    const candidates = (byKey.get(`${r.ctin}|${r.invoiceNoNorm}`) ?? [])
      .filter(b => sameInvoiceWindow(b.billDate, r.invoiceDate));
    const rank = (b: BookBill) => (b.billNo === r.invoiceNo ? 0 : 2) + (b.billDate === r.invoiceDate ? 0 : 1);
    candidates.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
    return { r, candidates, priority: candidates[0] ? rank(candidates[0]) : 4 };
  }).sort((a, b) => a.priority - b.priority || a.r.ctin.localeCompare(b.r.ctin) ||
    a.r.invoiceNo.localeCompare(b.r.invoiceNo) || a.r.invoiceDate.localeCompare(b.r.invoiceDate));

  for (const { r, candidates } of ordered) {
    const portalTax = r.igstPaise + r.cgstPaise + r.sgstPaise + r.cessPaise;
    const base: NewItem = {
      period,
      status: 'matched',
      recordId: r.id,
      recordKey: `${r.ctin}|${r.invoiceNoNorm}`,
      ctin: r.ctin,
      invoiceNo: r.invoiceNo,
      partyId: r.partyId,
      portalDate: r.invoiceDate,
      portalTaxablePaise: r.taxablePaise,
      portalTaxPaise: portalTax,
    };
    const exact = candidates.find(b => !used.has(b.id));
    if (exact) {
      used.add(exact.id);
      const withBill = {
        ...base,
        ...bookRef(exact),
        partyId: exact.partyId,
        booksDate: exact.billDate,
        booksTaxablePaise: exact.taxablePaise,
        booksTaxPaise: exact.taxPaise,
      };
      const unavailable = r.itcAvailable ? '' : ' GSTR-2B marks ITC as not available.';
      if (!near(exact.taxablePaise, r.taxablePaise) || !near(exact.taxPaise, portalTax)) {
        const diff: string[] = [];
        if (!near(exact.taxablePaise, r.taxablePaise)) diff.push(`taxable ${formatRupees(exact.taxablePaise)} in books, ${formatRupees(r.taxablePaise)} in 2B`);
        if (!near(exact.taxPaise, portalTax)) diff.push(`tax ${formatRupees(exact.taxPaise)} in books, ${formatRupees(portalTax)} in 2B`);
        items.push({ ...withBill, status: 'amount_mismatch', itcAtRiskPaise: r.itcAvailable ? Math.max(0, exact.itcPaise - portalTax) : exact.itcPaise, detail: `Values differ: ${diff.join('; ')}.${unavailable}` });
      } else if (exact.billDate !== r.invoiceDate) {
        items.push({ ...withBill, status: 'date_mismatch', itcAtRiskPaise: r.itcAvailable ? 0 : exact.itcPaise, detail: `Bill date ${exact.billDate} in books, ${r.invoiceDate} in 2B.${unavailable}` });
      } else if (!r.itcAvailable) {
        items.push({ ...withBill, status: 'matched', itcAtRiskPaise: exact.itcPaise, detail: 'Matched, but GSTR-2B marks ITC as not available on this invoice' });
      } else {
        items.push({ ...withBill, status: 'matched', itcAtRiskPaise: 0, detail: r.reverseCharge ? 'Reverse charge invoice' : null });
      }
      continue;
    }
    const other = (byNo.get(r.invoiceNoNorm) ?? []).find((b) => b.gstin !== r.ctin && !used.has(b.id) && sameInvoiceWindow(b.billDate, r.invoiceDate) && near(b.taxablePaise, r.taxablePaise) && near(b.taxPaise, portalTax));
    if (other) {
      used.add(other.id);
      items.push({
        ...base,
        status: 'gstin_mismatch',
        ...bookRef(other),
        partyId: other.partyId,
        booksDate: other.billDate,
        booksTaxablePaise: other.taxablePaise,
        booksTaxPaise: other.taxPaise,
        itcAtRiskPaise: other.itcPaise,
        detail: `Bill is on ${other.partyName} (${other.gstin}); 2B shows supplier GSTIN ${r.ctin}`,
      });
      continue;
    }
    items.push({
      ...base,
      status: 'missing_in_books',
      itcAtRiskPaise: 0,
      detail: r.itcAvailable ? `${formatRupees(portalTax)} of ITC available in 2B is not booked` : 'Not in books (ITC not available per 2B)',
    });
  }

  // Bills of the period that no current 2B record (this or any other period) explains.
  const { from, to } = monthRange(period);
  const periodBills = all.filter(b => b.billDate >= from && b.billDate <= to && !used.has(b.id) && b.taxPaise > 0);
  if (periodBills.length > 0) {
    // A different period can explain only the exact source it has reconciled.
    // A cancelled predecessor, even with the same reference, cannot cover a new bill.
    const elsewhere = await tx
      .select({ ctin: gstReconItems.ctin, billId: gstReconItems.billId, raBillId: gstReconItems.raBillId })
      .from(gstReconItems)
      .where(and(isNotNull(gstReconItems.recordId), sql`${gstReconItems.period} <> ${period}`,
        sql`${gstReconItems.booksDate} between ${from} and ${to}`));
    const seen = new Set(elsewhere.map(e => `${e.ctin}|${e.billId ?? e.raBillId}`));
    // A later month's current 2B import may carry the invoice before that month is reconciled
    // again (code check 14 Dec, M-2). Its record explains the bill unless that month's
    // reconciliation already tied the record to a different bill (a reused reference).
    const records = await tx
      .select({ id: gstr2bRecords.id, ctin: gstr2bRecords.ctin, no: gstr2bRecords.invoiceNoNorm, date: gstr2bRecords.invoiceDate })
      .from(gstr2bRecords)
      .innerJoin(gstr2bImports, eq(gstr2bImports.id, gstr2bRecords.importId))
      .where(and(isNull(gstr2bImports.replacedAt), sql`${gstr2bRecords.period} <> ${period}`, eq(gstr2bRecords.docType, 'invoice'),
        inArray(gstr2bRecords.invoiceNoNorm, [...new Set(periodBills.map(b => b.billNoNorm))])));
    const tied = records.length === 0 ? [] : await tx
      .select({ recordId: gstReconItems.recordId, billId: gstReconItems.billId, raBillId: gstReconItems.raBillId })
      .from(gstReconItems)
      .where(inArray(gstReconItems.recordId, records.map(r => r.id)));
    const tiedTo = new Map(tied.map(t => [t.recordId!, t.billId ?? t.raBillId]));
    const carried = (b: BookBill) => records.some(r => r.ctin === b.gstin && r.no === b.billNoNorm && sameInvoiceWindow(b.billDate, r.date)
      && (!tiedTo.get(r.id) || tiedTo.get(r.id) === b.id));
    for (const b of periodBills) {
      if (seen.has(`${b.gstin}|${b.id}`) || carried(b)) continue;
      items.push({
        period,
        status: 'missing_in_2b',
        ...bookRef(b),
        partyId: b.partyId,
        ctin: b.gstin,
        invoiceNo: b.billNo,
        booksDate: b.billDate,
        booksTaxablePaise: b.taxablePaise,
        booksTaxPaise: b.taxPaise,
        itcAtRiskPaise: b.itcPaise,
        detail: imp ? 'No GSTR-2B record is matched to this bill' : 'No GSTR-2B imported for this month yet',
      });
    }
  }

  items.push(...(await reconcileCreditNotes(tx, period, allRecords.filter((r) => r.docType === 'credit_note'), Boolean(imp))));

  await replaceReconciliation(tx, period, items, allRecords, imp?.gstin ?? null);
  await writeAudit(tx, { actor, ...audit, action: 'reconcile', entity: 'gst_recon_items', entityId: period, after: countByStatus(items) });
  return reconSummary(tx, period);
}

interface BookDebitNote {
  id: string;
  partyId: string;
  gstin: string;
  docNo: string | null;
  noteNo: string | null;
  noteNoNorm: string | null;
  noteDate: string | null;
  date: string;
  taxablePaise: number;
  taxPaise: number;
}

/** Posted debit notes to GST-registered suppliers, dated from `from`. */
async function bookDebitNotes(db: DbOrTx, from: string): Promise<BookDebitNote[]> {
  const rows = await db
    .select({
      id: debitNotes.id,
      partyId: debitNotes.partyId,
      gstin: parties.gstin,
      docNo: debitNotes.docNo,
      noteNo: debitNotes.supplierNoteNo,
      noteNoNorm: debitNotes.supplierNoteNoNorm,
      noteDate: debitNotes.supplierNoteDate,
      date: debitNotes.date,
      taxablePaise: debitNotes.taxablePaise,
      taxPaise: sql<number>`(${debitNotes.cgstPaise} + ${debitNotes.sgstPaise} + ${debitNotes.igstPaise})::bigint`.mapWith(Number),
    })
    .from(debitNotes)
    .innerJoin(parties, eq(parties.id, debitNotes.partyId))
    .where(and(eq(debitNotes.status, 'posted'), isNotNull(parties.gstin), sql`${debitNotes.date} >= ${from}`))
    .orderBy(asc(debitNotes.date), asc(debitNotes.id));
  return rows.map((r) => ({ ...r, gstin: r.gstin!.toUpperCase() }));
}

/**
 * Pass 8, 1.3: GSTR-2B credit notes against our posted debit notes, by supplier GSTIN and the
 * supplier's credit note number (normalised): matched when the total tax agrees to the rupee,
 * else amount_mismatch; a 2B note with no debit note is missing_in_books (its credit should be
 * reversed in the books); a debit note dated in the period that no current 2B credit note (of
 * any period) explains is missing_in_2b. ITC at risk is the input credit the books still carry
 * that the 2B has reversed.
 */
async function reconcileCreditNotes(tx: Tx, period: string, notes: Array<typeof gstr2bRecords.$inferSelect>, imported: boolean): Promise<NewItem[]> {
  const books = await bookDebitNotes(tx, previousFyStart(period));
  const byKey = new Map<string, BookDebitNote[]>();
  for (const d of books) {
    if (!d.noteNoNorm) continue;
    const k = `${d.gstin}|${d.noteNoNorm}`;
    byKey.set(k, [...(byKey.get(k) ?? []), d]);
  }
  const used = new Set<string>();
  const items: NewItem[] = [];
  const ordered = [...notes].sort((a, b) => a.ctin.localeCompare(b.ctin) || a.invoiceNo.localeCompare(b.invoiceNo) || a.invoiceDate.localeCompare(b.invoiceDate));
  for (const r of ordered) {
    const portalTax = r.igstPaise + r.cgstPaise + r.sgstPaise + r.cessPaise;
    const base: NewItem = {
      period,
      status: 'matched',
      recordId: r.id,
      recordKey: `CN|${r.ctin}|${r.invoiceNoNorm}`,
      ctin: r.ctin,
      invoiceNo: r.invoiceNo,
      partyId: r.partyId,
      portalDate: r.invoiceDate,
      portalTaxablePaise: r.taxablePaise,
      portalTaxPaise: portalTax,
    };
    const dn = (byKey.get(`${r.ctin}|${r.invoiceNoNorm}`) ?? []).find((d) => !used.has(d.id) && sameInvoiceWindow(d.noteDate ?? d.date, r.invoiceDate));
    if (!dn) {
      items.push({
        ...base,
        status: 'missing_in_books',
        itcAtRiskPaise: r.itcAvailable ? portalTax : 0,
        detail: `The supplier's credit note reverses ${formatRupees(portalTax)} of input credit, but no approved debit note has this credit note number.`,
      });
      continue;
    }
    used.add(dn.id);
    const withNote = { ...base, debitNoteId: dn.id, partyId: dn.partyId, booksDate: dn.date, booksTaxablePaise: dn.taxablePaise, booksTaxPaise: dn.taxPaise };
    if (!near(dn.taxPaise, portalTax)) {
      items.push({
        ...withNote,
        status: 'amount_mismatch',
        itcAtRiskPaise: Math.max(0, portalTax - dn.taxPaise),
        detail: `Tax differs: ${formatRupees(dn.taxPaise)} on debit note ${dn.docNo ?? ''}, ${formatRupees(portalTax)} on the credit note in 2B.`,
      });
    } else {
      items.push({ ...withNote, status: 'matched', itcAtRiskPaise: 0, detail: null });
    }
  }

  const { from, to } = monthRange(period);
  const open = books.filter((d) => d.date >= from && d.date <= to && !used.has(d.id) && d.taxPaise > 0);
  if (open.length === 0) return items;
  const keys = [...new Set(open.map((d) => d.noteNoNorm).filter((k): k is string => !!k))];
  const elsewhere = keys.length === 0 ? [] : await tx
    .select({ ctin: gstr2bRecords.ctin, no: gstr2bRecords.invoiceNoNorm, date: gstr2bRecords.invoiceDate })
    .from(gstr2bRecords)
    .innerJoin(gstr2bImports, eq(gstr2bImports.id, gstr2bRecords.importId))
    .where(and(isNull(gstr2bImports.replacedAt), sql`${gstr2bRecords.period} <> ${period}`, eq(gstr2bRecords.docType, 'credit_note'), inArray(gstr2bRecords.invoiceNoNorm, keys)));
  for (const d of open) {
    if (elsewhere.some((e) => e.ctin === d.gstin && e.no === d.noteNoNorm && sameInvoiceWindow(d.noteDate ?? d.date, e.date))) continue;
    items.push({
      period,
      status: 'missing_in_2b',
      debitNoteId: d.id,
      partyId: d.partyId,
      ctin: d.gstin,
      invoiceNo: d.noteNo ?? d.docNo ?? 'Debit note',
      booksDate: d.date,
      booksTaxablePaise: d.taxablePaise,
      booksTaxPaise: d.taxPaise,
      itcAtRiskPaise: 0,
      detail: !d.noteNo
        ? `Debit note ${d.docNo ?? ''} has no supplier credit note number, so it cannot be matched.`
        : imported
          ? `The supplier's credit note is not in GSTR-2B. Input credit reversed in the books (${formatRupees(d.taxPaise)}) stays with the supplier on the portal until they file it.`
          : 'No GSTR-2B imported for this month yet',
    });
  }
  return items;
}

function countByStatus(items: Array<{ status: string }>) {
  const c: Record<GstReconStatus, number> = { matched: 0, amount_mismatch: 0, date_mismatch: 0, gstin_mismatch: 0, missing_in_books: 0, missing_in_2b: 0 };
  for (const i of items) c[i.status as GstReconStatus] += 1;
  return c;
}

/** Counts, match rate and ITC at risk of a period's reconciliation, with its import. */
export async function reconSummary(db: DbOrTx, period: string) {
  const rows = await db
    .select({
      stale: staleSource,
      status: gstReconItems.status,
      resolution: gstReconItems.resolution,
      itcAtRisk: gstReconItems.itcAtRiskPaise,
      portalTax: gstReconItems.portalTaxPaise,
      available: gstr2bRecords.itcAvailable,
      docType: gstr2bRecords.docType,
      debitNoteId: gstReconItems.debitNoteId,
    })
    .from(gstReconItems)
    .leftJoin(gstr2bRecords, eq(gstr2bRecords.id, gstReconItems.recordId))
    .where(eq(gstReconItems.period, period));
  const [imp] = await db
    .select({ id: gstr2bImports.id, fileName: gstr2bImports.fileName, importedAt: gstr2bImports.importedAt, invoiceCount: gstr2bImports.invoiceCount, creditNoteCount: gstr2bImports.creditNoteCount, skipped: gstr2bImports.skipped, gstin: gstr2bImports.gstin })
    .from(gstr2bImports)
    .where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const items = rows.filter(i => !i.stale);
  // Pass 8, 1.3: counts and the match rate are of bills; credit-note rows have their own section.
  const bills = items.filter((i) => i.docType !== 'credit_note' && !i.debitNoteId);
  const counts = countByStatus(bills);
  const considered = bills.length - counts.missing_in_books;
  const unresolved = items.filter((i) => (i.status !== 'matched' || i.itcAtRisk > 0) && i.resolution !== 'accepted');
  return {
    period,
    import: imp ?? null,
    counts,
    total: bills.length,
    staleCount: rows.length - items.length,
    /** Matched bills over bills considered (all except 2B-only rows), in basis points. */
    matchRateBps: considered > 0 ? Math.round((counts.matched * 10000) / considered) : null,
    itcAtRiskPaise: items.filter((i) => i.resolution !== 'accepted').reduce((s, i) => s + i.itcAtRisk, 0),
    /** ITC in 2B that is not booked yet (missing in books). */
    unclaimedItcPaise: items.filter((i) => i.status === 'missing_in_books' && i.available && i.docType !== 'credit_note').reduce((s, i) => s + (i.portalTax ?? 0), 0),
    openIssues: unresolved.filter((i) => i.resolution === 'open').length,
    flagged: unresolved.filter((i) => i.resolution === 'flagged').length,
  };
}

/** Rows of a period's reconciliation with party names. */
export async function reconItems(db: DbOrTx, period: string, status?: GstReconStatus) {
  const rows = await db
    .select({
      staleReason,
      id: gstReconItems.id,
      status: gstReconItems.status,
      recordId: gstReconItems.recordId,
      billId: gstReconItems.billId,
      raBillId: gstReconItems.raBillId,
      debitNoteId: gstReconItems.debitNoteId,
      /** Pass 8, 1.3: 'credit_note' for a supplier credit note against our debit note. */
      docType: sql<'invoice' | 'credit_note'>`case when ${gstReconItems.debitNoteId} is not null or ${gstr2bRecords.docType} = 'credit_note' then 'credit_note' else 'invoice' end`,
      partyId: gstReconItems.partyId,
      partyName: parties.name,
      supplierName: gstr2bRecords.supplierName,
      ctin: gstReconItems.ctin,
      invoiceNo: gstReconItems.invoiceNo,
      portalDate: gstReconItems.portalDate,
      booksDate: gstReconItems.booksDate,
      portalTaxablePaise: gstReconItems.portalTaxablePaise,
      booksTaxablePaise: gstReconItems.booksTaxablePaise,
      portalTaxPaise: gstReconItems.portalTaxPaise,
      booksTaxPaise: gstReconItems.booksTaxPaise,
      itcAtRiskPaise: gstReconItems.itcAtRiskPaise,
      detail: gstReconItems.detail,
      resolution: gstReconItems.resolution,
      note: gstReconItems.note,
      resolvedAt: gstReconItems.resolvedAt,
    })
    .from(gstReconItems)
    .leftJoin(parties, eq(parties.id, gstReconItems.partyId))
    .leftJoin(gstr2bRecords, eq(gstr2bRecords.id, gstReconItems.recordId))
    .where(and(eq(gstReconItems.period, period), status ? eq(gstReconItems.status, status) : undefined))
    .orderBy(asc(gstReconItems.status), asc(gstReconItems.invoiceNo));
  return rows.map(row => ({ ...row, stale: row.staleReason !== null, revision: decisionRevision(row) }));
}

/** Records the accountant's decision on a row (accept the difference, flag it to hold the GST, or reopen). */
export async function resolveReconItem(tx: Tx, id: string, resolution: GstReconResolution, note: string | undefined, actor: Actor, audit: AuditInfo = {}, expectedRevision?: string) {
  await lockReconciliation(tx);
  const [before] = await tx.select().from(gstReconItems).where(eq(gstReconItems.id, id)).for('update');
  if (!before) throw new DomainError('RECON_ITEM_NOT_FOUND', 404, 'This row was replaced. Check the current reconciliation.');
  if (expectedRevision !== undefined && decisionRevision(before) !== expectedRevision) throw staleReview();
  if ((resolution === 'open') === (before.resolution === 'open')) throw staleReview();
  await requirePostedSource(tx, before);
  if (before.status === 'matched' && before.itcAtRiskPaise === 0 && resolution !== 'open') {
    throw new DomainError('NOTHING_TO_RESOLVE', 409, 'This invoice is matched; there is nothing to resolve');
  }
  if (resolution === 'flagged' && before.itcAtRiskPaise === 0) {
    throw new DomainError('NOTHING_TO_HOLD', 409, 'There is no GST to hold on this row.');
  }
  const [after] = await tx
    .update(gstReconItems)
    .set(
      resolution === 'open'
        // Reopening starts a new review. Retire the old URL for clients without
        // If-Match as well. The audit entry below records both identities.
        ? { id: randomUUID(), resolution, note: null, resolvedBy: null, resolvedAt: null }
        : { resolution, note: note ?? null, resolvedBy: actor.id, resolvedAt: new Date() },
    )
    .where(eq(gstReconItems.id, id))
    .returning();
  await writeAudit(tx, { actor, ...audit, action: resolution === 'open' ? 'reopen' : resolution, entity: 'gst_recon_items', entityId: id, before, after });
  return after!;
}

/** GST to hold back from each supplier: ITC at risk on rows flagged (or still open) across periods. */
export async function gstHolds(db: DbOrTx) {
  return db
    .select({
      partyId: gstReconItems.partyId,
      partyName: parties.name,
      flaggedPaise: sql<number>`coalesce(sum(${gstReconItems.itcAtRiskPaise}) filter (where ${gstReconItems.resolution} = 'flagged'), 0)::bigint`.mapWith(Number),
      openPaise: sql<number>`coalesce(sum(${gstReconItems.itcAtRiskPaise}) filter (where ${gstReconItems.resolution} = 'open'), 0)::bigint`.mapWith(Number),
      invoices: sql<number>`count(*)::int`,
    })
    .from(gstReconItems)
    .innerJoin(parties, eq(parties.id, gstReconItems.partyId))
    .where(and(not(staleSource), sql`${gstReconItems.itcAtRiskPaise} > 0`, sql`${gstReconItems.resolution} <> 'accepted'`))
    .groupBy(gstReconItems.partyId, parties.name)
    .orderBy(sql`3 desc`);
}

registerEscalationSource('gst_mismatch', {
  label: 'GSTR-2B mismatch not resolved',
  async list(db) {
    const rows = await db
      .select({ id: gstReconItems.id, period: gstReconItems.period, status: gstReconItems.status, invoiceNo: gstReconItems.invoiceNo, partyName: parties.name, ctin: gstReconItems.ctin, createdAt: gstReconItems.createdAt })
      .from(gstReconItems)
      .leftJoin(parties, eq(parties.id, gstReconItems.partyId))
      .where(and(not(staleSource), sql`(${gstReconItems.status} <> 'matched' or ${gstReconItems.itcAtRiskPaise} > 0)`, eq(gstReconItems.resolution, 'open')));
    return rows.map((r) => ({
      entityType: 'gst_recon_item',
      entityId: r.id,
      title: `GSTR-2B ${r.period}: ${r.invoiceNo} of ${r.partyName ?? r.ctin ?? 'unknown supplier'} (${r.status.replace(/_/g, ' ')})`,
      link: `/gst?period=${r.period}`,
      projectId: null,
      since: r.createdAt,
    }));
  },
});
