import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import {
  BILL_OF_SUPPLY_PREFIX,
  ERROR_MESSAGES,
  SALES_INVOICE_PREFIX,
  salesInvoiceAmounts,
  salesInvoiceCreateSchema,
  type DocStatus,
  type SalesInvoiceCreate,
  type SalesDocumentKind,
  type SalesInvoicePatch,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type Actor, type PostLine } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  historyOf,
  registerDocType,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoiceLines, salesInvoices, type SalesInvoiceLineRow } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { worksBills } from '../db/schema/sales.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { assertQualityGate } from '../quality/gate.js';
import { assertGstRates, assertProjectsExist, companyStateCode, loadParty, pick } from './common.js';

const DOC_TYPE = 'sales_invoice';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

interface PreparedInvoice {
  header: Omit<typeof salesInvoices.$inferInsert, 'id' | 'createdBy' | 'status'>;
  lines: Array<Omit<typeof salesInvoiceLines.$inferInsert, 'id' | 'invoiceId'>>;
}

/**
 * Pass 13, 2.7: on a land-sale project, an invoice with no GST on any line is a bill of supply
 * (series BOS); anything else, a development charge with GST included, is a tax invoice.
 */
async function documentKindOf(db: DbOrTx, projectId: string, gstRates: readonly number[]): Promise<SalesDocumentKind> {
  const [p] = await db.select({ gstScheme: projects.gstScheme }).from(projects).where(eq(projects.id, projectId));
  return p?.gstScheme === 'land_sale' && gstRates.every((r) => r === 0) ? 'bill_of_supply' : 'tax_invoice';
}

/**
 * Validates an invoice (party a client: BAD_PARTY; project exists; rates in `gst.rates`:
 * GST_RATE_NOT_ALLOWED) and computes its GST with the shared maths, rounded to the
 * rupee. Inter-state = place of supply ≠ company state.
 */
async function prepareInvoice(db: DbOrTx, input: SalesInvoiceCreate): Promise<PreparedInvoice> {
  await loadParty(db, input.partyId, ['client']);
  await assertProjectsExist(db, [input.projectId]);
  await assertGstRates(db, input.lines.map((l) => l.gstBps));
  const interState = input.placeOfSupply !== (await companyStateCode(db));
  const { lines: lineTax, totals } = salesInvoiceAmounts(input.lines, { interState });
  return {
    header: {
      partyId: input.partyId,
      projectId: input.projectId,
      invoiceDate: input.invoiceDate,
      placeOfSupply: input.placeOfSupply,
      milestone: input.milestone?.trim() || null,
      notes: input.notes ?? null,
      documentKind: await documentKindOf(db, input.projectId, input.lines.map((l) => l.gstBps)),
      interState,
      taxablePaise: totals.taxablePaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      roundOffPaise: totals.roundOffPaise,
      totalPaise: totals.totalPaise,
    },
    lines: input.lines.map((l, i) => ({
      lineNo: i + 1,
      description: l.description,
      sac: l.sac,
      gstBps: l.gstBps,
      ...lineTax[i]!,
    })),
  };
}

async function saveInvoice(tx: Tx, id: string, prepared: PreparedInvoice): Promise<void> {
  await tx
    .update(salesInvoices)
    .set({ ...prepared.header, updatedAt: new Date() })
    .where(eq(salesInvoices.id, id));
  await tx.delete(salesInvoiceLines).where(eq(salesInvoiceLines.invoiceId, id));
  await tx.insert(salesInvoiceLines).values(prepared.lines.map((l) => ({ ...l, invoiceId: id })));
}

function lineDto(l: SalesInvoiceLineRow) {
  return {
    lineNo: l.lineNo,
    description: l.description,
    sac: l.sac,
    taxablePaise: l.taxablePaise,
    gstBps: l.gstBps,
    cgstPaise: l.cgstPaise,
    sgstPaise: l.sgstPaise,
    igstPaise: l.igstPaise,
  };
}

