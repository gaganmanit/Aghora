import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  coverEndsOn,
  dateSchema,
  DOC_STATUSES,
  ERROR_MESSAGES,
  formatINR,
  gstOn,
  handoverBookingSchema,
  handoverIssueSchema,
  fyOf,
  HANDOVER_PREFIX,
  handoverCreateSchema,
  handoverPatchSchema,
  handoverPaperSchema,
  handoverEndInspectionSchema,
  HANDOVER_PAPER_LABEL,
  type HandoverPaperKind,
  normalizeMilestone as normalizeKey,
  RETENTION_PAYABLE_ACCOUNT,
  type DocStatus,
  type HandoverCreate,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { assertRetentionCovered, retentionBalance } from '../accounting/retention.js';
import { nextNumber } from '../accounting/numbering.js';
import {
  assertCanRead,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole, type AuthUser } from '../auth/guard.js';
import type { Actor } from '../accounting/posting.js';
import { bookings, units } from '../db/schema/sales.js';
import { users } from '../db/schema/identity.js';
import { getBooking } from '../sales/bookings.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { parties, projects, settings } from '../db/schema/masters.js';
import { dlpTickets, handovers, snags, warranties, type CertificateSnapshot } from '../db/schema/quality.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { canView } from '../dms/routes.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { activeProject, idParams, workflowActionRoute } from '../inventory/common.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';
import type { VoucherLineRow } from '../db/schema/vouchers.js';
import { registerVoucherGuard, type VoucherDoc } from '../vouchers/service.js';
import { dateText } from '../alerts/text.js';
import { getSetting } from '../masters/settings.js';
import { retentionHeld } from '../contracts/retentionDue.js';
import { openHires } from '../inventory/hires.js';

import { checkDlpMonths, handoverDlpDefault } from './dlpDefault.js';
import { lockHandover, lockHandoverUnits } from './handoverLock.js';

const DOC_TYPE = 'handover';
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });
const gateQuery = z.object({ projectId: z.string().uuid(), contractorId: z.string().uuid().optional(), asOf: dateSchema.optional() });

const headerColumns = {
  id: handovers.id,
  docNo: handovers.docNo,
  projectId: handovers.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  siteAddress: projects.siteAddress,
  clientName: parties.name,
  clientAddress: parties.address,
  unit: handovers.unit,
  bookingId: handovers.bookingId,
  noBookingReason: handovers.noBookingReason,
  handoverDate: handovers.handoverDate,
  receivedBy: handovers.receivedBy,
  dlpMonths: handovers.dlpMonths,
  dlpEndsOn: handovers.dlpEndsOn,
  checklist: handovers.checklist,
  notes: handovers.notes,
  status: handovers.status,
  issuedAt: handovers.issuedAt,
  createdBy: handovers.createdBy,
  createdAt: handovers.createdAt,
  updatedAt: handovers.updatedAt,
  dlpSource: handovers.dlpSource,
  dlpReason: handovers.dlpReason,
  dlpAgreementNo: handovers.dlpAgreementNo,
  dlpEndInspectedOn: handovers.dlpEndInspectedOn,
  dlpEndNote: handovers.dlpEndNote,
  /** Pass 12, 3.11: 'unit', or 'works' for a works job's completion note. */
  kind: handovers.kind,
};

function base(db: DbOrTx) {
  return db.select({ ...headerColumns, certificateSnapshot: handovers.certificateSnapshot }).from(handovers).innerJoin(projects, eq(projects.id, handovers.projectId)).leftJoin(parties, eq(parties.id, projects.clientPartyId));
}

/** Snags of a unit by status, and the ones still open. */
async function unitSnags(db: DbOrTx, projectId: string, unitKey: string) {
  const rows = await db
    .select({ id: snags.id, docNo: snags.docNo, location: snags.location, description: snags.description, severity: snags.severity, status: snags.status, dueDate: snags.dueDate })
    .from(snags)
    .where(and(eq(snags.projectId, projectId), eq(snags.unitKey, unitKey)))
    .orderBy(asc(snags.docNo));
  return {
    total: rows.length,
    closed: rows.filter((s) => s.status === 'closed').length,
    pending: rows.filter((s) => s.status !== 'closed'),
  };
}

const supplier = alias(parties, 'supplier');
const companyValue = <T>(key: string) => sql<T>`(select ${settings.value} from ${settings} where ${settings.key} = ${key})`;

/** One statement reads the mutable certificate fields at a single PostgreSQL snapshot. */
async function certificateFields(db: DbOrTx, h: { projectId: string; handoverDate: string }, key: string) {
  const rows = await db
    .select({
      projectCode: projects.code, projectName: projects.name, siteAddress: projects.siteAddress,
      clientName: parties.name, clientAddress: parties.address,
      company: {
        name: companyValue<string>('company.name'), address: companyValue<string>('company.address'),
        gstin: companyValue<string | null>('company.gstin'),
      },
      warranty: {
        id: warranties.id, item: warranties.item, category: warranties.category,
        vendorName: sql<string | null>`coalesce(${supplier.name}, ${warranties.vendorName})`,
        startDate: warranties.startDate, endsOn: warranties.endsOn, reference: warranties.reference,
      },
    })
    .from(projects)
    .leftJoin(parties, eq(parties.id, projects.clientPartyId))
    .leftJoin(warranties, and(eq(warranties.projectId, h.projectId), eq(warranties.active, true), gte(warranties.endsOn, h.handoverDate), sql`(${warranties.unit} is null or lower(regexp_replace(trim(${warranties.unit}), '\\s+', ' ', 'g')) = ${key})`))
    .leftJoin(supplier, eq(supplier.id, warranties.vendorId))
    .where(eq(projects.id, h.projectId))
    .orderBy(asc(warranties.endsOn), asc(warranties.id));
  if (!rows[0]) throw docNotFound();
  const { projectCode, projectName, siteAddress, clientName, clientAddress, company } = rows[0];
  return {
    projectCode, projectName, siteAddress, clientName, clientAddress, company,
    warranties: rows.flatMap(row => row.warranty?.id ? [row.warranty] : []),
  };
}

