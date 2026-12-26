import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { accounts, journalEntries } from './accounting.js';
import { users } from './identity.js';
import { parties, projects } from './masters.js';
import { purchaseOrderLines, purchaseOrders } from './procurement.js';
import { DOC_STATUSES, postedCheckSql } from './vouchers.js';

export const SALES_DOCUMENT_KINDS = ['tax_invoice', 'bill_of_supply'] as const;

const money = (name: string) => bigint(name, { mode: 'number' }).notNull();

/** Columns shared by both documents: workflow state and the computed totals. */
const workflowColumns = () => ({
  status: text('status', { enum: DOC_STATUSES })
    .notNull()
    .default('draft'),
  docNo: text('doc_no').unique(),
  journalEntryId: uuid('journal_entry_id')
    .unique()
    .references(() => journalEntries.id),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

const totalColumns = () => ({
  interState: boolean('inter_state').notNull(),
  taxablePaise: money('taxable_paise'),
  cgstPaise: money('cgst_paise'),
  sgstPaise: money('sgst_paise'),
  igstPaise: money('igst_paise'),
  roundOffPaise: money('round_off_paise'),
  totalPaise: money('total_paise'),
});

/**
 * Supplier (vendor / contractor) bills. Editable only in draft; on approval the bill is
 * posted (PB series) and `doc_no` is the journal entry's number. Totals are computed by
 * the API (shared GST maths) whenever the bill is saved or submitted.
 */
export const purchaseBills = pgTable(
  'purchase_bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    billNo: text('bill_no').notNull(),
    /** Bill number uppercased with only letters and digits, for the duplicate rule. */
    billNoNorm: text('bill_no_norm').notNull(),
    billDate: date('bill_date').notNull(),
    /** Pass 10, 1.1: the date the books take the bill (the bill date, or the first open day after a locked month). */
    postingDate: date('posting_date').notNull(),
    fy: text('fy').notNull(),
    projectId: uuid('project_id').references(() => projects.id),
    placeOfSupply: text('place_of_supply').notNull(),
    tdsSection: text('tds_section'),
    tdsBps: integer('tds_bps').notNull().default(0),
    notes: text('notes'),
    /** The purchase order this bill is for (3-way match), if any. */
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id),
    /** Why cost lines are billed without the PO while the vendor has unbilled GRNs on the project. */
    openGrnNote: text('open_grn_note'),
    ...totalColumns(),
    tdsPaise: money('tds_paise'),
    payablePaise: money('payable_paise'),
    ...workflowColumns(),
  },
  (t) => [
    check('purchase_bills_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('purchase_bills_posted_check', postedCheckSql(t)),
    check('purchase_bills_tds_section_check', sql`${t.tdsSection} is null or ${t.tdsSection} in ('194C-IND', '194C-OTH', '194J-PROF', '194J-TECH', '194I-PM', '194I-LB')`),
    // One live bill per supplier, financial year and bill number (case/punctuation-insensitive).
    uniqueIndex('purchase_bills_party_fy_bill_no_unique')
      .on(t.partyId, t.fy, t.billNoNorm)
      .where(sql`${t.status} <> 'cancelled'`),
    index('purchase_bills_status_idx').on(t.status),
    index('purchase_bills_date_idx').on(t.billDate),
    index('purchase_bills_po_idx').on(t.purchaseOrderId),
    check('purchase_bills_posting_date_check', sql`${t.postingDate} >= ${t.billDate}`),
    index('purchase_bills_posting_date_idx').on(t.postingDate),
  ],
);

export type PurchaseBill = typeof purchaseBills.$inferSelect;

export const purchaseBillLines = pgTable(
  'purchase_bill_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => purchaseBills.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    hsnSac: text('hsn_sac'),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    /** Null means the bill's project. */
    projectId: uuid('project_id').references(() => projects.id),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
    unit: text('unit').notNull(),
    ratePaise: money('rate_paise'),
    gstBps: integer('gst_bps').notNull(),
    itcEligible: boolean('itc_eligible').notNull().default(true),
    /** The PO line this bill line bills (the bill's PO). */
    poLineId: uuid('po_line_id').references(() => purchaseOrderLines.id),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
  },
  (t) => [
    index('purchase_bill_lines_po_line_idx').on(t.poLineId),
    unique('purchase_bill_lines_bill_line_unique').on(t.billId, t.lineNo),
    check('purchase_bill_lines_amounts_check', sql`${t.ratePaise} >= 0 and ${t.taxablePaise} >= 0 and ${t.gstBps} >= 0`),
  ],
);

export type PurchaseBillLineRow = typeof purchaseBillLines.$inferSelect;

/**
 * GST tax invoices to clients. On approval the invoice is posted (SI series) and its
 * `doc_no` is the GST invoice number.
 */