const headerColumns = {
  id: salesInvoices.id,
  partyId: salesInvoices.partyId,
  partyName: parties.name,
  projectId: salesInvoices.projectId,
  invoiceDate: salesInvoices.invoiceDate,
  placeOfSupply: salesInvoices.placeOfSupply,
  milestone: salesInvoices.milestone,
  /** Pass 13, 2.7: 'bill_of_supply' (land, no GST, BOS series) or 'tax_invoice'. */
  documentKind: salesInvoices.documentKind,
  interState: salesInvoices.interState,
  notes: salesInvoices.notes,
  recipientName: salesInvoices.recipientName,
  recipientGstin: salesInvoices.recipientGstin,
  recipientStateCode: salesInvoices.recipientStateCode,
  recipientAddress: salesInvoices.recipientAddress,
  taxablePaise: salesInvoices.taxablePaise,
  cgstPaise: salesInvoices.cgstPaise,
  sgstPaise: salesInvoices.sgstPaise,
  igstPaise: salesInvoices.igstPaise,
  roundOffPaise: salesInvoices.roundOffPaise,
  totalPaise: salesInvoices.totalPaise,
  status: salesInvoices.status,
  /** The GST invoice number once posted (SI/26-27/00001). */
  docNo: salesInvoices.docNo,
  journalEntryId: salesInvoices.journalEntryId,
  createdBy: salesInvoices.createdBy,
  createdAt: salesInvoices.createdAt,
  updatedAt: salesInvoices.updatedAt,
};