/** A handover with its unit's snag state, warranties, DLP tickets, company details (for the certificate) and history. */
export async function getHandover(db: DbOrTx, id: string) {
  const [h] = await base(db).where(eq(handovers.id, id));
  if (!h) throw docNotFound();
  const key = normalizeKey(h.unit);
  const { company, warranties: unitWarranties } = await certificateFields(db, h, key);
  const tickets = await db
    .select({ id: dlpTickets.id, docNo: dlpTickets.docNo, reportedOn: dlpTickets.reportedOn, description: dlpTickets.description, status: dlpTickets.status, dueDate: dlpTickets.dueDate })
    .from(dlpTickets)
    .where(eq(dlpTickets.handoverId, id))
    .orderBy(desc(dlpTickets.reportedOn));
  return {
    ...h,
    company,
    snags: await unitSnags(db, h.projectId, key),
    warranties: unitWarranties,
    tickets,
    dlpActive: h.status === 'posted' && h.dlpEndsOn >= todayIst(),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type HandoverDetail = Awaited<ReturnType<typeof getHandover>>;

// --- Pass 10, 4.3 (research QA2): the signed certificate and the test records -------------------

export interface HandoverPaper {
  documentId: string | null;
  /** The document's title, or null when the reader may not open it. */
  title: string | null;
  fileId: string | null;
  archived: boolean;
}
export interface HandoverPapers {
  signedCertificate: HandoverPaper | null;
  testRecords: HandoverPaper | null;
}
const PAPER_COLUMN = { signed_certificate: 'signedCertificateDocumentId', test_records: 'testRecordsDocumentId' } as const;

/** The papers linked to a handover, each named only to a reader who may open the document. */
export async function papersOf(db: DbOrTx, h: { signedCertificateDocumentId: string | null; testRecordsDocumentId: string | null }, user: AuthUser | null): Promise<HandoverPapers> {
  const one = async (id: string | null): Promise<HandoverPaper | null> => {
    if (!id) return null;
    const [d] = await db
      .select({
        allowedRoles: dmsDocuments.allowedRoles, projectId: dmsDocuments.projectId, title: dmsDocuments.title, archivedAt: dmsDocuments.archivedAt,
        fileId: sql<string | null>`(select v.id from dms_versions v where v.document_id = ${dmsDocuments.id} order by v.version desc limit 1)`,
      })
      .from(dmsDocuments)
      .where(eq(dmsDocuments.id, id));
    if (!d) return null;
    const open = !user || canView(user, d);
    return { documentId: open ? id : null, title: open ? d.title : null, fileId: open ? d.fileId : null, archived: !!d.archivedAt };
  };
  return { signedCertificate: await one(h.signedCertificateDocumentId), testRecords: await one(h.testRecordsDocumentId) };
}

/** Names of the papers filed on a handover, for the pack (no file, no link). */
const paperNames = (h: { signedCertificateDocumentId: string | null; testRecordsDocumentId: string | null }) =>
  (['signed_certificate', 'test_records'] as const).filter((k) => h[PAPER_COLUMN[k]]).map((k) => HANDOVER_PAPER_LABEL[k]);

/** Every checklist line handed over or explained (422 HANDOVER_CHECKLIST_OPEN names the rest). */
function assertChecklistClosed(checklist: Array<{ label: string; handed: boolean; note?: string | null }>) {
  const open = checklist.filter((c) => !c.handed && !c.note?.trim());
  if (open.length > 0) throw new DomainError('HANDOVER_CHECKLIST_OPEN', 422, ERROR_MESSAGES.HANDOVER_CHECKLIST_OPEN(open.map((c) => c.label).join(', ')));
}

/**
 * The live handover of a booking: the one linked to it, else one whose unit matches it (as the dues
 * gate reads it), an issued one first.
 */
export async function handoverOfBooking(db: DbOrTx, bookingId: string) {
  const [b] = await db.select({ projectId: bookings.projectId }).from(bookings).where(eq(bookings.id, bookingId));
  if (!b) return null;
  const rows = await db.select().from(handovers).where(and(eq(handovers.projectId, b.projectId), ne(handovers.status, 'cancelled'))).orderBy(desc(handovers.createdAt));
  const mine = [];
  for (const h of rows) if ((await bookingOfHandover(db, h)).id === bookingId) mine.push(h);
  return mine.find((h) => h.status === 'posted') ?? mine[0] ?? null;
}

export async function listHandovers(db: DbOrTx, f: { status?: DocStatus; projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(handovers.status, f.status) : undefined,
    f.projectId ? eq(handovers.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(handovers.projectId, f.projectIds) : undefined,
  ];
  return db
    .select({
      ...headerColumns,
      openSnags: sql<number>`(select count(*)::int from ${snags} s where s.project_id = "handovers"."project_id" and s.unit_key = "handovers"."unit_key" and s.status <> 'closed')`,
      openTickets: sql<number>`(select count(*)::int from ${dlpTickets} t where t.handover_id = "handovers"."id" and t.status <> 'closed')`,
    })
    .from(handovers)
    .innerJoin(projects, eq(projects.id, handovers.projectId))
    .leftJoin(parties, eq(parties.id, projects.clientPartyId))
    .where(and(...conds))
    .orderBy(desc(handovers.handoverDate), desc(handovers.createdAt));
}

function checklistOf(input: Pick<HandoverCreate, 'checklist'>) {
  return input.checklist.map((c) => ({ label: c.label, handed: c.handed, note: c.note ?? null }));
}

export async function createHandover(tx: Tx, input: HandoverCreate, user: AuthUser, audit: AuditInfo = {}) {
  await activeProject(tx, input.projectId, user);
  await lockHandoverUnits(tx, input.projectId, [input.unit]);
  // Pass 10, 4.1 and 4.2: the months are checked against the agreement or the development floor.
  const dlp = checkDlpMonths(await handoverDlpDefault(tx, input), input.dlpMonths, input.dlpReason);
  try {
    const [row] = await tx
      .insert(handovers)
      .values({
        projectId: input.projectId,
        unit: input.unit,
        unitKey: normalizeKey(input.unit),
        handoverDate: input.handoverDate,
        receivedBy: input.receivedBy,
        dlpMonths: input.dlpMonths,
        dlpEndsOn: coverEndsOn(input.handoverDate, input.dlpMonths),
        checklist: checklistOf(input),
        notes: input.notes ?? null,
        ...dlp,
        createdBy: user.id,
      })
      .returning({ id: handovers.id });
    const after = await getHandover(tx, row!.id);
    await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'handovers', entityId: row!.id, after: { ...input, ...dlp } });
    return after;
  } catch (err) {
    if (isUniqueViolation(err, 'handovers_unit_unique')) throw new DomainError('UNIT_HANDOVER_EXISTS', 409, `${input.unit} already has a handover; open that one`);
    throw err;
  }
}

// --- Pass 9, 4.3 (research QA1): the client's balance at handover --------------------------------

export interface HandoverClientBalance {
  bookingId: string;
  bookingNo: string;
  /** Agreed value with GST. */
  agreedPaise: number;
  /** Agreed extras with GST. */
  extrasAgreedPaise: number;
  /** Posted demands (stages and extras, with GST). */
  demandedPaise: number;
  /** Everything received, token included. */
  receivedPaise: number;
  /**
   * Stages and agreed extras whose demand is not yet approved (not raised, or raised and still in
   * approval), less any money received ahead of the posted demands (review C-1).
   */
  notDemandedPaise: number;
  /** Of those, the stages and extras whose demand is raised and waiting for approval. */
  inApprovalPaise: number;
  /** Demanded and not yet received. */
  duePaise: number;
  /** Pass 10, 4.12: agreed credits waiting for the last demand, with GST (already taken off what is not demanded). */
  creditsWaitingPaise?: number;
  /** Pass 10, 4.12: posted credit notes on the booking's demands, with GST (counted against what is due). */
  creditedPaise?: number;
}

/** A live booking of the handover's project, offered when the handover matches no single booking. */
export interface HandoverBookingChoice {
  id: string;
  bookingNo: string;
  unitNo: string | null;
  clientName: string;
  /** Re-review N-1: a manager may choose it (same unit, or a booking with no unit); else only the owner. */
  managerMay: boolean;
  /** Re-review N-1: the unit of another live handover already on this booking; it cannot be chosen. */
  linkedTo: string | null;
}

type HandoverRef = { id?: string; projectId: string; unit: string; bookingId?: string | null; noBookingReason?: string | null };

/** "B 203 (2BHK)" and "b-203" are the same unit: letters and digits before any bracket. */
const unitCore = (unit: string) => unit.split('(')[0]!.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Re-review N-1: the booking's unit is the handover's (allowing for spaces, dashes and a bracketed note). */
export function sameUnit(handoverUnit: string, bookingUnit: string): boolean {
  const core = unitCore(handoverUnit);
  return core.length > 0 && core === unitCore(bookingUnit);
}

/**
 * The booking a handover is for: the one the office chose (review I-2), else the live booking of
 * the unit with the handover's unit number, else the project's one live booking without a unit (a
 * turnkey house). With no match, `choices` lists the project's live bookings: when there are any,
 * the gate refuses to issue until the office chooses one (or the owner records that there is none).
 */
export async function bookingOfHandover(db: DbOrTx, h: HandoverRef): Promise<{ id: string | null; choices: HandoverBookingChoice[] }> {
  if (h.bookingId) return { id: h.bookingId, choices: [] };
  if (h.noBookingReason) return { id: null, choices: [] };
  const rows = await db
    .select({ id: bookings.id, bookingNo: bookings.bookingNo, unitNo: units.unitNo, clientName: parties.name })
    .from(bookings)
    .leftJoin(units, eq(units.id, bookings.unitId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(eq(bookings.projectId, h.projectId), ne(bookings.stage, 'cancelled')))
    .orderBy(asc(bookings.bookingNo));
  const key = normalizeKey(h.unit);
  const byUnit = rows.filter((r) => r.unitNo && normalizeKey(r.unitNo) === key);
  if (byUnit.length === 1) return { id: byUnit[0]!.id, choices: [] };
  const noUnit = rows.filter((r) => !r.unitNo);
  if (byUnit.length === 0 && noUnit.length === 1) return { id: noUnit[0]!.id, choices: [] };
  const taken = await bookingsOnOtherHandovers(db, rows.map((r) => r.id), h.id);
  return {
    id: null,
    choices: rows.map((r) => ({ ...r, managerMay: !r.unitNo || sameUnit(h.unit, r.unitNo), linkedTo: taken.get(r.id) ?? null })),
  };
}

/** Re-review N-1: of these bookings, those already on another live (not cancelled) handover, with its unit. */
async function bookingsOnOtherHandovers(db: DbOrTx, bookingIds: string[], exceptHandoverId?: string): Promise<Map<string, string>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await db
    .select({ bookingId: handovers.bookingId, unit: handovers.unit })
    .from(handovers)
    .where(and(inArray(handovers.bookingId, bookingIds), ne(handovers.status, 'cancelled'), exceptHandoverId ? ne(handovers.id, exceptHandoverId) : undefined));
  return new Map(rows.map((r) => [r.bookingId!, r.unit]));
}

/** The live bookings to choose from when the handover matches none (empty when it does, or none exist). */
export async function handoverBookingChoices(db: DbOrTx, h: HandoverRef): Promise<HandoverBookingChoice[]> {
  return (await bookingOfHandover(db, h)).choices;
}

/**
 * What the client of the handover's booking still owes, read through the booking (Group 2's
 * `getBooking`). Everything agreed (stages and agreed extras, with GST) that is not yet received is
 * owed (review C-1): a stage or extra counts as demanded only once its demand invoice is posted, so
 * a demand raised on handover day and still in approval is owed, not forgotten. Money received
 * ahead of the posted demands first covers what is due, then what is not yet demanded.
 */
export async function handoverClientBalance(db: DbOrTx, h: HandoverRef): Promise<HandoverClientBalance | null> {
  const { id } = await bookingOfHandover(db, h);
  return id ? clientBalanceOfBooking(db, id) : null;
}

/**
 * Pass 10, 4.11 and 4.12: what a booking's client still owes, by booking id (the handover gate and
 * the Handover readiness dashboard read the same figures). Group 2's agreed credits (2.2) that wait
 * for the last demand lower what is not yet demanded, with their GST; posted credit notes count as
 * received against what is due.
 */
export async function clientBalanceOfBooking(db: DbOrTx, bookingId: string): Promise<HandoverClientBalance> {
  const b = await getBooking(db, bookingId);
  const withGst = (paise: number) => paise + gstOn(paise, b.gstBps).gstPaise;
  const openStages = b.stages.filter((s) => s.state !== 'invoiced');
  const agreedExtras = b.extras.filter((e) => e.status === 'agreed');
  const openExtras = agreedExtras.filter((e) => e.invoiceStatus !== 'posted');
  const waiting = b.money.creditsWaitingPaise > 0 ? withGst(b.money.creditsWaitingPaise) : 0;
  const left = Math.max(0, openStages.reduce((sum, s) => sum + s.amountPaise + s.gstPaise, 0) + openExtras.reduce((sum, e) => sum + withGst(e.amountPaise), 0) - waiting);
  const live = (status: string | null, invoiceId: string | null) => !!invoiceId && status !== 'cancelled';
  const inApproval =
    openStages.filter((s) => s.state === 'demanded').reduce((sum, s) => sum + s.amountPaise + s.gstPaise, 0) +
    openExtras.filter((e) => live(e.invoiceStatus, e.invoiceId)).reduce((sum, e) => sum + withGst(e.amountPaise), 0);
  const received = b.money.collectedPaise;
  const settled = received + b.money.creditedPaise;
  const ahead = Math.max(0, settled - b.money.demandedPaise);
  const notDemanded = Math.max(0, left - ahead);
  return {
    bookingId: b.id,
    bookingNo: b.bookingNo,
    agreedPaise: b.money.contractTotalPaise,
    extrasAgreedPaise: agreedExtras.reduce((sum, e) => sum + withGst(e.amountPaise), 0),
    demandedPaise: b.money.demandedPaise,
    receivedPaise: received,
    notDemandedPaise: notDemanded,
    inApprovalPaise: Math.min(inApproval, notDemanded),
    duePaise: Math.max(0, b.money.demandedPaise - settled),
    creditsWaitingPaise: waiting,
    creditedPaise: b.money.creditedPaise,
  };
}

const owedOf = (b: HandoverClientBalance | null) => (b ? b.duePaise + b.notDemandedPaise : 0);
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/** The owner's acknowledgement of money due, as stored on an issued handover (office roles). */
async function duesAckOf(db: DbOrTx, id: string) {
  const [row] = await db
    .select({ paise: handovers.duesAckPaise, note: handovers.duesAckNote, by: handovers.duesAckBy, byName: users.name })
    .from(handovers)
    .leftJoin(users, eq(users.id, handovers.duesAckBy))
    .where(eq(handovers.id, id));
  return row && row.paise !== null ? { paise: row.paise, note: row.note!, byName: row.byName } : null;
}

/**
 * Issuing with money due needs the owner (409 HANDOVER_DUES_OWNER) and the owner's tick for the
 * exact figure, with a note (422 HANDOVER_DUES_ACK). The route stores the tick before the step.
 */
async function assertDuesAcknowledged(tx: Tx, id: string, actor: Actor): Promise<void> {
  const [h] = await tx
    .select({ projectId: handovers.projectId, unit: handovers.unit, bookingId: handovers.bookingId, noBookingReason: handovers.noBookingReason, duesAckPaise: handovers.duesAckPaise })
    .from(handovers)
    .where(eq(handovers.id, id));
  // Review I-2: fail closed. With live bookings on the project and none matched, nobody issues.
  if ((await handoverBookingChoices(tx, h!)).length > 0) throw new DomainError('HANDOVER_BOOKING_UNCLEAR', 409, ERROR_MESSAGES.HANDOVER_BOOKING_UNCLEAR);
  const owed = owedOf(await handoverClientBalance(tx, h!));
  if (owed === 0) {
    if (h!.duesAckPaise !== null) await tx.update(handovers).set({ duesAckPaise: null, duesAckNote: null, duesAckBy: null }).where(eq(handovers.id, id));
    return;
  }
  if (actor.role !== 'owner') throw new DomainError('HANDOVER_DUES_OWNER', 409, ERROR_MESSAGES.HANDOVER_DUES_OWNER);
  if (h!.duesAckPaise !== owed) throw new DomainError('HANDOVER_DUES_ACK', 422, ERROR_MESSAGES.HANDOVER_DUES_ACK(rupees(owed)));
}

// --- Pass 9, 4.4 (research QA2): the client's handover pack -------------------------------------

const PACK_LIMIT = 1000;

/** Keeps a text within the limit, cut at a line end and ending with "…and N more" (as share.ts does). */
function clipLines(text: string, max = PACK_LIMIT): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  for (let keep = lines.length - 1; keep >= 0; keep--) {
    const tail = `…and ${lines.length - keep} more`;
    const out = keep === 0 ? tail : `${lines.slice(0, keep).join('\n')}\n${tail}`;
    if (out.length <= max) return out;
  }
  return text.slice(0, max);
}

