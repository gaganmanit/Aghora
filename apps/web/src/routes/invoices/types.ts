import type { DocStatus } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

/** A sales invoice as the API shows it; money fields are absent in the supervisor's view. */
export interface InvoiceLineRow {
  lineNo: number;
  description: string;
  sac: string;
  gstBps: number;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
}

export interface InvoiceSummary {
  id: string;
  partyId: string;
  partyName: string;
  projectId: string;
  invoiceDate: string;
  placeOfSupply: string;
  interState: boolean;
  notes: string | null;
  /** The client as billed, frozen when the invoice is posted (null on other invoices; absent for supervisors). */
  recipientName?: string | null;
  recipientGstin?: string | null;
  recipientStateCode?: string | null;
  recipientAddress?: string | null;
  /** Billing milestone this invoice is for; approval waits while quality holds it. */
  milestone?: string | null;
  /** Pass 13, 2.7: a bill of supply (land, no GST, BOS series) or a tax invoice. */
  documentKind?: 'tax_invoice' | 'bill_of_supply';
  status: DocStatus;
  /** The GST invoice number once posted (SI/26-27/00001). */
  docNo: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  taxablePaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  roundOffPaise?: number;
  totalPaise?: number;
  journalEntryId?: string | null;
}

/** GET /api/sales-invoices/:id */
export interface InvoiceDetail extends InvoiceSummary, DocCreator {
  lines: InvoiceLineRow[];
  attachments?: Attachment[];
  history: HistoryStep[];
}

export const invoiceKey = (id: string) => ['doc', 'sales_invoice', id] as const;
export const INVOICE_LISTS_KEY = ['docs', 'sales_invoice'] as const;