/** An invoice with its lines, attachments and workflow history; 404 DOC_NOT_FOUND. */
export async function getSalesInvoice(db: DbOrTx, id: string) {
  const [invoice] = await db
    .select(headerColumns)
    .from(salesInvoices)
    .innerJoin(parties, eq(parties.id, salesInvoices.partyId))
    .where(eq(salesInvoices.id, id));
  if (!invoice) throw docNotFound();
  const lines = await db
    .select()
    .from(salesInvoiceLines)
    .where(eq(salesInvoiceLines.invoiceId, id))
    .orderBy(asc(salesInvoiceLines.lineNo));
  return {
    ...invoice,
    lines: lines.map(lineDto),
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}

export type SalesInvoiceDetail = Awaited<ReturnType<typeof getSalesInvoice>>;

/** Invoices (without lines), newest first; `projectIds` limits them to those projects. */
export async function listSalesInvoices(db: DbOrTx, filter: { status?: DocStatus; projectIds?: string[] }) {
  if (filter.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    filter.status ? eq(salesInvoices.status, filter.status) : undefined,
    filter.projectIds ? inArray(salesInvoices.projectId, filter.projectIds) : undefined,
  ];
  return db
    .select(headerColumns)
    .from(salesInvoices)
    .innerJoin(parties, eq(parties.id, salesInvoices.partyId))
    .where(and(...conds))
    .orderBy(desc(salesInvoices.invoiceDate), desc(salesInvoices.createdAt));
}

const VIEW_HEADER = [
  'id',
  'partyId',
  'partyName',
  'projectId',
  'invoiceDate',
  'placeOfSupply',
  'milestone',
  'documentKind',
  'interState',
  'notes',
  'status',
  'docNo',
  'createdBy',
  'createdAt',
  'updatedAt',
] as const;
const VIEW_LINE = ['lineNo', 'description', 'sac', 'gstBps'] as const;

/** An invoice as a supervisor sees it: no amounts, taxes, totals or attachments. */
export function invoiceWithoutMoney(invoice: SalesInvoiceDetail) {
  return {
    ...pick(invoice, VIEW_HEADER),
    lines: invoice.lines.map((l) => pick(l, VIEW_LINE)),
    history: invoice.history,
  };
}

/** A list row as a supervisor sees it. */
export function invoiceSummaryWithoutMoney(invoice: Awaited<ReturnType<typeof listSalesInvoices>>[number]) {
  return pick(invoice, VIEW_HEADER);
}

function snapshot(invoice: SalesInvoiceDetail) {
  const { attachments: _files, history: _history, ...rest } = invoice;
  return rest;
}

/** Creates a draft invoice (already parsed with salesInvoiceCreateSchema). */
export async function createSalesInvoice(
  tx: Tx,
  input: SalesInvoiceCreate,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<SalesInvoiceDetail> {
  const prepared = await prepareInvoice(tx, input);
  const [row] = await tx
    .insert(salesInvoices)
    .values({ ...prepared.header, createdBy: actor.id })
    .returning({ id: salesInvoices.id });
  const id = row!.id;
  await tx.insert(salesInvoiceLines).values(prepared.lines.map((l) => ({ ...l, invoiceId: id })));
  const after = await getSalesInvoice(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'sales_invoices', entityId: id, after: snapshot(after) });
  return after;
}

function asInput(invoice: SalesInvoiceDetail): SalesInvoiceCreate {
  return {
    partyId: invoice.partyId,
    projectId: invoice.projectId,
    invoiceDate: invoice.invoiceDate,
    placeOfSupply: invoice.placeOfSupply,
    milestone: invoice.milestone,
    notes: invoice.notes,
    lines: invoice.lines.map((l) => ({ description: l.description, sac: l.sac, taxablePaise: l.taxablePaise, gstBps: l.gstBps })),
  };
}

/** Edits a draft invoice (creator only; 409 NOT_EDITABLE once submitted). `lines` replaces all lines. */
export async function updateSalesInvoice(
  tx: Tx,
  id: string,
  patch: SalesInvoicePatch,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<SalesInvoiceDetail> {
  const [locked] = await tx.select().from(salesInvoices).where(eq(salesInvoices.id, id)).for('update');
  if (!locked) throw docNotFound();
  // Pass 12, 2.2: an invoice raised from a running bill is discarded and raised again, never edited.
  const [fromBill] = await tx.select({ id: worksBills.id }).from(worksBills).where(eq(worksBills.salesInvoiceId, id));
  if (fromBill) throw new DomainError('INVOICE_FROM_WORKS_BILL', 409, ERROR_MESSAGES.INVOICE_FROM_WORKS_BILL);
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} invoice cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft invoice');
  const before = await getSalesInvoice(tx, id);
  const merged = salesInvoiceCreateSchema.parse({ ...asInput(before), ...patch });
  await saveInvoice(tx, id, await prepareInvoice(tx, merged));
  const after = await getSalesInvoice(tx, id);
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'update',
    entity: 'sales_invoices',
    entityId: id,
    before: snapshot(before),
    after: snapshot(after),
  });
  return after;
}

/**
 * Journal lines of an invoice: Dr 1130 the client for the total; Cr 4100 revenue (the
 * project) for the taxable value; Cr 2130/2131 or 2132 output GST; 5900 round off on
 * whichever side balances the entry. Zero amounts are left out.
 */
export async function invoiceJournalLines(db: DbOrTx, invoice: SalesInvoiceDetail): Promise<PostLine[]> {
  const id = async (code: string) => (await systemAccount(db, code)).id;
  const out: PostLine[] = [
    { accountId: await id('1130'), partyId: invoice.partyId, debitPaise: invoice.totalPaise },
    { accountId: await id('4100'), projectId: invoice.projectId, creditPaise: invoice.taxablePaise },
  ];
  for (const [code, amount] of [['2130', invoice.cgstPaise], ['2131', invoice.sgstPaise], ['2132', invoice.igstPaise]] as const) {
    if (amount > 0) out.push({ accountId: await id(code), creditPaise: amount });
  }
  if (invoice.roundOffPaise > 0) out.push({ accountId: await id('5900'), creditPaise: invoice.roundOffPaise });
  if (invoice.roundOffPaise < 0) out.push({ accountId: await id('5900'), debitPaise: -invoice.roundOffPaise });
  return out;
}