export const salesInvoices = pgTable(
  'sales_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    invoiceDate: date('invoice_date').notNull(),
    placeOfSupply: text('place_of_supply').notNull(),
    notes: text('notes'),
    /** The client as billed, copied from the party master when the invoice is posted. */
    recipientName: text('recipient_name'),
    recipientGstin: text('recipient_gstin'),
    recipientStateCode: text('recipient_state_code'),
    recipientAddress: text('recipient_address'),
    /** The billing milestone this invoice raises (e.g. "Plinth"); a failed QA inspection of it holds approval. */
    milestone: text('milestone'),
    /** Pass 13, 2.7: a bill of supply (land, no GST) is numbered BOS/{fy}/{seq}; else a tax invoice. */
    documentKind: text('document_kind', { enum: SALES_DOCUMENT_KINDS }).notNull().default('tax_invoice'),
    ...totalColumns(),
    ...workflowColumns(),
  },
  (t) => [
    check(
      'sales_invoices_document_kind_check',
      sql`${t.documentKind} in ('tax_invoice', 'bill_of_supply') and (${t.documentKind} = 'tax_invoice' or (${t.cgstPaise} = 0 and ${t.sgstPaise} = 0 and ${t.igstPaise} = 0))`,
    ),
    check('sales_invoices_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('sales_invoices_posted_check', postedCheckSql(t)),
    index('sales_invoices_status_idx').on(t.status),
    index('sales_invoices_date_idx').on(t.invoiceDate),
  ],
);

export type SalesInvoice = typeof salesInvoices.$inferSelect;

export const salesInvoiceLines = pgTable(
  'sales_invoice_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => salesInvoices.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    sac: text('sac').notNull(),
    taxablePaise: money('taxable_paise'),
    gstBps: integer('gst_bps').notNull(),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
  },
  (t) => [
    unique('sales_invoice_lines_invoice_line_unique').on(t.invoiceId, t.lineNo),
    check('sales_invoice_lines_amounts_check', sql`${t.taxablePaise} > 0 and ${t.gstBps} >= 0`),
  ],
);

export type SalesInvoiceLineRow = typeof salesInvoiceLines.$inferSelect;

/**
 * Pass 7, 3.5: a supplier debit note against a posted bill (goods returned or a price agreed
 * down). Approved like a bill; posting numbers it in the DN series.
 */
export const debitNotes = pgTable(
  'debit_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    billId: uuid('bill_id')
      .notNull()
      .references(() => purchaseBills.id),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id').references(() => projects.id),
    date: date('date').notNull(),
    reason: text('reason').notNull(),
    /** Pass 8, 1.3: the supplier's credit note for this debit note (required before approval). */
    supplierNoteNo: text('supplier_note_no'),
    /** The number upper-cased with only letters and digits (matching GSTR-2B). */
    supplierNoteNoNorm: text('supplier_note_no_norm'),
    supplierNoteDate: date('supplier_note_date'),
    interState: boolean('inter_state').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    totalPaise: money('total_paise'),
    ...workflowColumns(),
  },
  (t) => [
    check('debit_notes_supplier_note_check', sql`${t.supplierNoteNo} is null or length(${t.supplierNoteNo}) between 1 and 40`),
    check('debit_notes_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('debit_notes_posted_check', postedCheckSql(t)),
    check('debit_notes_reason_check', sql`length(trim(${t.reason})) >= 3`),
    index('debit_notes_bill_idx').on(t.billId),
    index('debit_notes_status_idx').on(t.status),
  ],
);

/** A line of a debit note: the bill line, and the quantity returned (null for a price claim). */
export const debitNoteLines = pgTable(
  'debit_note_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    debitNoteId: uuid('debit_note_id')
      .notNull()
      .references(() => debitNotes.id),
    billLineId: uuid('bill_line_id')
      .notNull()
      .references(() => purchaseBillLines.id),
    qty: numeric('qty', { precision: 14, scale: 3 }),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
  },
  (t) => [
    unique('debit_note_lines_note_line_unique').on(t.debitNoteId, t.billLineId),
    check('debit_note_lines_qty_check', sql`${t.qty} is null or ${t.qty} > 0`),
    index('debit_note_lines_bill_line_idx').on(t.billLineId),
  ],
);

/**
 * Pass 10, 2.2 (0101): a sales credit note against a posted invoice, raised by an agreed credit on a
 * booking once the last stage is demanded. Approved like an invoice; posting numbers it in the CN
 * series. No round-off: the total is the taxable value plus the tax.
 */
export const salesCreditNotes = pgTable(
  'sales_credit_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => salesInvoices.id),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    noteDate: date('note_date').notNull(),
    reason: text('reason').notNull(),
    placeOfSupply: text('place_of_supply').notNull(),
    interState: boolean('inter_state').notNull(),
    taxablePaise: money('taxable_paise'),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
    totalPaise: money('total_paise'),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    ...workflowColumns(),
  },
  (t) => [
    check('sales_credit_notes_status_check', sql`${t.status} in ('draft', 'submitted', 'verified', 'posted', 'cancelled')`),
    check('sales_credit_notes_posted_check', postedCheckSql(t)),
    check('sales_credit_notes_reason_check', sql`length(trim(${t.reason})) >= 3`),
    index('sales_credit_notes_invoice_idx').on(t.invoiceId),
    index('sales_credit_notes_status_idx').on(t.status),
    index('sales_credit_notes_date_idx').on(t.noteDate),
  ],
);

export const salesCreditNoteLines = pgTable(
  'sales_credit_note_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    creditNoteId: uuid('credit_note_id')
      .notNull()
      .references(() => salesCreditNotes.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    sac: text('sac').notNull(),
    taxablePaise: money('taxable_paise'),
    gstBps: integer('gst_bps').notNull(),
    cgstPaise: money('cgst_paise'),
    sgstPaise: money('sgst_paise'),
    igstPaise: money('igst_paise'),
  },
  (t) => [
    unique('sales_credit_note_lines_note_line_unique').on(t.creditNoteId, t.lineNo),
    check('sales_credit_note_lines_amounts_check', sql`${t.taxablePaise} > 0 and ${t.gstBps} >= 0`),
  ],
);