/**
 * The handover pack as plain text for WhatsApp and print: the certificate number, unit, handover
 * date, the end of the defect repair period (review M-10: not "DLP" for the client), each warranty (item, supplier, until) from the issued certificate, and how to report
 * a defect when the office WhatsApp number is set. No amount. 409 HANDOVER_NOT_ISSUED before issue.
 */
export async function handoverPack(db: DbOrTx, id: string) {
  const h = await getHandover(db, id);
  if (h.status !== 'posted' || !h.docNo) throw new DomainError('HANDOVER_NOT_ISSUED', 409, ERROR_MESSAGES.HANDOVER_NOT_ISSUED);
  const office = await getSetting<string | null>(db, 'company.office_whatsapp').catch(() => null);
  const list = h.certificateSnapshot?.warranties ?? h.warranties;
  const projectName = h.certificateSnapshot?.projectName ?? h.projectName;
  const lines = [
    `Handover pack: ${h.docNo}`,
    `${h.unit}, ${projectName}`,
    `Handed over on ${dateText(h.handoverDate)} to ${h.receivedBy}`,
    `Defect repair period till ${dateText(h.dlpEndsOn)} (defects repaired free)`,
    ...(list.length ? ['Warranties:', ...list.map((x) => `- ${x.item}${x.vendorName ? `, ${x.vendorName}` : ''}, until ${dateText(x.endsOn)}`)] : ['Warranties: none on the register']),
  ];
  const [row] = await db.select({ signedCertificateDocumentId: handovers.signedCertificateDocumentId, testRecordsDocumentId: handovers.testRecordsDocumentId }).from(handovers).where(eq(handovers.id, id));
  const papers = paperNames(row!);
  if (papers.length) lines.splice(4, 0, `Papers given: ${papers.join(', ')}`);
  const last = office ? `To report a defect, WhatsApp ${office} with a photo.` : null;
  const body = clipLines(lines.join('\n'), PACK_LIMIT - (last ? last.length + 1 : 0));
  return {
    text: last ? `${body}\n${last}` : body,
    docNo: h.docNo,
    unit: h.unit,
    projectName,
    handoverDate: h.handoverDate,
    dlpEndsOn: h.dlpEndsOn,
    receivedBy: h.receivedBy,
    warranties: list.map((x) => ({ item: x.item, vendorName: x.vendorName, endsOn: x.endsOn })),
    company: h.certificateSnapshot?.company ?? h.company,
    officeWhatsapp: office,
    papers,
  };
}

