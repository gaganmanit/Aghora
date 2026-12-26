import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { debitNotes, purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { gstr2bImports, gstr2bRecords, gstReconItems } from '../db/schema/gst.js';
import { conflict } from '../errors.js';

type Item = typeof gstReconItems.$inferInsert;
type Record2b = typeof gstr2bRecords.$inferSelect;

/** The single company can receive a late invoice in a different period. Serialize
 * imports, rebuilds and decisions across those periods, including the first import. */
export async function lockReconciliation(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gst_reconciliation'))`);
}

// A replaced bill can reuse its predecessor's invoice number. Follow the saved ID only.
const inactiveBill = sql<boolean>`(
  (${gstReconItems.billId} is not null and not exists (
    select 1 from ${purchaseBills} where ${purchaseBills.id} = ${gstReconItems.billId} and ${purchaseBills.status} = 'posted'
  )) or
  (${gstReconItems.raBillId} is not null and not exists (
    select 1 from ${raBills} where ${raBills.id} = ${gstReconItems.raBillId} and ${raBills.status} = 'posted'
  )) or
  (${gstReconItems.debitNoteId} is not null and not exists (
    select 1 from ${debitNotes} where ${debitNotes.id} = ${gstReconItems.debitNoteId} and ${debitNotes.status} = 'posted'
  ))
)`;

// The exact same bill can be filed in another period while the earlier review is
// still open (and a debit note's credit note, review M-11). Never match this subquery by a
// reusable supplier invoice number.
const reportedElsewhere = sql<boolean>`(
  ${gstReconItems.status} = 'missing_in_2b' and exists (
    select 1 from ${gstReconItems} as linked
    where linked.record_id is not null and linked.period <> ${gstReconItems}.period
      and (linked.bill_id = ${gstReconItems}.bill_id or linked.ra_bill_id = ${gstReconItems}.ra_bill_id
        or linked.debit_note_id = ${gstReconItems}.debit_note_id)
      and linked.ctin = ${gstReconItems}.ctin
  )
)`;
export const staleSource = sql<boolean>`(${inactiveBill} or ${reportedElsewhere})`;
export const staleReason = sql<'source_changed' | 'reported_later' | null>`case
  when ${inactiveBill} then 'source_changed' when ${reportedElsewhere} then 'reported_later' end`;

export const staleReview = () => conflict('RECON_STALE');

export function decisionRevision(item: { id: string; resolution: string; resolvedAt: Date | null; note: string | null }) {
  return createHash('sha256').update(JSON.stringify([item.id, item.resolution, item.resolvedAt, item.note])).digest('hex');
}

/** Lock the original during a decision so cancellation and review have a definite order. */
export async function requirePostedSource(tx: Tx, row: Item) {
  const id = row.billId ?? row.raBillId ?? row.debitNoteId;
  if (!id) return;
  const source = row.billId ? purchaseBills : row.raBillId ? raBills : debitNotes;
  const [bill] = await tx.select({ status: source.status }).from(source).where(eq(source.id, id)).for('share');
  if (bill?.status !== 'posted') throw staleReview();
  if (row.status === 'missing_in_2b') {
    const [current] = await tx.select({ superseded: reportedElsewhere }).from(gstReconItems).where(eq(gstReconItems.id, row.id!));
    if (current?.superseded) throw staleReview();
  }
}

// Compare both sides on their business values. A regenerated file, import ID or filename
// alone doesn't change the evidence. A change to an individual tax head does.
function evidence(item: Item, portal: Record2b | null, recipient: string | null) {
  return JSON.stringify([
    item.period, item.billId, item.raBillId, item.debitNoteId ?? null, item.status, item.partyId, item.ctin,
    item.invoiceNo, item.booksDate, item.booksTaxablePaise, item.booksTaxPaise, item.itcAtRiskPaise,
    portal && [recipient, portal.invoiceDate, portal.invoiceValuePaise, portal.taxablePaise,
      portal.cgstPaise, portal.sgstPaise, portal.igstPaise, portal.cessPaise, portal.placeOfSupply,
      portal.reverseCharge, portal.itcAvailable],
  ]);
}

export async function replaceReconciliation(tx: Tx, period: string, items: Item[], records: Record2b[], recipient: string | null) {
  const old = await tx.select({ row: gstReconItems, portal: gstr2bRecords, recipient: gstr2bImports.gstin })
    .from(gstReconItems)
    .leftJoin(gstr2bRecords, eq(gstr2bRecords.id, gstReconItems.recordId))
    .leftJoin(gstr2bImports, eq(gstr2bImports.id, gstr2bRecords.importId))
    .where(eq(gstReconItems.period, period));
  const previous = new Map<string, typeof gstReconItems.$inferSelect | null>();
  for (const { row, portal, recipient: priorRecipient } of old) {
    const key = evidence(row, portal, priorRecipient);
    previous.set(key, previous.has(key) ? null : row);
  }
  const byId = new Map(records.map(record => [record.id, record]));
  const keys = items.map(i => evidence(i, i.recordId ? byId.get(i.recordId)! : null, recipient));
  const unique = new Set<string>();
  for (const key of keys) {
    if (unique.has(key)) previous.delete(key);
    unique.add(key);
  }

  await tx.delete(gstReconItems).where(eq(gstReconItems.period, period));
  const rows = items.map((item, index) => {
    const prior = previous.get(keys[index]!);
    if (!prior) return item;
    const { id, resolution, note, resolvedBy, resolvedAt, createdAt } = prior;
    return { ...item, id, resolution, note, resolvedBy, resolvedAt, createdAt };
  });
  for (let offset = 0; offset < rows.length; offset += 500) {
    await tx.insert(gstReconItems).values(rows.slice(offset, offset + 500));
  }
}
