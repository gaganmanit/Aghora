import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { debitNotes, purchaseBills, salesInvoices } from './bills.js';
import { raBills } from './contracts.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { vouchers } from './vouchers.js';

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();

/** One GSTR-2B JSON file imported for a return period (YYYY-MM). A re-import replaces the period's records. */
export const gstr2bImports = pgTable(
  'gstr2b_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    period: text('period').notNull(),
    fileName: text('file_name'),
    /** Recipient GSTIN in the file (ours). */
    gstin: text('gstin'),
    generatedOn: date('generated_on'),
    invoiceCount: integer('invoice_count').notNull(),
    /** Pass 8, 1.3: credit notes (cdnr, type C) in the file. */
    creditNoteCount: integer('credit_note_count').notNull().default(0),
    /** Sections in the file that are not reconciled (credit notes, amendments, imports) with counts. */
    skipped: jsonb('skipped').notNull().default([]),
    /** Superseded by a later import of the same period. */
    replacedAt: timestamp('replaced_at', { withTimezone: true }),
    importedBy: uuid('imported_by')
      .notNull()
      .references(() => users.id),
    importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('gstr2b_imports_period_check', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    index('gstr2b_imports_period_idx').on(t.period),
  ],
);

/** A B2B invoice, or (Pass 8, 1.3) a B2B credit note, as GSTR-2B shows it. For a note, `invoice_no` is its number. */
export const gstr2bRecords = pgTable(
  'gstr2b_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    importId: uuid('import_id')
      .notNull()
      .references(() => gstr2bImports.id),
    period: text('period').notNull(),
    docType: text('doc_type', { enum: ['invoice', 'credit_note'] }).notNull().default('invoice'),
    ctin: text('ctin').notNull(),
    supplierName: text('supplier_name'),
    invoiceNo: text('invoice_no').notNull(),
    invoiceNoNorm: text('invoice_no_norm').notNull(),
    invoiceDate: date('invoice_date').notNull(),
    invoiceValuePaise: money('invoice_value_paise'),
    taxablePaise: money('taxable_paise'),
    igstPaise: money('igst_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    cessPaise: money('cess_paise'),
    placeOfSupply: text('place_of_supply'),
    reverseCharge: boolean('reverse_charge').notNull(),
    itcAvailable: boolean('itc_available').notNull(),
    /** The party with this GSTIN, when one exists. */
    partyId: uuid('party_id').references(() => parties.id),
  },
  (t) => [
    index('gstr2b_records_import_idx').on(t.importId),
    index('gstr2b_records_key_idx').on(t.ctin, t.invoiceNoNorm),
    check('gstr2b_records_doc_type_check', sql`${t.docType} in ('invoice', 'credit_note')`),
  ],
);

/**
 * The reconciliation of one period: one row per 2B record and per purchase bill of the
 * period that no 2B record matched. Rebuilt on every run; the accountant's resolution is
 * kept for the same (record key, bill) pair.
 */
export const gstReconItems = pgTable(
  'gst_recon_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    period: text('period').notNull(),
    status: text('status').notNull(),
    recordId: uuid('record_id').references(() => gstr2bRecords.id),
    /** ctin|invoiceNoNorm of the 2B record: survives a re-import (record ids do not). */
    recordKey: text('record_key'),
    billId: uuid('bill_id').references(() => purchaseBills.id),
    /** The contractor's RA bill on the books side (its contractor bill number is the invoice). */
    raBillId: uuid('ra_bill_id').references(() => raBills.id),
    /** Pass 8, 1.3: our debit note on the books side of a credit-note row. */
    debitNoteId: uuid('debit_note_id').references(() => debitNotes.id),
    partyId: uuid('party_id').references(() => parties.id),
    ctin: text('ctin'),
    invoiceNo: text('invoice_no').notNull(),
    /** Values in the 2B and in the books (null where that side is missing). */
    portalDate: date('portal_date'),
    booksDate: date('books_date'),
    portalTaxablePaise: bigint('portal_taxable_paise', { mode: 'number' }),
    booksTaxablePaise: bigint('books_taxable_paise', { mode: 'number' }),
    portalTaxPaise: bigint('portal_tax_paise', { mode: 'number' }),
    booksTaxPaise: bigint('books_tax_paise', { mode: 'number' }),
    /** ITC claimed in the books that the 2B does not support (0 when matched). */
    itcAtRiskPaise: money('itc_at_risk_paise').default(0),
    detail: text('detail'),
    resolution: text('resolution').notNull().default('open'),
    note: text('note'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'gst_recon_items_status_check',
      sql`${t.status} in ('matched', 'amount_mismatch', 'date_mismatch', 'gstin_mismatch', 'missing_in_books', 'missing_in_2b')`,
    ),
    check('gst_recon_items_resolution_check', sql`${t.resolution} in ('open', 'accepted', 'flagged')`),
    check('gst_recon_items_side_check', sql`${t.recordId} is not null or ${t.billId} is not null or ${t.raBillId} is not null or ${t.debitNoteId} is not null`),
    index('gst_recon_items_period_idx').on(t.period, t.status),
    index('gst_recon_items_bill_idx').on(t.billId),
    index('gst_recon_items_ra_bill_idx').on(t.raBillId),
    index('gst_recon_items_debit_note_idx').on(t.debitNoteId),
  ],
);