type HandoverDoc = WorkflowDoc & { docNo: string | null };
const docColumns = { id: handovers.id, status: handovers.status, date: handovers.handoverDate, projectId: handovers.projectId, createdBy: handovers.createdBy, docNo: handovers.docNo };

registerDocType<HandoverDoc>(DOC_TYPE, {
  table: handovers as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(handovers).where(eq(handovers.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const r = await lockHandover(tx, id);
    return r ? { ...r, date: r.handoverDate, journalEntryId: null } : null;
  },
  /** Every snag of the unit closed (SNAGS_OPEN); everything on the checklist handed over or explained. */
  async beforeSubmit(tx, doc) {
    const [h] = await tx.select().from(handovers).where(eq(handovers.id, doc.id));
    const s = await unitSnags(tx, h!.projectId, h!.unitKey);
    if (s.pending.length > 0) {
      throw new DomainError('SNAGS_OPEN', 409, `${s.pending.length} ${s.pending.length === 1 ? 'snag' : 'snags'} of ${h!.unit} ${s.pending.length === 1 ? 'is' : 'are'} not closed yet (${s.pending.map((x) => x.docNo).join(', ')})`);
    }
    assertChecklistClosed(h!.checklist);
    // Review M-10: a draft made before Pass 10 may give a development unit fewer than its minimum months.
    const dlp = await handoverDlpDefault(tx, { projectId: h!.projectId, unit: h!.unit, bookingId: h!.bookingId, noBookingReason: h!.noBookingReason });
    if (dlp.minimum !== null && h!.dlpMonths < dlp.minimum) throw new DomainError('DLP_DEVELOPMENT_MIN', 422, ERROR_MESSAGES.DLP_DEVELOPMENT_MIN(dlp.minimum));
  },
  /** Pass 9, 4.3: money due from the client needs the owner's recorded decision. */
  async beforeApprove(tx, doc, _comment, actor) {
    // Pass 10, 4.3: a handover sent for issue before this pass may still carry an open line.
    const [h] = await tx.select({ checklist: handovers.checklist }).from(handovers).where(eq(handovers.id, doc.id));
    assertChecklistClosed(h!.checklist);
    await assertDuesAcknowledged(tx, doc.id, actor);
  },
  /** Issue: the certificate takes its HC number; the DLP runs from the handover date. Snags are checked again. */
  async post(tx, doc) {
    const [h] = await tx.select().from(handovers).where(eq(handovers.id, doc.id));
    const s = await unitSnags(tx, h!.projectId, h!.unitKey);
    if (s.pending.length > 0) throw new DomainError('SNAGS_OPEN', 409, `${s.pending.length} snags of ${h!.unit} were reopened or added since; close them first`);
    const docNo = await nextNumber(tx, HANDOVER_PREFIX, fyOf(h!.handoverDate));
    const certificateSnapshot: CertificateSnapshot = {
      version: 1, closedSnags: s.closed, ...await certificateFields(tx, h!, h!.unitKey), ...(h!.dlpAgreementNo ? { dlpAgreementNo: h!.dlpAgreementNo } : {}),
    };
    await tx.update(handovers).set({ issuedAt: new Date(), certificateSnapshot, dlpEndsOn: coverEndsOn(h!.handoverDate, h!.dlpMonths) }).where(eq(handovers.id, doc.id));
    return { entryNo: docNo, entryId: null };
  },
  /** Cancel (owner): only while no defect ticket has been logged against the unit. */
  async cancel(tx, doc) {
    const [t] = await tx.select({ n: sql<number>`count(*)::int` }).from(dlpTickets).where(eq(dlpTickets.handoverId, doc.id));
    if ((t?.n ?? 0) > 0) throw new DomainError('TICKETS_EXIST', 409, 'Defect tickets were logged against this handover; it cannot be withdrawn');
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: handovers.id,
        status: handovers.status,
        date: handovers.handoverDate,
        amountPaise: sql<number>`0`.mapWith(Number),
        narration: sql<string>`'Handover of ' || ${handovers.unit} || ' at ' || ${projects.code} || ' to ' || ${handovers.receivedBy}`,
        projectId: handovers.projectId,
        createdBy: handovers.createdBy,
        createdAt: handovers.createdAt,
      })
      .from(handovers)
      .innerJoin(projects, eq(projects.id, handovers.projectId))
      .where(inArray(handovers.status, statuses));
  },
});

