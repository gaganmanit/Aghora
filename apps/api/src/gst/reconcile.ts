import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  GST_RECON_TOLERANCE_PAISE,
  Gstr2bFormatError,
  normalizeBillNo,
  parseGstr2b,
  type GstReconResolution,
  type GstReconStatus,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { gstr2bImports, gstr2bRecords, gstReconItems } from '../db/schema/gst.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { monthRange } from '../reports/gst-summary.js';
import { getSetting } from '../masters/settings.js';
import { registerEscalationSource } from '../alerts/escalations.js';
import { rupeesText } from '../alerts/text.js';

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

  await tx.update(gstr2bImports).set({ replacedAt: new Date() }).where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const [imp] = await tx
    .insert(gstr2bImports)
    .values({
      period,
      fileName: input.fileName ?? null,
      gstin: parsed.gstin,
      generatedOn: parsed.generatedOn,
      invoiceCount: parsed.invoices.length,
      skipped: parsed.skipped,
      importedBy: actor.id,
    })
    .returning();

  const gstins = [...new Set(parsed.invoices.map((i) => i.ctin))];
  const partyByGstin = new Map(
    gstins.length === 0
      ? []
      : (await tx.select({ id: parties.id, gstin: parties.gstin }).from(parties).where(inArray(parties.gstin, gstins))).map((p) => [p.gstin!, p.id]),
  );
  if (parsed.invoices.length > 0) {
    // Inserted in chunks to stay well under the bind-parameter limit on large files.
    for (let i = 0; i < parsed.invoices.length; i += 500) {
      await tx.insert(gstr2bRecords).values(
        parsed.invoices.slice(i, i + 500).map((inv) => ({
          importId: imp!.id,
          period,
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
    after: { period, fileName: input.fileName ?? null, invoices: parsed.invoices.length, skipped: parsed.skipped, gstin: parsed.gstin },
  });
  const recon = await reconcilePeriod(tx, period, actor, audit);
  return { import: imp!, warnings: gstinWarning(parsed.gstin, await companyGstin(tx)), recon };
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
 * RA bills of GST-registered contractors (keyed by the contractor's own bill number), optionally
 * only those dated in a month.
 */
async function bookBills(db: DbOrTx, where?: { from: string; to: string }): Promise<BookBill[]> {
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
        where ? sql`${purchaseBills.billDate} between ${where.from} and ${where.to}` : undefined,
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
        where ? sql`${raBills.billDate} between ${where.from} and ${where.to}` : undefined,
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

/** The books-side reference of a reconciliation row. */
const bookRef = (b: BookBill) => (b.kind === 'ra' ? { raBillId: b.id } : { billId: b.id });

const near = (a: number, b: number) => Math.abs(a - b) <= GST_RECON_TOLERANCE_PAISE;

type NewItem = typeof gstReconItems.$inferInsert;

/**
 * Rebuilds the reconciliation of a period: each GSTR-2B invoice of the current import is
 * matched to a posted purchase bill or contractor RA bill by supplier GSTIN + bill number (any date: suppliers
 * often report late); then by bill number and amounts under another GSTIN; else it is
 * missing in the books. Bills dated in the period that no current 2B record (of any period)
 * matches are missing in 2B. Values within ₹1 count as equal. The accountant's resolution
 * on a row survives a re-run.
 */
export async function reconcilePeriod(tx: Tx, period: string, actor: Actor, audit: AuditInfo = {}) {
  const [imp] = await tx
    .select()
    .from(gstr2bImports)
    .where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const records = imp ? await tx.select().from(gstr2bRecords).where(eq(gstr2bRecords.importId, imp.id)) : [];
  const all = await bookBills(tx);
  const byKey = new Map<string, BookBill[]>();
  const byNo = new Map<string, BookBill[]>();
  for (const b of all) {
    const k = `${b.gstin}|${b.billNoNorm}`;
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
    byNo.set(b.billNoNorm, [...(byNo.get(b.billNoNorm) ?? []), b]);
  }
  const used = new Set<string>();
  const items: NewItem[] = [];

  for (const r of records) {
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
    const exact = (byKey.get(`${r.ctin}|${r.invoiceNoNorm}`) ?? []).find((b) => !used.has(b.id));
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
      if (!near(exact.taxablePaise, r.taxablePaise) || !near(exact.taxPaise, portalTax)) {
        const diff: string[] = [];
        if (!near(exact.taxablePaise, r.taxablePaise)) diff.push(`taxable ${formatRupees(exact.taxablePaise)} in books, ${formatRupees(r.taxablePaise)} in 2B`);
        if (!near(exact.taxPaise, portalTax)) diff.push(`tax ${formatRupees(exact.taxPaise)} in books, ${formatRupees(portalTax)} in 2B`);
        items.push({ ...withBill, status: 'amount_mismatch', itcAtRiskPaise: Math.max(0, exact.itcPaise - portalTax), detail: `Values differ: ${diff.join('; ')}` });
      } else if (exact.billDate !== r.invoiceDate) {
        items.push({ ...withBill, status: 'date_mismatch', itcAtRiskPaise: 0, detail: `Bill date ${exact.billDate} in books, ${r.invoiceDate} in 2B` });
      } else if (!r.itcAvailable) {
        items.push({ ...withBill, status: 'matched', itcAtRiskPaise: exact.itcPaise, detail: 'Matched, but GSTR-2B marks ITC as not available on this invoice' });
      } else {
        items.push({ ...withBill, status: 'matched', itcAtRiskPaise: 0, detail: r.reverseCharge ? 'Reverse charge invoice' : null });
      }
      continue;
    }
    const other = (byNo.get(r.invoiceNoNorm) ?? []).find((b) => !used.has(b.id) && near(b.taxablePaise, r.taxablePaise) && near(b.taxPaise, portalTax));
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
  const periodBills = (await bookBills(tx, { from, to })).filter((b) => !used.has(b.id) && b.taxPaise > 0);
  if (periodBills.length > 0) {
    const keys = periodBills.map((b) => b.billNoNorm);
    const elsewhere = await tx
      .select({ ctin: gstr2bRecords.ctin, no: gstr2bRecords.invoiceNoNorm })
      .from(gstr2bRecords)
      .innerJoin(gstr2bImports, eq(gstr2bImports.id, gstr2bRecords.importId))
      .where(and(isNull(gstr2bImports.replacedAt), inArray(gstr2bRecords.invoiceNoNorm, keys), sql`${gstr2bRecords.period} <> ${period}`));
    const seen = new Set(elsewhere.map((e) => `${e.ctin}|${e.no}`));
    for (const b of periodBills) {
      if (seen.has(`${b.gstin}|${b.billNoNorm}`)) continue;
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
        detail: imp ? 'The supplier has not reported this bill (not in GSTR-2B)' : 'No GSTR-2B imported for this month yet',
      });
    }
  }

  // Keep the accountant's decisions (and when the row first appeared) across re-runs.
  const previous = await tx.select().from(gstReconItems).where(eq(gstReconItems.period, period));
  const key = (p: { recordKey?: string | null; billId?: string | null; raBillId?: string | null; status: string }) => `${p.recordKey ?? ''}|${p.billId ?? p.raBillId ?? ''}|${p.status}`;
  const prevByKey = new Map(previous.map((p) => [key(p), p]));
  await tx.delete(gstReconItems).where(eq(gstReconItems.period, period));
  if (items.length > 0) {
    await tx.insert(gstReconItems).values(
      items.map((i) => {
        const p = prevByKey.get(key(i));
        return p
          ? { ...i, id: p.id, resolution: p.resolution, note: p.note, resolvedBy: p.resolvedBy, resolvedAt: p.resolvedAt, createdAt: p.createdAt }
          : i;
      }),
    );
  }
  await writeAudit(tx, { actor, ...audit, action: 'reconcile', entity: 'gst_recon_items', entityId: period, after: countByStatus(items) });
  return reconSummary(tx, period);
}

function countByStatus(items: Array<{ status: string }>) {
  const c: Record<GstReconStatus, number> = { matched: 0, amount_mismatch: 0, date_mismatch: 0, gstin_mismatch: 0, missing_in_books: 0, missing_in_2b: 0 };
  for (const i of items) c[i.status as GstReconStatus] += 1;
  return c;
}

/** Counts, match rate and ITC at risk of a period's reconciliation, with its import. */
export async function reconSummary(db: DbOrTx, period: string) {
  const items = await db
    .select({
      status: gstReconItems.status,
      resolution: gstReconItems.resolution,
      itcAtRisk: gstReconItems.itcAtRiskPaise,
      portalTax: gstReconItems.portalTaxPaise,
      partyId: gstReconItems.partyId,
    })
    .from(gstReconItems)
    .where(eq(gstReconItems.period, period));
  const [imp] = await db
    .select({ id: gstr2bImports.id, fileName: gstr2bImports.fileName, importedAt: gstr2bImports.importedAt, invoiceCount: gstr2bImports.invoiceCount, skipped: gstr2bImports.skipped, gstin: gstr2bImports.gstin })
    .from(gstr2bImports)
    .where(and(eq(gstr2bImports.period, period), isNull(gstr2bImports.replacedAt)));
  const counts = countByStatus(items);
  const considered = items.length - counts.missing_in_books;
  const unresolved = items.filter((i) => i.status !== 'matched' && i.resolution !== 'accepted');
  return {
    period,
    import: imp ?? null,
    counts,
    total: items.length,
    /** Matched bills over bills considered (all except 2B-only rows), in basis points. */
    matchRateBps: considered > 0 ? Math.round((counts.matched * 10000) / considered) : null,
    itcAtRiskPaise: items.filter((i) => i.resolution !== 'accepted').reduce((s, i) => s + i.itcAtRisk, 0),
    /** ITC in 2B that is not booked yet (missing in books). */
    unclaimedItcPaise: items.filter((i) => i.status === 'missing_in_books').reduce((s, i) => s + (i.portalTax ?? 0), 0),
    openIssues: unresolved.filter((i) => i.resolution === 'open').length,
    flagged: unresolved.filter((i) => i.resolution === 'flagged').length,
  };
}

/** Rows of a period's reconciliation with party names. */
export async function reconItems(db: DbOrTx, period: string, status?: GstReconStatus) {
  return db
    .select({
      id: gstReconItems.id,
      status: gstReconItems.status,
      recordId: gstReconItems.recordId,
      billId: gstReconItems.billId,
      raBillId: gstReconItems.raBillId,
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
}

/** Records the accountant's decision on a row (accept the difference, flag it to hold the GST, or reopen). */
export async function resolveReconItem(tx: Tx, id: string, resolution: GstReconResolution, note: string | undefined, actor: Actor, audit: AuditInfo = {}) {
  const [before] = await tx.select().from(gstReconItems).where(eq(gstReconItems.id, id)).for('update');
  if (!before) throw new DomainError('RECON_ITEM_NOT_FOUND', 404, 'Reconciliation row not found');
  if (before.status === 'matched' && before.itcAtRiskPaise === 0 && resolution !== 'open') {
    throw new DomainError('NOTHING_TO_RESOLVE', 409, 'This invoice is matched; there is nothing to resolve');
  }
  const [after] = await tx
    .update(gstReconItems)
    .set(
      resolution === 'open'
        ? { resolution, note: null, resolvedBy: null, resolvedAt: null }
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
    .where(and(sql`${gstReconItems.itcAtRiskPaise} > 0`, sql`${gstReconItems.resolution} <> 'accepted'`))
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
      .where(and(sql`${gstReconItems.status} <> 'matched'`, eq(gstReconItems.resolution, 'open')));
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