/**
 * GST on an advance received from a client for a future supply (CGST Act s.13: tax is due on
 * receipt). The tax is posted through a journal voucher (maker-checker): Dr 1450 GST on
 * Advances, Cr GST output. Adjustments against the later tax invoice reverse it.
 */
export const gstAdvances = pgTable(
  'gst_advances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receiptVoucherId: uuid('receipt_voucher_id')
      .notNull()
      .references(() => vouchers.id),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id').references(() => projects.id),
    receivedOn: date('received_on').notNull(),
    amountPaise: money('amount_paise'),
    gstBps: integer('gst_bps').notNull(),
    placeOfSupply: text('place_of_supply').notNull(),
    interState: boolean('inter_state').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    /** The journal voucher that books the tax (draft until approved). */
    taxVoucherId: uuid('tax_voucher_id').references(() => vouchers.id),
    note: text('note'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gst_advances_voucher_party_unique').on(t.receiptVoucherId, t.partyId),
    check('gst_advances_amounts_check', sql`${t.amountPaise} > 0 and ${t.taxablePaise} >= 0 and ${t.gstBps} >= 0`),
  ],
);

/** Part of an advance set off against a tax invoice; its journal voucher reverses the advance tax. */
export const gstAdvanceAdjustments = pgTable(
  'gst_advance_adjustments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    advanceId: uuid('advance_id')
      .notNull()
      .references(() => gstAdvances.id),
    salesInvoiceId: uuid('sales_invoice_id')
      .notNull()
      .references(() => salesInvoices.id),
    date: date('date').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    voucherId: uuid('voucher_id').references(() => vouchers.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('gst_advance_adjustments_advance_idx').on(t.advanceId), check('gst_advance_adjustments_check', sql`${t.taxablePaise} > 0`)],
);

/** Pass 10, 1.3: the portal's electronic credit ledger closing balance for a month, as typed (audited). */
export const gstPortalCredit = pgTable(
  'gst_portal_credit',
  {
    period: text('period').primaryKey(),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    enteredBy: uuid('entered_by')
      .notNull()
      .references(() => users.id),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('gst_portal_credit_period_check', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`)],
);

/** Pass 10, 1.5: the set-off journal and GST payment of a month whose GSTR-3B is filed (draft vouchers). */
export const gstSetOffs = pgTable(
  'gst_set_offs',
  {
    period: text('period').primaryKey(),
    journalVoucherId: uuid('journal_voucher_id')
      .notNull()
      .unique()
      .references(() => vouchers.id),
    paymentVoucherId: uuid('payment_voucher_id')
      .unique()
      .references(() => vouchers.id),
    /** Utilisation steps and the cash by head, as worked out when the journal was made. */
    computed: jsonb('computed').notNull(),
    cpin: text('cpin'),
    cin: text('cin'),
    challanDate: date('challan_date'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('gst_set_offs_period_check', sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('gst_set_offs_payment_check', sql`${t.paymentVoucherId} is null or (${t.cpin} ~ '^[0-9]{14}$' and length(${t.cin}) between 3 and 40 and ${t.challanDate} is not null)`),
  ],
);