export interface RetentionGate {
  projectId: string;
  contractorId: string | null;
  asOf: string;
  blocked: boolean;
  reasons: string[];
  handedOverUnits: number;
  /** The last day any unit's defect liability period runs to (null before any handover). */
  dlpEndsOn: string | null;
  dlpExpired: boolean;
  openTickets: Array<{ id: string; docNo: string; unit: string; description: string; status: string; dueDate: string; contractorName: string | null }>;
}

/**
 * Whether retention money of a project (or of one contractor on it) may be released: only
 * once units are handed over, every unit's DLP has run out, and no defect ticket (the
 * contractor's, when given) is open or awaiting a fix check.
 */
export async function retentionGate(db: DbOrTx, projectId: string, contractorId?: string | null, asOf = todayIst()): Promise<RetentionGate> {
  const issued = await db
    .select({ unit: handovers.unit, dlpEndsOn: handovers.dlpEndsOn })
    .from(handovers)
    .where(and(eq(handovers.projectId, projectId), eq(handovers.status, 'posted')));
  const dlpEndsOn = issued.reduce<string | null>((m, h) => (m === null || h.dlpEndsOn > m ? h.dlpEndsOn : m), null);
  const running = issued.filter((h) => h.dlpEndsOn >= asOf);
  const open = await db
    .select({ id: dlpTickets.id, docNo: dlpTickets.docNo, unit: handovers.unit, description: dlpTickets.description, status: dlpTickets.status, dueDate: dlpTickets.dueDate, contractorName: parties.name })
    .from(dlpTickets)
    .innerJoin(handovers, eq(handovers.id, dlpTickets.handoverId))
    .leftJoin(parties, eq(parties.id, dlpTickets.contractorId))
    .where(and(eq(dlpTickets.projectId, projectId), inArray(dlpTickets.status, ['open', 'fixed']), contractorId ? eq(dlpTickets.contractorId, contractorId) : undefined))
    .orderBy(asc(dlpTickets.dueDate));
  const reasons: string[] = [];
  if (issued.length === 0) reasons.push('No unit of this project has been handed over, so the defect liability period has not started');
  if (running.length > 0) {
    const last = running.reduce((m, h) => (h.dlpEndsOn > m.dlpEndsOn ? h : m));
    reasons.push(`The defect liability period runs until ${last.dlpEndsOn} (${running.length} ${running.length === 1 ? 'unit' : 'units'} still in DLP)`);
  }
  if (open.length > 0) reasons.push(`${open.length} defect ${open.length === 1 ? 'ticket is' : 'tickets are'} not closed (${open.map((t) => t.docNo).join(', ')})`);
  return { projectId, contractorId: contractorId ?? null, asOf, blocked: reasons.length > 0, reasons, handedOverUnits: issued.length, dlpEndsOn, dlpExpired: issued.length > 0 && running.length === 0, openTickets: open };
}