const docColumns = {
  id: salesInvoices.id,
  status: salesInvoices.status,
  date: salesInvoices.invoiceDate,
  projectId: salesInvoices.projectId,
  createdBy: salesInvoices.createdBy,
  journalEntryId: salesInvoices.journalEntryId,
};

registerDocType<WorkflowDoc>(DOC_TYPE, {
  table: salesInvoices,
  postsToLedger: true,

  async load(db, id) {
    const [row] = await db.select(docColumns).from(salesInvoices).where(eq(salesInvoices.id, id));
    return row ?? null;
  },

  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(salesInvoices).where(eq(salesInvoices.id, id)).for('update');
    return row ?? null;
  },

  // Re-checks the invoice against today's masters and settings and refreshes its amounts.
  async beforeSubmit(tx, doc) {
    await saveInvoice(tx, doc.id, await prepareInvoice(tx, asInput(await getSalesInvoice(tx, doc.id))));
  },

  // A milestone invoice is held while a failed quality inspection of that milestone is unresolved.
  async beforeApprove(tx, doc) {
    const [row] = await tx.select({ projectId: salesInvoices.projectId, milestone: salesInvoices.milestone }).from(salesInvoices).where(eq(salesInvoices.id, doc.id));
    await assertQualityGate(tx, row!.projectId, row!.milestone);
  },

  async post(tx, doc, actor) {
    const invoice = await getSalesInvoice(tx, doc.id);
    // Only a GST-registered supplier may charge GST (and issue a tax invoice).
    const chargesGst = invoice.cgstPaise + invoice.sgstPaise + invoice.igstPaise > 0;
    if (chargesGst && !(await getSetting<string | null>(tx, 'company.gstin'))) {
      throw new DomainError(
        'COMPANY_GSTIN_MISSING',
        422,
        "This invoice charges GST but the company's GSTIN is not set. The owner must enter it in Settings before the invoice can be approved.",
      );
    }
    // Pass 13, 2.7: the kind (and so the series) is fixed at approval, from the project's scheme then.
    const documentKind = await documentKindOf(tx, invoice.projectId, invoice.lines.map((l) => l.gstBps));
    // The recipient as billed is frozen with the posting, in the same transaction.
    const [party] = await tx.select().from(parties).where(eq(parties.id, invoice.partyId));
    await tx
      .update(salesInvoices)
      .set({
        documentKind,
        recipientName: party!.name,
        recipientGstin: party!.gstin,
        recipientStateCode: party!.stateCode,
        recipientAddress: party!.address,
      })
      .where(eq(salesInvoices.id, doc.id));
    return postEntry(
      tx,
      {
        date: invoice.invoiceDate,
        narration: `${documentKind === 'bill_of_supply' ? 'Bill of supply' : 'Sales invoice'} to ${invoice.partyName}`,
        sourceType: DOC_TYPE,
        sourceId: invoice.id,
        prefix: documentKind === 'bill_of_supply' ? BILL_OF_SUPPLY_PREFIX : SALES_INVOICE_PREFIX,
        lines: await invoiceJournalLines(tx, invoice),
      },
      actor,
    );
  },

  // The office only. Supervisors get a money-free view from the GET route, never the
  // document, its attachments (bill photos show amounts) or a place in the workflow.
  canRead: (user) => user.role !== 'supervisor',

  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: salesInvoices.id,
        status: salesInvoices.status,
        date: salesInvoices.invoiceDate,
        amountPaise: salesInvoices.totalPaise,
        narration: parties.name,
        projectId: salesInvoices.projectId,
        createdBy: salesInvoices.createdBy,
        createdAt: salesInvoices.createdAt,
      })
      .from(salesInvoices)
      .innerJoin(parties, eq(parties.id, salesInvoices.partyId))
      .where(inArray(salesInvoices.status, statuses));
  },
});