/**
 * A journal that only moves retention recorded without a project or contractor (opening
 * balances, older entries) to a named project and contractor (code check 14 Dec, M-5): every
 * line is on 2150, every debit is on an untagged balance and every credit names both. It cannot
 * move money away from a named contractor, so it cannot be used to step around the gate.
 */
function isRetentionRetag(doc: VoucherDoc, lines: VoucherLineRow[], retentionId: string): boolean {
  if (doc.type !== 'journal' || lines.length === 0) return false;
  return lines.every((l) => {
    if (l.accountId !== retentionId) return false;
    const projectId = l.projectId ?? doc.projectId;
    return l.debitPaise > 0 ? !projectId || !l.partyId : !!projectId && !!l.partyId;
  });
}

/**
 * The gate binds: a voucher that releases retention (a debit to 2150 Retention Payable) is
 * refused at submit and again at approval while the project's gate is shut for that
 * contractor (no handover yet, DLP still running on the voucher date, or open defect tickets).
 */
async function assertRetentionReleasable(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[], preview = false): Promise<void> {
  const retention = await systemAccount(tx, RETENTION_PAYABLE_ACCOUNT);
  const releases = lines.filter((l) => l.accountId === retention.id && l.debitPaise > 0);
  if (releases.length === 0) return;
  if (isRetentionRetag(doc, lines, retention.id)) {
    // Moving untagged retention to its project and contractor pays nobody, so the handover
    // and defects gate does not apply. The posting engine still checks the untagged balance.
    if (preview) await assertRetentionCovered(tx, retention.id, lines.map((l) => ({ ...l, projectId: l.projectId ?? doc.projectId })), doc.date, 'submit');
    return;
  }
  const groups = new Map<string, { projectId: string; partyId: string | null }>();
  for (const l of releases) {
    const projectId = l.projectId ?? doc.projectId;
    if (!projectId) throw new DomainError('RETENTION_PROJECT_REQUIRED', 422, 'Name the project whose retention is being released');
    groups.set(`${projectId}:${l.partyId ?? ''}`, { projectId, partyId: l.partyId });
  }
  for (const g of groups.values()) {
    const gate = await retentionGate(tx, g.projectId, g.partyId, doc.date);
    if (gate.blocked) {
      const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, g.projectId));
      throw new DomainError('RETENTION_HELD', 422, `Retention on ${p?.code ?? 'this project'} cannot be released yet: ${gate.reasons.join('; ')}`);
    }
  }
  // Approval rechecks the balance under lock in the posting engine.
  if (preview) {
    const effective = lines.map((l) => ({ ...l, projectId: l.projectId ?? doc.projectId }));
    await assertRetentionCovered(tx, retention.id, effective, doc.date, 'submit');
  }
}

registerVoucherGuard({
  beforeSubmit: (tx, doc, lines) => assertRetentionReleasable(tx, doc, lines, true),
  beforeApprove: assertRetentionReleasable,
});

/** Handovers (handover.manage prepares, an owner or manager issues) and the retention release gate. */
export async function handoverRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('handover.manage')];
  // Pass 9, 4.3: office roles see the client's balance and the owner's acknowledgement; a supervisor neither.
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    const h = await getHandover(db, id);
    const [row] = await db.select({ signedCertificateDocumentId: handovers.signedCertificateDocumentId, testRecordsDocumentId: handovers.testRecordsDocumentId }).from(handovers).where(eq(handovers.id, id));
    const papers = await papersOf(db, row!, user);
    // Pass 10, 4.12: equipment still on hire on the site (3.2), named without rate or charge.
    const hires = (await openHires(db, h.projectId)).map((x) => ({ id: x.id, description: x.description, partyName: x.partyName, expectedOffHire: x.expectedOffHire, daysOver: x.daysOver }));
    if (user.role === 'supervisor') return { ...h, papers, openHires: hires, bookingId: null, noBookingReason: null, clientBalance: null, duesAck: null, bookingChoices: [] };
    // Pass 10, 4.5: the retention still held on the site, for the office at the end of the period.
    const retention = (await retentionHeld(db)).filter((r) => r.projectId === h.projectId);
    return withPeople(db, { ...h, papers, openHires: hires, retentionHeld: retention, clientBalance: await handoverClientBalance(db, h), duesAck: await duesAckOf(db, id), bookingChoices: await handoverBookingChoices(db, h) });
  };

  app.get('/api/handovers', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    return listHandovers(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  app.get('/api/handovers/:id', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return view(app.db, id, req.user);
  });

  /** Pass 10, 4.1: the defect repair months a new handover starts with, and where they come from. */
  app.get('/api/handovers/dlp-default', { preHandler: writers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = z.object({ projectId: z.string().uuid(), unit: z.string().trim().min(1).max(60), handoverId: z.string().uuid().optional() }).strict().parse(req.query);
    const [h] = q.handoverId ? await app.db.select({ bookingId: handovers.bookingId, noBookingReason: handovers.noBookingReason, unit: handovers.unit }).from(handovers).where(eq(handovers.id, q.handoverId)) : [];
    const sameUnit = h && h.unit === q.unit;
    return handoverDlpDefault(app.db, { projectId: q.projectId, unit: q.unit, bookingId: sameUnit ? h.bookingId : null, noBookingReason: sameUnit ? h.noBookingReason : null });
  });

  app.post('/api/handovers', { preHandler: writers }, async (req, reply) => {
    const body = handoverCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createHandover(tx, body, req.user, audit));
    return reply.status(201).send(await view(app.db, created.id, req.user));
  });

  app.patch('/api/handovers/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = handoverPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const h = await lockHandover(tx, id, patch.unit);
      if (!h) throw docNotFound();
      if (h.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${h.status} handover cannot be edited`);
      if (h.createdBy !== req.user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft handover');
      const set: Record<string, unknown> = { ...patch, updatedAt: new Date() };
      // Pass 10, 4.1 and 4.2: the months are checked again against the unit as it will be saved.
      const unitChanging = patch.unit !== undefined && patch.unit !== h.unit;
      // Pass 12, 3.11: a job's completion note keeps the booking number as its unit.
      if (unitChanging && h.kind === 'works') throw new DomainError('WORKS_HANDOVER_UNIT', 422, ERROR_MESSAGES.WORKS_HANDOVER_UNIT);
      const ref = { projectId: h.projectId, unit: patch.unit ?? h.unit, bookingId: unitChanging ? null : h.bookingId, noBookingReason: unitChanging ? null : h.noBookingReason };
      const dlpReason = patch.dlpReason !== undefined ? patch.dlpReason : h.dlpReason;
      // Review M-10: only when the period, its reason or the unit changes, so an older draft below a
      // development unit's floor can still be edited; sending it for issue checks the floor.
      if (patch.dlpMonths !== undefined || patch.dlpReason !== undefined || unitChanging) {
        Object.assign(set, checkDlpMonths(await handoverDlpDefault(tx, ref), patch.dlpMonths ?? h.dlpMonths, dlpReason));
      }
      if (patch.unit) set.unitKey = normalizeKey(patch.unit);
      if (patch.checklist) set.checklist = checklistOf({ checklist: patch.checklist });
      set.dlpEndsOn = coverEndsOn(patch.handoverDate ?? h.handoverDate, patch.dlpMonths ?? h.dlpMonths);
      // Re-review N-2: the booking, the owner's "no booking" and the dues tick were for the old unit.
      // A new unit starts again: the gate reads its own booking when the handover is issued.
      const unitChanged = patch.unit !== undefined && patch.unit !== h.unit;
      const cleared = { bookingId: null, noBookingReason: null, duesAckPaise: null, duesAckNote: null, duesAckBy: null };
      if (unitChanged) Object.assign(set, cleared);
      try {
        await tx.update(handovers).set(set).where(eq(handovers.id, id));
      } catch (err) {
        if (isUniqueViolation(err, 'handovers_unit_unique')) throw new DomainError('UNIT_HANDOVER_EXISTS', 409, `${patch.unit} already has a handover`);
        throw err;
      }
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'handovers', entityId: id, before: h, after: patch });
      if (unitChanged && (h.bookingId !== null || h.noBookingReason !== null || h.duesAckPaise !== null)) {
        await writeAudit(tx, {
          actor: req.user, ...audit, action: 'clear_booking', entity: 'handovers', entityId: id,
          before: { unit: h.unit, bookingId: h.bookingId, noBookingReason: h.noBookingReason, duesAckPaise: h.duesAckPaise, duesAckNote: h.duesAckNote, duesAckBy: h.duesAckBy },
          after: { unit: patch.unit, bookingId: null, noBookingReason: null, duesAckPaise: null, duesAckNote: null, duesAckBy: null },
        });
      }
    });
    return view(app.db, id, req.user);
  });

  /**
   * Review I-2: the office chooses the live booking the handover is for, while it is not yet issued;
   * or the owner records that it is for no booking, with a reason. Re-review N-1: a manager may
   * choose only while the handover matches no single booking, and only a booking of the same unit
   * or one with no unit; any other link is the owner's. A booking already on another live handover
   * is refused for everyone. The audit row keeps the link before and after.
   */
  app.put('/api/handovers/:id/booking', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = handoverBookingSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const h = await lockHandover(tx, id);
      if (!h) throw docNotFound();
      if (h.status === 'posted' || h.status === 'cancelled') throw new DomainError('NOT_EDITABLE', 409, `A ${h.status === 'posted' ? 'issued' : 'cancelled'} handover cannot be changed`);
      if (body.noBookingReason && req.user.role !== 'owner') throw new DomainError('FORBIDDEN', 403, 'Only the owner can record that a handover is for no booking');
      if (body.bookingId) {
        // The booking row is locked, so two handovers cannot take the same booking at once.
        const [b] = await tx
          .select({ id: bookings.id, unitId: bookings.unitId })
          .from(bookings)
          .where(and(eq(bookings.id, body.bookingId), eq(bookings.projectId, h.projectId), ne(bookings.stage, 'cancelled')))
          .for('update');
        if (!b) throw new DomainError('HANDOVER_BOOKING_NOT_LIVE', 422, ERROR_MESSAGES.HANDOVER_BOOKING_NOT_LIVE);
        const taken = (await bookingsOnOtherHandovers(tx, [b.id], h.id)).get(b.id);
        if (taken !== undefined) throw new DomainError('HANDOVER_BOOKING_TAKEN', 409, ERROR_MESSAGES.HANDOVER_BOOKING_TAKEN(taken));
        if (req.user.role !== 'owner') {
          const [u] = b.unitId ? await tx.select({ unitNo: units.unitNo }).from(units).where(eq(units.id, b.unitId)) : [];
          const unclear = (await bookingOfHandover(tx, { id: h.id, projectId: h.projectId, unit: h.unit })).choices.length > 0;
          if (!unclear || (u && !sameUnit(h.unit, u.unitNo))) throw new DomainError('HANDOVER_LINK_OWNER', 403, ERROR_MESSAGES.HANDOVER_LINK_OWNER);
        }
      }
      const set = { bookingId: body.bookingId ?? null, noBookingReason: body.noBookingReason ?? null, duesAckPaise: null, duesAckNote: null, duesAckBy: null, updatedAt: new Date() };
      await tx.update(handovers).set(set).where(eq(handovers.id, id));
      await writeAudit(tx, {
        actor, ...audit, action: 'link_booking', entity: 'handovers', entityId: id,
        before: { bookingId: h.bookingId, noBookingReason: h.noBookingReason },
        after: { bookingId: set.bookingId, noBookingReason: set.noBookingReason },
      });
    });
    return view(app.db, id, req.user);
  });

  /**
   * Pass 9, 4.3: issue (approve). With money due, the owner's tick for the figure and a note are
   * stored and audited first; the workflow step then checks them (assertDuesAcknowledged).
   */
  app.post('/api/handovers/:id/approve', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = handoverIssueSchema.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async (tx) => {
      const h = await lockHandover(tx, id);
      if (!h) throw docNotFound();
      if (req.user.role === 'owner' && body.acknowledgeDuesPaise !== undefined && body.note && h.status === 'submitted') {
        const owed = owedOf(await handoverClientBalance(tx, h));
        if (owed > 0 && owed === body.acknowledgeDuesPaise) {
          await tx.update(handovers).set({ duesAckPaise: owed, duesAckNote: body.note, duesAckBy: req.user.id }).where(eq(handovers.id, id));
          await writeAudit(tx, { actor, ...audit, action: 'acknowledge_dues', entity: 'handovers', entityId: id, after: { duesAckPaise: owed, note: body.note } });
        }
      }
      await transition(tx, DOC_TYPE, id, 'approve', actor as Actor, body.comment, { audit });
      return view(tx, id, req.user);
    });
  });

  /**
   * Pass 10, 4.3 (research QA2): link a document filed in Documents on the handover's project as
   * its signed certificate (only once issued) or its test records (any time). Taking one off is the
   * owner's, with a reason. Both are audited.
   */
  app.put('/api/handovers/:id/papers', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = handoverPaperSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const h = await lockHandover(tx, id);
      if (!h) throw docNotFound();
      const column = PAPER_COLUMN[body.kind as HandoverPaperKind];
      const before = h[column];
      if (body.documentId === null) {
        if (req.user.role !== 'owner') throw new DomainError('FORBIDDEN', 403, ERROR_MESSAGES.PAPER_UNLINK_OWNER);
        const reason = body.reason?.trim() ?? '';
        if (reason.length < 5) throw new DomainError('PAPER_UNLINK_REASON', 422, ERROR_MESSAGES.PAPER_UNLINK_REASON);
        await tx.update(handovers).set({ [column]: null }).where(eq(handovers.id, id));
        await writeAudit(tx, { actor, ...audit, action: 'unlink_paper', entity: 'handovers', entityId: id, before: { kind: body.kind, documentId: before }, after: { kind: body.kind, documentId: null, reason } });
        return;
      }
      if (h.status === 'cancelled') throw new DomainError('NOT_EDITABLE', 409, 'A cancelled handover cannot be changed');
      if (body.kind === 'signed_certificate' && h.status !== 'posted') throw new DomainError('HANDOVER_NOT_ISSUED', 409, ERROR_MESSAGES.SIGNED_CERTIFICATE_BEFORE_ISSUE);
      const [d] = await tx.select({ id: dmsDocuments.id }).from(dmsDocuments).where(and(eq(dmsDocuments.id, body.documentId), eq(dmsDocuments.projectId, h.projectId), isNull(dmsDocuments.archivedAt)));
      if (!d) throw new DomainError('PAPER_NOT_ON_PROJECT', 422, ERROR_MESSAGES.PAPER_NOT_ON_PROJECT);
      await tx.update(handovers).set({ [column]: body.documentId }).where(eq(handovers.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'link_paper', entity: 'handovers', entityId: id, before: { kind: body.kind, documentId: before }, after: { kind: body.kind, documentId: body.documentId } });
    });
    return view(app.db, id, req.user);
  });

  /** Pass 10, 4.3: the papers of a booking's live handover, for the booking page (office roles). */
  app.get('/api/bookings/:id/handover-papers', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const h = await handoverOfBooking(app.db, id);
    if (!h) return null;
    return { handoverId: h.id, unit: h.unit, status: h.status, docNo: h.docNo, papers: await papersOf(app.db, h, req.user) };
  });

  /**
   * Pass 10, 4.5 (research QA3): the joint inspection at the end of the defect repair period, with
   * what was found. Recording it resolves the dlp_ending escalation.
   */
  app.post('/api/handovers/:id/end-inspection', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = handoverEndInspectionSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    if (body.inspectedOn > todayIst()) throw new DomainError('FUTURE_DATE', 422, ERROR_MESSAGES.DATE_IN_FUTURE);
    await app.db.transaction(async (tx) => {
      const h = await lockHandover(tx, id);
      if (!h) throw docNotFound();
      if (h.status !== 'posted') throw new DomainError('HANDOVER_NOT_ISSUED', 409, ERROR_MESSAGES.END_INSPECTION_BEFORE_ISSUE);
      await tx.update(handovers).set({ dlpEndInspectedOn: body.inspectedOn, dlpEndNote: body.note }).where(eq(handovers.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'end_inspection', entity: 'handovers', entityId: id, before: { inspectedOn: h.dlpEndInspectedOn, note: h.dlpEndNote }, after: body });
    });
    return view(app.db, id, req.user);
  });

  /** Pass 9, 4.4: the handover pack text (anyone who can read the handover; it carries no money). */
  app.get('/api/handovers/:id/pack-text', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return handoverPack(app.db, id);
  });

  workflowActionRoute(app, '/api/handovers', DOC_TYPE, view);

  /** GET /api/dlp/retention-gate?projectId=&contractorId=&asOf= → {blocked, reasons, dlpEndsOn, openTickets} (office roles). */
  app.get('/api/dlp/retention-gate', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const q = gateQuery.parse(req.query);
    const [p] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, q.projectId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
    const gate = await retentionGate(app.db, q.projectId, q.contractorId, q.asOf ?? todayIst());
    if (!q.contractorId) return gate;
    const account = await systemAccount(app.db, RETENTION_PAYABLE_ACCOUNT);
    const { held, available } = await retentionBalance(app.db, account.id, { projectId: q.projectId, partyId: q.contractorId }, gate.asOf);
    const heldPaise = Number(held);
    const availablePaise = gate.blocked ? 0 : Number(available);
    if (!Number.isSafeInteger(heldPaise) || !Number.isSafeInteger(availablePaise)) {
      throw new DomainError('AMOUNT_TOO_LARGE', 422, 'This retention balance exceeds the supported range');
    }
    return { ...gate, heldPaise, availablePaise };
  });
}
