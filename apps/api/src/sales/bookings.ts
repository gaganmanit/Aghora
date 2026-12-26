import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { assertMoneyOperator, moneyRequest, readMoneyRequest } from './bookingMoneyRequest.js';
import { MAX_FILE_BYTES } from '../files/routes.js';
import { readSignedCopy, registerSignedDownload, retainSignedCopy, signedAgreementDetails, signedCopyRequired } from './signedAgreement.js';
import { and, asc, desc, eq, getTableColumns, inArray, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  advanceAdjustSchema,
  agreementSchema,
  BOOKING_PREFIX,
  BOOKING_STAGES,
  bookingCancelSchema,
  bookingReceiptSchema, type BookingReceiptInput,
  BUYERS_MONEY_ACCOUNT,
  CLIENT_ADVANCES_ACCOUNT,
  CLIENT_DEBTORS_ACCOUNT,
  DEFAULT_SAC,
  billingModeSchema,
  demandCreateSchema,
  ERROR_MESSAGES,
  normalizeMilestone,
  rupeesInWords,
  can,
  formatINR,
  fyOf,
  gstOn,
  holdExtendSchema,
  leadConvertSchema,
  registerSaleSchema,
  SALE_PATHS,
  splitByStages,
  TDS_RECEIVABLE_ACCOUNT,
  TIER_LABEL,
  unitBookingCreateSchema,
  worksTriggerSchema,
  type BookingClient,
  type PaymentStage,
  type QuoteTier,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import { attachmentsOf, todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { createSalesInvoice } from '../bills/sales.js';
import { buyersMoneyOf } from './buyersMoney.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { salesInvoices } from '../db/schema/bills.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookingChosenOptions, bookingReceipts, bookings, bookingStages, channelPartners, commissions, leads, quotationLines, quotations, quotationStages, quotationTiers, receiptInstruments, units, worksBills as worksBillsTable } from '../db/schema/sales.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { createVoucher } from '../vouchers/service.js';
import { accrueCommission, assertCashBank, cancelCommission, makeEligible, settlement } from './commissions.js';
import { actorAndAudit, addDays, areaOut, notFound, officeOnly, type AuditInfo } from './common.js';
import { logActivity } from './leads.js';
import { nextRevision } from '../db/revision.js';
import { assertNegotiatedBooking } from './agreements.js';
import { assertDevelopment, unitPrice } from './units.js';
import { bookingExtrasOf } from './extras.js';
import { datesOf, watchedCompletionSql } from './bookingDates.js';
import { applyCreditsToStage, bookingCreditsOf, creditsForLastDemand } from './credits.js';
import { assertNotBeforeErp, beforeErpOf } from './beforeErp.js';
import { createJobLines, isWorksBooking, notWorks } from '../works/jobLines.js';
import { worksBillsOf } from '../works/bills.js';
import { activeSupervisor, nextFreeProjectCode } from './projectCode.js';
import { userProjects } from '../db/schema/identity.js';
import { billedByMeasurement, billingModeLock, billingModeLocked, billingOf, evidenceFor, isAdvanceStage, triggerForStageName } from '../works/stages.js';
import { signedNoDemand, worksAccountSigned } from '../works/signedAccount.js';

const idParams = z.object({ id: z.string().uuid() });
const stageParams = z.object({ id: z.string().uuid(), stageId: z.string().uuid() });
const listQuery = z.object({ stage: z.enum(BOOKING_STAGES).optional(), kind: z.enum(SALE_PATHS).optional(), projectId: z.string().uuid().optional() });

/** The client party of a booking: an existing active client, or a new one created here. */
async function resolveClient(tx: Tx, client: BookingClient, actor: Actor, audit: AuditInfo): Promise<string> {
  if ('partyId' in client) {
    const [p] = await tx.select().from(parties).where(eq(parties.id, client.partyId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown client');
    if (p.type !== 'client') throw new DomainError('BAD_PARTY', 422, `${p.name} is not a client`);
    if (!p.active) throw new DomainError('BAD_PARTY', 422, `${p.name} is inactive`);
    return p.id;
  }
  const stateCode = client.stateCode ?? client.gstin?.slice(0, 2) ?? null;
  if (client.gstin && client.stateCode && client.gstin.slice(0, 2) !== client.stateCode) {
    throw new DomainError('VALIDATION', 422, 'GSTIN state does not match state code');
  }
  const [row] = await tx
    .insert(parties)
    .values({ type: 'client', name: client.name, phone: client.phone ?? null, pan: client.pan ?? null, gstin: client.gstin ?? null, stateCode, address: client.address ?? null })
    .returning({ id: parties.id });
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'parties', entityId: row!.id, after: { type: 'client', ...client } });
  return row!.id;
}

async function assertPartner(db: DbOrTx, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const [p] = await db.select({ active: channelPartners.active, status: channelPartners.status }).from(channelPartners).where(eq(channelPartners.id, id));
  if (!p || p.status === 'cancelled') throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown channel partner');
  if (!p.active) throw new DomainError('PARTNER_INACTIVE', 422, 'The channel partner is inactive');
}

interface NewBooking {
  kind: 'turnkey' | 'unit';
  projectId: string;
  unitId?: string | null;
  clientPartyId: string;
  leadId?: string | null;
  quotationId?: string | null;
  tier?: QuoteTier | null;
  channelPartnerId?: string | null;
  bookingDate: string;
  holdUntil?: string | null;
  agreementDate?: string | null;
  agreementValuePaise: number;
  gstBps: number;
  tokenAmountPaise?: number | null;
  stages: readonly PaymentStage[];
  notes?: string | null;
}

/**
 * Writes a booking: BK number, payment schedule (each stage's share of the agreement value,
 * the last taking the rounding), the unit held or booked, the partner's commission accrued,
 * and the lead marked won.
 */
/** Pass 13, 2.7: a land-sale project's bookings carry no GST (CA to confirm): 422 LAND_SALE_NO_GST. */
async function assertSchemeGst(tx: DbOrTx, projectId: string, gstBps: number): Promise<'land_sale' | string | null> {
  const [p] = await tx.select({ gstScheme: projects.gstScheme }).from(projects).where(eq(projects.id, projectId));
  if (p?.gstScheme === 'land_sale' && gstBps > 0) throw new DomainError('LAND_SALE_NO_GST', 422, ERROR_MESSAGES.LAND_SALE_NO_GST);
  return p?.gstScheme ?? null;
}

async function insertBooking(tx: Tx, b: NewBooking, actor: Actor, audit: AuditInfo): Promise<string> {
  await assertSchemeGst(tx, b.projectId, b.gstBps);
  const booked = !!b.agreementDate;
  const bookingNo = await nextNumber(tx, BOOKING_PREFIX, fyOf(b.bookingDate));
  const [row] = await tx
    .insert(bookings)
    .values({
      bookingNo,
      kind: b.kind,
      projectId: b.projectId,
      unitId: b.unitId ?? null,
      clientPartyId: b.clientPartyId,
      leadId: b.leadId ?? null,
      quotationId: b.quotationId ?? null,
      tier: b.tier ?? null,
      channelPartnerId: b.channelPartnerId ?? null,
      stage: booked ? 'booked' : 'pre_booking',
      bookingDate: b.bookingDate,
      holdUntil: booked ? null : (b.holdUntil ?? null),
      agreementDate: b.agreementDate ?? null,
      agreementValuePaise: b.agreementValuePaise,
      gstBps: b.gstBps,
      tokenAmountPaise: b.tokenAmountPaise ?? null,
      notes: b.notes ?? null,
      createdBy: actor.id,
    })
    .returning({ id: bookings.id });
  const id = row!.id;
  const parts = splitByStages(b.agreementValuePaise, b.stages);
  await tx.insert(bookingStages).values(b.stages.map((s, i) => ({ bookingId: id, lineNo: i + 1, name: s.name, bps: s.bps, amountPaise: parts[i]! })));
  if (b.unitId) await tx.update(units).set({ status: booked ? 'booked' : 'held', bookingId: id, updatedAt: new Date() }).where(eq(units.id, b.unitId));
  if (b.channelPartnerId) await accrueCommission(tx, { id, channelPartnerId: b.channelPartnerId, agreementValuePaise: b.agreementValuePaise, eligible: booked });
  if (b.leadId) {
    const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, b.leadId)).for('update');
    if (lead && lead.stage !== 'won') {
      await tx.update(leads).set({ stage: 'won', lostReason: null, stageChangedAt: new Date(), updatedAt: nextRevision(leads.updatedAt) }).where(eq(leads.id, b.leadId));
    }
    await logActivity(tx, b.leadId, 'booking', `${booked ? 'Booked' : 'Pre-booked'}: ${bookingNo}`, actor.id, { type: 'booking', id });
  }
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'bookings', entityId: id, after: { bookingNo, ...b } });
  return id;
}

/** Pass 12, 2.1: a works stage may also be done by the booking, attendance, a verified measurement or a daily report. */
export type SiteDone = { source: 'milestone' | 'inspection' | 'booking' | 'attendance' | 'measurement' | 'report'; date: string } | null;

/** A booking stage as site evidence sees it: its name, and the milestones it is linked to (Pass 9, 2.3). */
export interface EvidenceStage {
  name: string;
  siteMilestones?: string[] | null;
}

/**
 * When the site recorded each stage of a project as done (Pass 7, 2.5): achieved work-order
 * milestones and posted passing inspections, by normalised name; the earliest record of a name
 * wins. A stage linked to milestones (Pass 9, 2.3) is done when all of them are, on the latest
 * of their dates; an unlinked stage is matched by its own name, as before.
 */
export async function siteEvidence(db: DbOrTx, projectId: string): Promise<(stage: EvidenceStage | string) => SiteDone> {
  const rows = await db.execute<{ key: string; source: 'milestone' | 'inspection'; date: string }>(sql`
    select m.name as key, 'milestone' as source, min(m.achieved_on)::text as date
    from work_order_milestones m join work_orders wo on wo.id = m.work_order_id
    where wo.project_id = ${projectId} and wo.status <> 'cancelled' and m.status = 'achieved'
    group by 1
    union all
    select q.milestone_key, 'inspection', min(q.inspection_date)::text
    from qa_inspections q
    where q.project_id = ${projectId} and q.status = 'posted' and q.result = 'pass' and q.milestone_key is not null
    group by 1`);
  const best = new Map<string, NonNullable<SiteDone>>();
  for (const r of rows.rows) {
    const key = normalizeMilestone(r.key);
    const seen = best.get(key);
    if (!seen || r.date < seen.date) best.set(key, { source: r.source, date: r.date });
  }
  return (stage) => {
    const s = typeof stage === 'string' ? { name: stage } : stage;
    if (!s.siteMilestones?.length) return best.get(normalizeMilestone(s.name)) ?? null;
    let latest: NonNullable<SiteDone> | null = null;
    for (const m of s.siteMilestones) {
      const done = best.get(normalizeMilestone(m));
      if (!done) return null;
      if (!latest || done.date > latest.date) latest = done;
    }
    return latest;
  };
}

const moneySum = (expr: SQL) => sql<number>`coalesce(${expr}, 0)::bigint`.mapWith(Number);

/** Pass 11, 2.3: a sum over the booking's rows before the ERP in a posted opening (zero when none). */
const beforeErpSum = (key: 'demandedPaise' | 'receivedPaise', where: string) => sql`coalesce((select sum((obr.ref->>${key})::bigint) from opening_balance_rows obr
  join opening_balances ob on ob.id = obr.opening_id
  where ob.status = 'posted' and obr.section = 'client_stages' and obr.ref->>'bookingId' = "bookings"."id"::text and ${sql.raw(where)}), 0)`;

/** Bookings with client, project, unit, partner, and what is demanded (posted invoices) and received (posted receipts). */
export async function listBookings(db: DbOrTx, f: z.infer<typeof listQuery>) {
  return db
    .select({
      id: bookings.id,
      bookingNo: bookings.bookingNo,
      kind: bookings.kind,
      stage: bookings.stage,
      projectId: bookings.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      unitId: bookings.unitId,
      unitNo: units.unitNo,
      unitType: units.unitType,
      tier: bookings.tier,
      clientPartyId: bookings.clientPartyId,
      clientName: parties.name,
      clientPhone: parties.phone,
      channelPartnerName: channelPartners.name,
      bookingDate: bookings.bookingDate,
      holdUntil: bookings.holdUntil,
      agreementDate: bookings.agreementDate,
      agreementValuePaise: bookings.agreementValuePaise,
      gstBps: bookings.gstBps,
      registeredOn: bookings.registeredOn,
      /** Pass 10, 2.1: the revised completion date, or else the agreement's. */
      watchedCompletionOn: sql<string | null>`(select ${watchedCompletionSql} from bookings b where b.id = "bookings"."id")`,
      /** Review M-12: 'works' for a trade works booking, so the list names it as the booking page does. */
      quotationKind: sql<'turnkey' | 'works' | null>`(select q.kind from quotations q where q.id = "bookings"."quotation_id")`,
      /** Pass 12, 4.8: a trade works booking (its phone card says "Trade works", not "Turnkey"). */
      works: sql<boolean>`coalesce((select q.kind = 'works' from quotations q where q.id = "bookings"."quotation_id"), false)`,
      demandedPaise: moneySum(sql`(select sum(si.total_paise) from sales_invoices si where si.status = 'posted' and si.id in (
        select s.sales_invoice_id from booking_stages s where s.booking_id = "bookings"."id"
        union all select e.sales_invoice_id from booking_extras e where e.booking_id = "bookings"."id"
        union all select wb.sales_invoice_id from works_bills wb where wb.booking_id = "bookings"."id"))
        + ${beforeErpSum('demandedPaise', "obr.ref->>'kind' = 'stage'")}`),
      receivedPaise: moneySum(sql`(select sum(r.amount_paise) from booking_receipts r join vouchers v on v.id = r.voucher_id where r.booking_id = "bookings"."id" and r.kind in ('token', 'payment') and v.status = 'posted')
        + ${beforeErpSum('receivedPaise', 'true')}`),
      createdAt: bookings.createdAt,
    })
    .from(bookings)
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .leftJoin(units, eq(units.id, bookings.unitId))
    .leftJoin(channelPartners, eq(channelPartners.id, bookings.channelPartnerId))
    .where(and(f.stage ? eq(bookings.stage, f.stage) : undefined, f.kind ? eq(bookings.kind, f.kind) : undefined, f.projectId ? eq(bookings.projectId, f.projectId) : undefined))
    .orderBy(desc(bookings.bookingDate), desc(bookings.createdAt));
}

/** A booking with client, project, unit, schedule (with each demand's invoice), receipts, commission and the money position. */
export async function getBooking(db: DbOrTx, id: string) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, id));
  if (!b) throw notFound('Booking');
  const [client] = await db
    .select({ id: parties.id, name: parties.name, phone: parties.phone, address: parties.address, gstin: parties.gstin, pan: parties.pan, stateCode: parties.stateCode })
    .from(parties)
    .where(eq(parties.id, b.clientPartyId));
  const [project] = await db.select({ id: projects.id, code: projects.code, name: projects.name, type: projects.type, siteAddress: projects.siteAddress, stateCode: projects.stateCode, reraAccountId: projects.reraAccountId, gstScheme: projects.gstScheme }).from(projects).where(eq(projects.id, b.projectId));
  const [unit] = b.unitId ? await db.select().from(units).where(eq(units.id, b.unitId)) : [];
  const [lead] = b.leadId ? await db.select({ id: leads.id, leadNo: leads.leadNo, name: leads.name }).from(leads).where(eq(leads.id, b.leadId)) : [];
  const [quote] = b.quotationId ? await db.select({ id: quotations.id, docNo: quotations.docNo, version: quotations.version, builtUpSqft: quotations.builtUpSqft, kind: quotations.kind }).from(quotations).where(eq(quotations.id, b.quotationId)) : [];
  const [partner] = b.channelPartnerId ? await db.select({ id: channelPartners.id, name: channelPartners.name, firmName: channelPartners.firmName, phone: channelPartners.phone }).from(channelPartners).where(eq(channelPartners.id, b.channelPartnerId)) : [];
  const stages = await db
    .select({
      id: bookingStages.id,
      lineNo: bookingStages.lineNo,
      name: bookingStages.name,
      bps: bookingStages.bps,
      amountPaise: bookingStages.amountPaise,
      dueDate: bookingStages.dueDate,
      siteMilestones: bookingStages.siteMilestones,
      worksTrigger: bookingStages.worksTrigger,
      demandedAt: bookingStages.demandedAt,
      invoiceId: bookingStages.salesInvoiceId,
      invoiceNo: salesInvoices.docNo,
      invoiceStatus: salesInvoices.status,
      invoiceDate: salesInvoices.invoiceDate,
      invoiceTotalPaise: salesInvoices.totalPaise,
    })
    .from(bookingStages)
    .leftJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
    .where(eq(bookingStages.bookingId, id))
    .orderBy(asc(bookingStages.lineNo));
  const receipts = await db
    .select({ id: bookingReceipts.id, kind: bookingReceipts.kind, amountPaise: bookingReceipts.amountPaise, tdsPaise: bookingReceipts.tdsPaise, tdsSection: bookingReceipts.tdsSection, instrumentRef: vouchers.instrumentRef, voucherId: vouchers.id, voucherNo: vouchers.docNo, voucherStatus: vouchers.status, voucherType: vouchers.type, date: vouchers.date, narration: vouchers.narration, createdAt: bookingReceipts.createdAt })
    .from(bookingReceipts)
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(eq(bookingReceipts.bookingId, id))
    .orderBy(asc(vouchers.date), asc(bookingReceipts.createdAt));
  const [commission] = await db.select({ ...getTableColumns(commissions), ...settlement }).from(commissions)
    .leftJoin(vouchers, eq(vouchers.id, commissions.voucherId))
    .where(eq(commissions.bookingId, id));

  const posted = (kind: string) => receipts.filter((r) => r.kind === kind && r.voucherStatus === 'posted').reduce((s, r) => s + r.amountPaise, 0);
  // Pass 8, 2.1: an agreed extra's posted demand is due from the client like a stage's.
  const { extras, extrasAgreedPaise } = await bookingExtrasOf(db, id);
  // Pass 11, 2.3: stages demanded before the ERP and money received with no demand, once the opening posts.
  const before = await beforeErpOf(db, id);
  // Pass 12, 2.2: a works booking's running and final bills are demands too.
  const worksBills = quote?.kind === 'works' ? await worksBillsOf(db, id) : [];
  const demandedPaise = [...stages, ...extras, ...worksBills].filter((s) => s.invoiceStatus === 'posted').reduce((s, x) => s + (x.invoiceTotalPaise ?? 0), 0) + before.demandedPaise;
  const receivedPaise = posted('payment') + before.receivedPaise;
  const tokenPaise = posted('token') + before.advancePaise;
  const adjustedPaise = posted('advance_adjustment');
  const gst = gstOn(b.agreementValuePaise, b.gstBps);
  // Pass 10, 2.2: agreed credits lower the contract; posted credit notes lower what is due.
  const { credits, creditsAgreedPaise, creditsWaitingPaise, creditedPaise } = await bookingCreditsOf(db, id);
  // Pass 12, 2.1: a works booking's stages are done by their triggers.
  const doneOnSite = await evidenceFor(db, b);
  const works = quote?.kind === 'works';
  const stageRows = stages.map((s) => {
    const live = s.invoiceId && s.invoiceStatus !== 'cancelled';
    const beforeErp = before.stages.get(s.id);
    const g = gstOn(s.amountPaise, b.gstBps);
    return {
      ...s,
      gstPaise: g.gstPaise,
      /** When the site recorded this stage as done, if it has (Pass 7, 2.5). */
      siteDone: doneOnSite(s),
      /** pending: not demanded; demanded: invoice in approval; invoiced: invoice posted; before_erp: demanded before the ERP (Pass 11, 2.3). */
      state: (beforeErp ? 'before_erp' : !live ? 'pending' : s.invoiceStatus === 'posted' ? 'invoiced' : 'demanded') as 'pending' | 'demanded' | 'invoiced' | 'before_erp',
      /** Pass 11, 2.3: "Received before the ERP: {doc no}, {date}"; counted once the opening posts. */
      beforeErp: beforeErp ? { docNo: beforeErp.docNo, date: beforeErp.date, demandedPaise: beforeErp.demandedPaise, receivedPaise: beforeErp.receivedPaise, openingNo: beforeErp.openingNo, posted: beforeErp.posted } : null,
    };
  });
  const signed = b.kind === 'turnkey' && b.quotationId ? await signedAgreementDetails(db, b.id, b.quotationId) : null;
  return {
    ...b,
    ...(signed ?? {}),
    /** Pass 10, 2.1: promised (from the agreement), revised and actual dates. */
    dates: await datesOf(db, b, signed?.agreementRevision ?? 0),
    /** Pass 12, 2.1: how a works booking is billed and whether that may change now; null for any other booking. */
    billing: works ? await billingOf(db, b) : null,
    client: client!,
    project: project!,
    unit: unit ? { ...unit, areaSqft: areaOut(unit.areaSqft)!, carpetAreaSqft: areaOut(unit.carpetAreaSqft), listPricePaise: unitPrice(unit) } : null,
    lead: lead ?? null,
    /** Pass 9, 2.2: the lead's site-visit photos and files, read (not copied) from the lead. */
    leadAttachments: lead ? await attachmentsOf(db, 'lead', lead.id) : [],
    quotation: quote ? { ...quote, builtUpSqft: areaOut(quote.builtUpSqft)! } : null,
    channelPartner: partner ?? null,
    stages: stageRows,
    extras,
    extrasAgreedPaise,
    /** Pass 12, 2.2: running and final bills of a works booking, newest first. */
    worksBills,
    /** Pass 10, 2.2: agreed credits and how each stands. */
    credits,
    receipts,
    /** Pass 11, 2.3: money received before the ERP with no demand (a token), as advance once the opening posts. */
    beforeErp: before.advances.map((a) => ({ kind: a.kind, docNo: a.docNo, date: a.date, receivedPaise: a.receivedPaise, openingNo: a.openingNo, posted: a.posted })),
    /** Pass 13, 2.7: the GST rate on an agreed extra: a land-sale project's development charges have their own (CA to confirm). */
    extraGstBps: project!.gstScheme === 'land_sale' ? await getSetting<number>(db, 'sales.land_extra_gst_bps') : b.gstBps,
    commission: commission ?? null,
    /** Codes the booking page explains. COMMISSION_ALREADY_PAID: paid, then the last signed copy was withdrawn. */
    warnings: b.stage === 'pre_booking' && commission?.status === 'paid' ? ['COMMISSION_ALREADY_PAID' as const] : [],
    money: {
      agreementValuePaise: b.agreementValuePaise,
      gstPaise: gst.gstPaise,
      /** Less agreed credits with their GST (Pass 10, 2.2). */
      contractTotalPaise: b.agreementValuePaise + gst.gstPaise - creditsAgreedPaise - gstOn(creditsAgreedPaise, b.gstBps).gstPaise,
      demandedPaise,
      receivedPaise,
      advanceHeldPaise: tokenPaise - adjustedPaise,
      adjustedPaise,
      /** Demanded and not yet received, adjusted or credited (Pass 10, 2.2: posted credit notes). */
      outstandingPaise: demandedPaise - receivedPaise - adjustedPaise - creditedPaise,
      /** Pass 10, 2.2: agreed credits before GST; of them, those not yet taken off a demand or credited. */
      creditsAgreedPaise,
      creditsWaitingPaise,
      /** Pass 10, 2.2: posted credit notes on the booking's demands, with GST. */
      creditedPaise,
      /** Everything received so far, token included (and money received before the ERP, Pass 11, 2.3). */
      collectedPaise: receivedPaise + tokenPaise,
    },
    /** Pass 13, 2.8: the buyer's money for stamp duty and registry, outside the price: agreed, received, paid out, held. */
    buyersMoney: await buyersMoneyOf(db, b.id),
  };
}
export type BookingDetail = Awaited<ReturnType<typeof getBooking>>;

/**
 * Pass 8, 2.3: a posted receipt as the client's receipt prints it: the RV number, the amount in
 * figures and words, the cheque or UTR number, cash or bank, the TDS the client deducted, and the
 * stage it was received against (the latest stage demanded by the receipt date, when the client's
 * earlier money on this booking has not covered every demand; null otherwise). A receipt whose
 * voucher is not posted is never printed (RECEIPT_NOT_POSTED); an advance adjustment is no receipt.
 */
/**
 * Token (to client advances, 2160) or stage payment (to the client's debtor ledger, 1130): a draft
 * receipt voucher and its booking_receipts row. Pass 13, 2.5: a cheque's deposit comes here too.
 */
export async function createBookingReceipt(tx: Tx, id: string, body: BookingReceiptInput, actor: Actor, audit: AuditInfo): Promise<{ voucherId: string } | { voucherId: string; replayed: true }> {
  const b = await lockBooking(tx, id);
  const { fields, previous } = await moneyRequest(tx, id, actor.id, body);
  if (previous) return previous;
  if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
  await assertCashBank(tx, body.cashBankAccountId);
  // TDS the client deducted: bank gets the net, 1180 the TDS, the client is credited in full (Pass 7, 2.6).
  const tdsPaise = body.tdsPaise ?? 0;
  if (tdsPaise >= body.amountPaise) throw new DomainError('TDS_TOO_HIGH', 422, ERROR_MESSAGES.TDS_TOO_HIGH);
  if (tdsPaise > 0 && !body.tdsSection) throw new DomainError('TDS_SECTION_REQUIRED', 422, ERROR_MESSAGES.TDS_SECTION_REQUIRED);
  const tdsSection = tdsPaise > 0 ? body.tdsSection! : null;
  // Pass 13, 2.8: the buyer's money for stamp duty or registry goes to 2190, in full, never to the price.
  if (body.kind === 'pass_through' && tdsPaise > 0) throw new DomainError('PASS_THROUGH_NO_TDS', 422, ERROR_MESSAGES.PASS_THROUGH_NO_TDS);
  const [client] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, b.clientPartyId));
  const credit = await systemAccount(tx, body.kind === 'token' ? CLIENT_ADVANCES_ACCOUNT : body.kind === 'pass_through' ? BUYERS_MONEY_ACCOUNT : CLIENT_DEBTORS_ACCOUNT);
  const v = await createVoucher(
    tx,
    {
      type: 'receipt',
      date: body.date,
      instrumentRef: body.instrumentRef ?? null,
      narration: body.narration ?? `${body.kind === 'token' ? 'Token / booking amount' : body.kind === 'pass_through' ? 'Money for stamp duty and registry (paid on the buyer\'s behalf)' : 'Stage payment'} from ${client!.name} for ${b.bookingNo}`,
      projectId: b.projectId,
      lines: [
        { accountId: body.cashBankAccountId, debitPaise: body.amountPaise - tdsPaise },
        ...(tdsPaise > 0 ? [{ accountId: (await systemAccount(tx, TDS_RECEIVABLE_ACCOUNT)).id, partyId: b.clientPartyId, projectId: b.projectId, debitPaise: tdsPaise }] : []),
        { accountId: credit.id, partyId: b.clientPartyId, projectId: b.projectId, creditPaise: body.amountPaise },
      ],
    },
    actor,
    audit,
  );
  await tx.insert(bookingReceipts).values({ ...fields, bookingId: id, voucherId: v.id, kind: body.kind, amountPaise: body.amountPaise, tdsPaise, tdsSection, createdBy: actor.id });
  return { voucherId: v.id };
}

export async function clientReceipt(db: DbOrTx, bookingId: string, receiptId: string) {
  const [r] = await db
    .select({ kind: bookingReceipts.kind, amountPaise: bookingReceipts.amountPaise, tdsPaise: bookingReceipts.tdsPaise, tdsSection: bookingReceipts.tdsSection, createdAt: bookingReceipts.createdAt, voucherId: vouchers.id, rvNo: vouchers.docNo, status: vouchers.status, date: vouchers.date, instrumentRef: vouchers.instrumentRef })
    .from(bookingReceipts)
    .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
    .where(and(eq(bookingReceipts.id, receiptId), eq(bookingReceipts.bookingId, bookingId)));
  if (!r || r.kind === 'advance_adjustment') throw notFound('Receipt');
  // Pass 13, 2.5: a receipt reversed because its cheque came back still prints, saying so.
  const [returned] = await db
    .select({ returnedOn: receiptInstruments.returnedOn })
    .from(receiptInstruments)
    .where(and(eq(receiptInstruments.voucherId, r.voucherId), eq(receiptInstruments.status, 'returned'), isNotNull(receiptInstruments.reversalEntryId)));
  if (r.status !== 'posted' && !(r.status === 'cancelled' && returned)) throw new DomainError('RECEIPT_NOT_POSTED', 409, ERROR_MESSAGES.RECEIPT_NOT_POSTED);
  const b = await getBooking(db, bookingId);
  // The cash or bank line is the voucher's debit that is not TDS: a ledger under 1120 is a bank.
  const [into] = await db.execute<{ parent: string | null }>(sql`
    select p.system_key as parent from voucher_lines l join accounts a on a.id = l.account_id left join accounts p on p.id = a.parent_id
    where l.voucher_id = ${r.voucherId} and a.is_cash_bank and l.debit_paise > 0 limit 1`).then((x) => x.rows);
  const paidBefore = b.receipts
    .filter((x) => x.voucherStatus === 'posted' && (x.kind === 'payment' || x.kind === 'advance_adjustment') && (x.date < r.date || (x.date === r.date && x.createdAt < r.createdAt)))
    .reduce((s, x) => s + x.amountPaise, 0);
  const demanded = b.stages.filter((s) => s.invoiceStatus === 'posted' && s.invoiceDate && s.invoiceDate <= r.date).sort((x, y) => x.invoiceDate!.localeCompare(y.invoiceDate!) || x.lineNo - y.lineNo);
  const demandedPaise = demanded.reduce((s, x) => s + (x.invoiceTotalPaise ?? 0), 0);
  return {
    rvNo: r.rvNo!,
    date: r.date,
    client: { name: b.client.name, address: b.client.address, phone: b.client.phone },
    bookingNo: b.bookingNo,
    projectName: b.project.name,
    unitOrSite: b.unit ? `Unit ${b.unit.unitNo}` : b.project.siteAddress,
    amountPaise: r.amountPaise,
    amountInWords: rupeesInWords(r.amountPaise),
    instrumentRef: r.instrumentRef,
    cashOrBank: into?.parent === '1120' ? ('bank' as const) : ('cash' as const),
    tdsPaise: r.tdsPaise,
    tdsSection: r.tdsSection,
    stageName: r.kind === 'payment' && paidBefore < demandedPaise ? demanded.at(-1)!.name : null,
    chequeReturnedOn: returned?.returnedOn ?? null,
    /** Pass 13, 2.8: money received to pay stamp duty or registry for the buyer, not part of the price. */
    passThrough: r.kind === 'pass_through',
  };
}

/**
 * Who may execute the agreement of a booking at its value (the step that fixes the contract
 * and makes the partner's commission eligible): an owner or manager (bookings.approve,
 * AGREEMENT_NEEDS_APPROVER otherwise). A turnkey contract at a value other than the accepted
 * quotation tier's needs the owner (that discount was never approved); a unit sold below its
 * list price needs the owner beyond setting `sales.manager_discount_limit_bps`, and a GST rate
 * other than `sales.unit_gst_bps` needs the owner (OWNER_APPROVAL_REQUIRED).
 */
async function assertAgreementApproval(
  tx: Tx,
  b: { id?: string; kind: string; projectId: string | null; quotationId: string | null; tier: string | null; unitId: string | null; agreementValuePaise: number; gstBps: number; optionsPaise?: number },
  actor: Actor,
): Promise<void> {
  if (!can(actor.role, 'bookings.approve')) {
    throw new DomainError('AGREEMENT_NEEDS_APPROVER', 403, 'An owner or manager executes the agreement; save it as a pre-booking for them');
  }
  // Pass 13, 2.7: no one executes a land sale with GST (the scheme may have changed since the pre-booking).
  const scheme = b.projectId ? await assertSchemeGst(tx, b.projectId, b.gstBps) : null;
  if (actor.role === 'owner') return;
  const ownerNeeded = (why: string) => new DomainError('OWNER_APPROVAL_REQUIRED', 403, `${why}: the owner executes this agreement`);
  if (b.kind === 'turnkey' && b.quotationId && b.tier) {
    const [t] = await tx.select({ taxablePaise: quotationTiers.taxablePaise }).from(quotationTiers).where(and(eq(quotationTiers.quotationId, b.quotationId), eq(quotationTiers.tier, b.tier as QuoteTier)));
    if (t && t.taxablePaise !== b.agreementValuePaise) {
      throw ownerNeeded(`The contract value ${formatINR(b.agreementValuePaise)} differs from the accepted quotation (${formatINR(t.taxablePaise)})`);
    }
  } else if (b.kind === 'turnkey' && b.quotationId) {
    // Pass 11, 2b.6: a works booking is compared with the works total before GST.
    const [q] = await tx.select({ taxablePaise: quotations.worksTaxablePaise }).from(quotations).where(eq(quotations.id, b.quotationId));
    // Pass 13, 2.1: plus the options the client took at booking.
    const options = b.optionsPaise ?? (b.id ? await chosenOptionsPaise(tx, b.id) : 0);
    if (q?.taxablePaise != null && q.taxablePaise + options !== b.agreementValuePaise) {
      throw ownerNeeded(`The contract value ${formatINR(b.agreementValuePaise)} differs from the accepted quotation (${formatINR(q.taxablePaise + options)})`);
    }
  }
  if (b.unitId) {
    const [unit] = await tx.select().from(units).where(eq(units.id, b.unitId));
    const list = unitPrice(unit!);
    const limitBps = await getSetting<number>(tx, 'sales.manager_discount_limit_bps');
    if (b.agreementValuePaise < list && (list - b.agreementValuePaise) * 10_000 > list * limitBps) {
      throw ownerNeeded(`${formatINR(list - b.agreementValuePaise)} below the list price of ${formatINR(list)} is more than a manager's ${limitBps / 100}% limit`);
    }
    // Pass 13, 2.7: a plot on a land-sale project is sold without GST; other units at the unit rate, as before.
    const unitGst = scheme === 'land_sale' ? 0 : await getSetting<number>(tx, 'sales.unit_gst_bps');
    if (b.gstBps !== unitGst) throw ownerNeeded(`GST at ${b.gstBps / 100}% instead of ${unitGst / 100}%`);
  }
}

/**
 * Pass 13, 2.1: the optional lines of quotation `quotationId` named at booking, with their amount
 * before GST. A line that is not an optional line of this quotation is 422 OPTION_NOT_ON_QUOTATION.
 */
async function chosenOptions(tx: Tx, quotationId: string, ids: readonly string[]): Promise<{ ids: string[]; paise: number }> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { ids: [], paise: 0 };
  const rows = await tx
    .select({ id: quotationLines.id, amountPaise: quotationLines.amountPaise })
    .from(quotationLines)
    .where(and(eq(quotationLines.quotationId, quotationId), eq(quotationLines.optional, true), inArray(quotationLines.id, unique)));
  if (rows.length !== unique.length) throw new DomainError('OPTION_NOT_ON_QUOTATION', 422, ERROR_MESSAGES.OPTION_NOT_ON_QUOTATION);
  return { ids: unique, paise: rows.reduce((s, r) => s + r.amountPaise, 0) };
}

/** Pass 13, 2.1: the options a booking took, before GST (0 for none). */
export async function chosenOptionsPaise(db: DbOrTx, bookingId: string): Promise<number> {
  const [r] = await db
    .select({ paise: sql<number>`coalesce(sum(${quotationLines.amountPaise}), 0)`.mapWith(Number) })
    .from(bookingChosenOptions)
    .innerJoin(quotationLines, eq(quotationLines.id, bookingChosenOptions.quotationLineId))
    .where(eq(bookingChosenOptions.bookingId, bookingId));
  return r?.paise ?? 0;
}

/** The booking row, locked FOR UPDATE until the transaction ends (Pass 12, 2.2: running bills take it too). */
export async function lockBooking(tx: Tx, id: string) {
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
  if (!b) throw notFound('Booking');
  return b;
}

/**
 * Bookings (turnkey contracts and unit sales): bookings.manage creates pre-bookings and
 * converts won leads; an owner or manager executes the agreement, cancels or registers the
 * sale; receipts become draft receipt vouchers (vouchers.create) and stage demands become
 * draft sales invoices (bills.create), so money moves only through the existing workflows.
 */
export async function bookingRoutes(app: FastifyInstance): Promise<void> {
  await app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES + 1, files: 2, fields: 16, fieldSize: 1000 } });
  registerSignedDownload(app, (id) => getBooking(app.db, id));
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('bookings.manage')];
  const approvers = [app.authenticate, requirePermission('bookings.approve')];

  app.get('/api/bookings', { preHandler: readers }, async (req) => listBookings(app.db, listQuery.parse(req.query)));
  app.get('/api/bookings/:id', { preHandler: readers }, async (req) => getBooking(app.db, idParams.parse(req.params).id));
  app.get('/api/bookings/:id/receipts/:receiptId', { preHandler: readers }, async (req) => {
    const { id, receiptId } = z.object({ id: z.string().uuid(), receiptId: z.string().uuid() }).parse(req.params);
    return clientReceipt(app.db, id, receiptId);
  });

  /** Pre-book a unit: token / EOI, unit held until `holdUntil` (default: setting `sales.hold_days`). */
  app.post('/api/bookings', { preHandler: writers }, async (req, reply) => {
    const body = unitBookingCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const id = await app.db.transaction(async (tx) => {
      const [unit] = await tx.select().from(units).where(eq(units.id, body.unitId)).for('update');
      if (!unit) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown unit');
      if (unit.status !== 'available') throw new DomainError('UNIT_NOT_AVAILABLE', 409, `Unit ${unit.unitNo} is ${unit.status}`);
      if (unit.share === 'landowner') throw new DomainError('UNIT_LANDOWNER_SHARE', 409, ERROR_MESSAGES.UNIT_LANDOWNER_SHARE);
      await assertDevelopment(tx, unit.projectId);
      // Pass 11, 2.5: units are booked only once the project has a RERA number or a recorded exemption.
      const [reg] = await tx.select({ reraNo: projects.reraNo, exempt: projects.reraExemptReason }).from(projects).where(eq(projects.id, unit.projectId));
      if (!reg?.reraNo && !reg?.exempt) throw new DomainError('RERA_REGISTRATION_MISSING', 422, ERROR_MESSAGES.RERA_REGISTRATION_MISSING);
      await assertPartner(tx, body.channelPartnerId);
      if (body.leadId) {
        const [lead] = await tx.select({ stage: leads.stage }).from(leads).where(eq(leads.id, body.leadId));
        if (!lead) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown lead');
        if (lead.stage === 'lost') throw new DomainError('LEAD_CLOSED', 409, 'The lead is lost; reopen it first');
      }
      const holdDays = await getSetting<number>(tx, 'sales.hold_days');
      const clientPartyId = await resolveClient(tx, body.client, actor, audit);
      return insertBooking(
        tx,
        { ...body, kind: 'unit', projectId: unit.projectId, clientPartyId, holdUntil: body.holdUntil ?? addDays(body.bookingDate, holdDays) },
        actor,
        audit,
      );
    });
    return reply.status(201).send(await getBooking(app.db, id));
  });

  /** A won turnkey lead: client + project + booking from the accepted quotation's tier and schedule. */
  app.post('/api/leads/:id/convert', { preHandler: writers }, async (req, reply) => {
    const { id: leadId } = idParams.parse(req.params);
    const body = leadConvertSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    // Pass 12, 2.6: assigning people is the owner's permission (users.manage).
    if (body.supervisorUserId && !can(req.user.role, 'users.manage')) throw new DomainError('FORBIDDEN', 403, 'Only the owner assigns a supervisor. Leave it empty and ask the owner.');
    const id = await app.db.transaction(async (tx) => {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update');
      if (!lead) throw notFound('Lead');
      if (lead.path !== 'turnkey') throw new DomainError('LEAD_NOT_TURNKEY', 422, 'Book a unit for a unit lead');
      if (lead.stage === 'lost') throw new DomainError('LEAD_CLOSED', 409, 'The lead is lost; reopen it first');
      const [q] = await tx.select().from(quotations).where(eq(quotations.id, body.quotationId)).for('update');
      if (!q || q.leadId !== leadId) throw new DomainError('UNKNOWN_REFERENCE', 422, 'The quotation is not this lead’s');
      // Pass 11, 2b.6: a works quotation converts with no tier; a turnkey one in its accepted tier.
      const works = q.kind === 'works';
      if (works && body.tier) throw new DomainError('QUOTE_WORKS_NO_TIER', 422, ERROR_MESSAGES.QUOTE_WORKS_NO_TIER);
      if (!works && !body.tier) throw new DomainError('QUOTE_TIER_REQUIRED', 422, ERROR_MESSAGES.QUOTE_TIER_REQUIRED);
      if (q.status !== 'posted' || q.outcome !== 'accepted' || q.acceptedTier !== (body.tier ?? null)) {
        throw new DomainError('QUOTE_NOT_ACCEPTED', 422, `Record the client's acceptance of ${body.tier ? `the ${TIER_LABEL[body.tier]} tier` : 'the trade works'} on the quotation first`);
      }
      const [already] = await tx.select({ bookingNo: bookings.bookingNo }).from(bookings).where(and(eq(bookings.quotationId, q.id), ne(bookings.stage, 'cancelled')));
      if (already) throw new DomainError('ALREADY_BOOKED', 409, `This quotation is already booked as ${already.bookingNo}`);
      const partnerId = body.channelPartnerId === undefined ? lead.channelPartnerId : body.channelPartnerId;
      await assertPartner(tx, partnerId);
      const [tier] = body.tier ? await tx.select().from(quotationTiers).where(and(eq(quotationTiers.quotationId, q.id), eq(quotationTiers.tier, body.tier))) : [];
      const stages = await tx.select({ name: quotationStages.name, bps: quotationStages.bps }).from(quotationStages).where(eq(quotationStages.quotationId, q.id)).orderBy(asc(quotationStages.lineNo));
      const negotiatedValue = await assertNegotiatedBooking(tx, q.id, { ...body, tier: body.tier ?? '' });
      // Pass 13, 2.1: the options the client took are part of the booking (not extras); each must be an optional line of this quotation.
      const chosen = await chosenOptions(tx, q.id, body.chosenOptionalLineIds ?? []);
      const agreementValuePaise = negotiatedValue ?? body.agreementValuePaise ?? (works ? q.worksTaxablePaise! + chosen.paise : tier!.taxablePaise);
      // Older clients can still send an execution date. Do not create any records on that path.
      if (body.agreementDate) {
        await assertAgreementApproval(tx, { kind: 'turnkey', projectId: null, quotationId: q.id, tier: body.tier ?? null, unitId: null, agreementValuePaise, gstBps: q.gstBps, optionsPaise: chosen.paise }, actor);
        throw signedCopyRequired();
      }
      if (body.supervisorUserId && !(await activeSupervisor(tx, body.supervisorUserId))) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Choose an active supervisor');
      const clientPartyId = await resolveClient(tx, body.client, actor, audit);
      let projectId: string;
      // Pass 12, 3.3: a land owner's works job is booked in the unit's project; no project is made.
      const [forUnit] = q.forUnitId ? await tx.select({ projectId: units.projectId }).from(units).where(eq(units.id, q.forUnitId)) : [];
      if (forUnit) {
        projectId = forUnit.projectId;
      } else {
        const project = body.project;
        if (!project) throw new DomainError('VALIDATION', 422, 'Enter the new project: its code, name, site address and state');
        // Pass 12, 2.6: a taken code is refused, naming the next free one. The insert runs in a savepoint
        // so the free code can still be read after a clash.
        const taken = () => nextFreeProjectCode(tx, project.code).then((next) => new DomainError('DUPLICATE_CODE', 409, ERROR_MESSAGES.DUPLICATE_CODE(project.code, next)));
        try {
          const [p] = await tx.transaction((sp) =>
            sp
              .insert(projects)
              .values({ code: project.code, name: project.name, type: 'turnkey', clientPartyId, siteAddress: project.siteAddress, stateCode: project.stateCode })
              .returning({ id: projects.id }),
          );
          projectId = p!.id;
        } catch (err) {
          if (isUniqueViolation(err, 'projects_code_unique')) throw await taken();
          throw err;
        }
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'projects', entityId: projectId, after: { ...project, type: 'turnkey', clientPartyId } });
      }
      if (body.supervisorUserId && !forUnit) {
        await tx.insert(userProjects).values({ userId: body.supervisorUserId, projectId });
        await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'user_projects', entityId: body.supervisorUserId, before: null, after: { projectIds: [projectId], atConversion: true } });
      }
      const bookingId = await insertBooking(
        tx,
        {
          kind: 'turnkey',
          projectId,
          clientPartyId,
          leadId,
          quotationId: q.id,
          tier: body.tier ?? null,
          channelPartnerId: partnerId ?? null,
          bookingDate: body.bookingDate,
          agreementDate: null,
          agreementValuePaise,
          gstBps: q.gstBps,
          tokenAmountPaise: body.tokenAmountPaise ?? null,
          stages,
          notes: body.notes ?? null,
        },
        actor,
        audit,
      );
      if (forUnit) await tx.update(bookings).set({ forUnitId: q.forUnitId }).where(eq(bookings.id, bookingId));
      // Pass 13, 2.1: the options taken, stored and audited before the job lines are copied.
      if (chosen.ids.length) {
        await tx.insert(bookingChosenOptions).values(chosen.ids.map((quotationLineId) => ({ bookingId, quotationLineId })));
        await writeAudit(tx, { actor, ...audit, action: 'choose_options', entity: 'bookings', entityId: bookingId, after: { quotationLineIds: chosen.ids, optionsPaise: chosen.paise } });
      }
      // Pass 12, 1.1: a works booking keeps its own copy of the quoted lines.
      if (works) {
        await createJobLines(tx, bookingId);
        // Pass 12, 2.1: its stages are done by the site's records, and it is billed by measurement.
        const rows = await tx.select({ id: bookingStages.id, name: bookingStages.name }).from(bookingStages).where(eq(bookingStages.bookingId, bookingId));
        for (const r of rows) {
          const worksTrigger = triggerForStageName(r.name);
          if (worksTrigger) await tx.update(bookingStages).set({ worksTrigger }).where(eq(bookingStages.id, r.id));
        }
        await tx.update(bookings).set({ billingMode: 'measurement' }).where(eq(bookings.id, bookingId));
      }
      return bookingId;
    });
    return reply.status(201).send(await getBooking(app.db, id));
  });

  const execute = async (req: FastifyRequest, signed: Awaited<ReturnType<typeof readSignedCopy>> | null) => {
    const { id } = idParams.parse(req.params);
    const agreementDate = signed?.agreementDate ?? agreementSchema.parse(req.body).agreementDate;
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      // A booking whose last signed copy was withdrawn is a pre-booking again: the corrected
      // copy executes it through this same path, with its own date (Pass 7, 2.1).
      if (b.stage !== 'pre_booking') throw new DomainError('INVALID_TRANSITION', 409, b.stage === 'booked' ? 'The agreement is already executed' : 'The booking is cancelled');
      if (agreementDate < b.bookingDate) throw new DomainError('BAD_DATE', 422, 'The agreement cannot be dated before the booking');
      await assertAgreementApproval(tx, b, actor);
      if (b.kind === 'turnkey' && !signed) throw signedCopyRequired();
      const proof = signed ? await retainSignedCopy(tx, b, actor.id, signed) : {};
      await tx.update(bookings).set({ stage: 'booked', agreementDate, holdUntil: null, updatedAt: new Date() }).where(eq(bookings.id, id));
      if (b.unitId) await tx.update(units).set({ status: 'booked', updatedAt: new Date() }).where(eq(units.id, b.unitId));
      await makeEligible(tx, id);
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Agreement executed for ${b.bookingNo}`, actor.id, { type: 'booking', id });
      await writeAudit(tx, { actor, ...audit, action: 'agreement', entity: 'bookings', entityId: id, before: { stage: b.stage }, after: { stage: 'booked', agreementDate, ...proof } });
    });
    return getBooking(app.db, id);
  };
  app.post('/api/bookings/:id/agreement', { preHandler: approvers }, req => execute(req, null));
  app.post('/api/bookings/:id/signed-agreement', { preHandler: approvers }, async req => execute(req, await readSignedCopy(app, req)));

  app.post('/api/bookings/:id/hold', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { holdUntil } = holdExtendSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (b.stage !== 'pre_booking' || !b.unitId) throw new DomainError('INVALID_TRANSITION', 409, 'Only a unit pre-booking has a hold');
      if (holdUntil < b.bookingDate) throw new DomainError('BAD_DATE', 422, 'The hold cannot end before the booking date');
      await tx.update(bookings).set({ holdUntil, updatedAt: new Date() }).where(eq(bookings.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'hold', entity: 'bookings', entityId: id, before: { holdUntil: b.holdUntil }, after: { holdUntil } });
    });
    return getBooking(app.db, id);
  });

  app.post('/api/bookings/:id/cancel', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason } = bookingCancelSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (b.stage === 'cancelled') throw new DomainError('INVALID_TRANSITION', 409, 'The booking is already cancelled');
      if (b.registeredOn) throw new DomainError('SALE_REGISTERED', 409, 'The sale deed is registered; the booking cannot be cancelled');
      const [inv] = await tx
        .select({ docNo: salesInvoices.docNo })
        .from(bookingStages)
        .innerJoin(salesInvoices, eq(salesInvoices.id, bookingStages.salesInvoiceId))
        .where(and(eq(bookingStages.bookingId, id), ne(salesInvoices.status, 'cancelled')))
        .limit(1);
      if (inv) throw new DomainError('BOOKING_HAS_INVOICES', 409, 'Stage invoices exist for this booking; cancel them (credit) first');
      // Pass 12, 2.2: and running bills.
      const [billed] = await tx
        .select({ id: worksBillsTable.id })
        .from(worksBillsTable)
        .innerJoin(salesInvoices, eq(salesInvoices.id, worksBillsTable.salesInvoiceId))
        .where(and(eq(worksBillsTable.bookingId, id), ne(salesInvoices.status, 'cancelled')))
        .limit(1);
      if (billed) throw new DomainError('BOOKING_HAS_INVOICES', 409, 'Running bills exist for this booking; cancel their invoices (credit) first');
      const [pending] = await tx
        .select({ id: vouchers.id })
        .from(bookingReceipts)
        .innerJoin(vouchers, eq(vouchers.id, bookingReceipts.voucherId))
        .where(and(eq(bookingReceipts.bookingId, id), inArray(vouchers.status, ['draft', 'submitted', 'verified'])))
        .limit(1);
      if (pending) throw new DomainError('RECEIPT_IN_PROGRESS', 409, 'A receipt voucher for this booking is still in approval; finish or discard it first');
      const reversal = await cancelCommission(tx, id, actor, reason);
      await tx.update(bookings).set({ stage: 'cancelled', cancelledAt: new Date(), cancelReason: reason, holdUntil: null, updatedAt: new Date() }).where(eq(bookings.id, id));
      if (b.unitId) await tx.update(units).set({ status: 'available', bookingId: null, updatedAt: new Date() }).where(eq(units.id, b.unitId));
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Booking ${b.bookingNo} cancelled: ${reason}`, actor.id, { type: 'booking', id });
      await writeAudit(tx, { actor, ...audit, action: 'cancel', entity: 'bookings', entityId: id, before: { stage: b.stage }, after: { stage: 'cancelled', reason, commissionReversal: reversal } });
    });
    return getBooking(app.db, id);
  });

  app.post('/api/bookings/:id/register', { preHandler: approvers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { registeredOn, note } = registerSaleSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (b.kind !== 'unit' || b.stage !== 'booked') throw new DomainError('INVALID_TRANSITION', 409, 'Only a booked unit sale is registered');
      if (b.registeredOn) throw new DomainError('INVALID_TRANSITION', 409, 'The sale is already registered');
      if (registeredOn < b.agreementDate!) throw new DomainError('BAD_DATE', 422, 'Registration cannot be dated before the agreement');
      await tx.update(bookings).set({ registeredOn, notes: note ? [b.notes, `Registered: ${note}`].filter(Boolean).join('\n') : b.notes, updatedAt: new Date() }).where(eq(bookings.id, id));
      await tx.update(units).set({ status: 'sold', updatedAt: new Date() }).where(eq(units.id, b.unitId!));
      await writeAudit(tx, { actor, ...audit, action: 'register', entity: 'bookings', entityId: id, after: { registeredOn, note: note ?? null } });
    });
    return getBooking(app.db, id);
  });

  app.get('/api/bookings/:id/money-requests/:requestId', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async req => {
    const { id, requestId } = z.object({ id: z.string().uuid(), requestId: z.string().uuid() }).parse(req.params);
    const { expectedOperatorId } = z.object({ expectedOperatorId: z.string().uuid() }).parse(req.query);
    assertMoneyOperator(req.user.id, expectedOperatorId);
    return app.db.transaction(async tx => {
      await lockBooking(tx, id);
      const saved = await readMoneyRequest(tx, id, req.user.id, requestId);
      return saved ? { voucherId: saved.voucherId, status: saved.status, kind: saved.kind } : { voucherId: null };
    });
  });

  /** Token (to client advances, 2160) or stage payment (to the client's debtor ledger, 1130): a draft receipt voucher. */
  app.post('/api/bookings/:id/receipts', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = bookingReceiptSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    assertMoneyOperator(actor.id, body.expectedOperatorId);
    const out = await app.db.transaction((tx) => createBookingReceipt(tx, id, body, actor, audit));
    return reply.status('replayed' in out ? 200 : 201).send(out);
  });

  /** Moves held advance (2160) against the client's demands (1130): a draft journal voucher. */
  app.post('/api/bookings/:id/adjust-advance', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = advanceAdjustSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    assertMoneyOperator(actor.id, body.expectedOperatorId);
    const out = await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      const { fields, previous } = await moneyRequest(tx, id, actor.id, { ...body, kind: 'advance_adjustment' });
      if (previous) return previous;
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      const detail = await getBooking(tx, id);
      const inFlight = detail.receipts.filter((r) => r.kind === 'advance_adjustment' && ['draft', 'submitted', 'verified'].includes(r.voucherStatus)).reduce((s, r) => s + r.amountPaise, 0);
      const free = detail.money.advanceHeldPaise - inFlight;
      if (body.amountPaise > free) throw new DomainError('ADVANCE_EXCEEDED', 422, `Only ${free / 100} rupees of posted advance is free to adjust`);
      if (body.amountPaise > detail.money.outstandingPaise) throw new DomainError('NOTHING_DUE', 422, 'Adjust no more than what is demanded and still due');
      const [client] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, b.clientPartyId));
      const v = await createVoucher(
        tx,
        {
          type: 'journal',
          date: body.date,
          narration: `Advance of ${client!.name} adjusted against demands of ${b.bookingNo}`,
          projectId: b.projectId,
          lines: [
            { accountId: (await systemAccount(tx, CLIENT_ADVANCES_ACCOUNT)).id, partyId: b.clientPartyId, projectId: b.projectId, debitPaise: body.amountPaise },
            { accountId: (await systemAccount(tx, CLIENT_DEBTORS_ACCOUNT)).id, partyId: b.clientPartyId, projectId: b.projectId, creditPaise: body.amountPaise },
          ],
        },
        actor,
        audit,
      );
      await tx.insert(bookingReceipts).values({ ...fields, bookingId: id, voucherId: v.id, kind: 'advance_adjustment', amountPaise: body.amountPaise, createdBy: actor.id });
      return { voucherId: v.id };
    });
    return reply.status('replayed' in out ? 200 : 201).send(out);
  });

  /** Demand for a stage: a draft GST sales invoice (the existing invoice workflow posts it). */
  app.post('/api/bookings/:id/stages/:stageId/demand', { preHandler: [app.authenticate, requirePermission('bills.create')] }, async (req, reply) => {
    const { id, stageId } = stageParams.parse(req.params);
    const body = demandCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      // Re-review N-1: a signed works final account bills every stage's work (its final bill, or
      // nothing left to bill). Read after the booking lock, as signing takes them.
      if (await worksAccountSigned(tx, id)) throw signedNoDemand();
      const [s] = await tx.select().from(bookingStages).where(and(eq(bookingStages.id, stageId), eq(bookingStages.bookingId, id))).for('update');
      if (!s) throw notFound('Stage');
      if (s.salesInvoiceId) {
        const [inv] = await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, s.salesInvoiceId));
        if (inv && inv.status !== 'cancelled') throw new DomainError('ALREADY_DEMANDED', 409, `The ${s.name} stage is already demanded`);
      }
      // Pass 12, 2.1: billed by measurement, only the advance stages are demanded as stages.
      const works = await isWorksBooking(tx, id);
      if (works && b.billingMode === 'measurement' && !isAdvanceStage(s)) throw billedByMeasurement();
      // Pass 11, 2.3: a stage demanded before the ERP is in the opening, and is not demanded again.
      await assertNotBeforeErp(tx, s.id);
      if (body.dueDate && body.dueDate < body.invoiceDate) throw new DomainError('BAD_DATE', 422, 'The due date cannot be before the demand date');
      // A stage the site has not recorded as done needs a reason, kept with the demand (Pass 7, 2.5).
      const early = (await evidenceFor(tx, b))(s) ? null : (body.earlyReason?.trim() ?? '');
      if (early !== null && early.length < 5) throw new DomainError('STAGE_NOT_DONE_ON_SITE', 422, ERROR_MESSAGES.STAGE_NOT_DONE_ON_SITE);
      const earlyNote = early ? `Raised before site completion: ${early}` : null;
      // Pass 10, 2.2: the last stage's demand is raised less the agreed credits waiting for it.
      const credits = await creditsForLastDemand(tx, id, s.id);
      const creditPaise = credits.reduce((sum, c) => sum + c.amountPaise, 0);
      if (creditPaise >= s.amountPaise) throw new DomainError('CREDIT_MORE_THAN_LAST_STAGE', 422, ERROR_MESSAGES.CREDIT_MORE_THAN_LAST_STAGE(formatINR(s.amountPaise)));
      const less = credits.length ? ` less agreed credit ${credits.map((c) => `CR-${c.creditNo}`).join(', ')} (${formatINR(creditPaise)})` : '';
      const [project] = await tx.select({ stateCode: projects.stateCode }).from(projects).where(eq(projects.id, b.projectId));
      const [unit] = b.unitId ? await tx.select({ unitNo: units.unitNo }).from(units).where(eq(units.id, b.unitId)) : [];
      const invoice = await createSalesInvoice(
        tx,
        {
          partyId: b.clientPartyId,
          projectId: b.projectId,
          invoiceDate: body.invoiceDate,
          // Construction services are supplied where the property is.
          placeOfSupply: project!.stateCode,
          notes: `Demand under ${b.bookingNo}${unit ? `, unit ${unit.unitNo}` : ''}: stage ${s.lineNo} of the payment schedule${body.dueDate ? `, due ${body.dueDate}` : ''}${earlyNote ? `. ${earlyNote}` : ''}`,
          lines: [{ description: `${s.name} stage${less} (${s.bps / 100}% of the agreement value) under ${b.bookingNo}${unit ? `, unit ${unit.unitNo}` : ''}`, sac: DEFAULT_SAC, taxablePaise: s.amountPaise - creditPaise, gstBps: b.gstBps }],
        },
        actor,
        audit,
      );
      await tx.update(bookingStages).set({ salesInvoiceId: invoice.id, demandedAt: new Date(), dueDate: body.dueDate ?? null }).where(eq(bookingStages.id, stageId));
      await applyCreditsToStage(tx, credits.map((c) => c.id), s.id);
      if (b.leadId) await logActivity(tx, b.leadId, 'booking', `Demand raised for the ${s.name} stage of ${b.bookingNo}${earlyNote ? `. ${earlyNote}` : ''}`, actor.id, { type: 'booking', id });
      return { invoiceId: invoice.id };
    });
    return reply.status(201).send(out);
  });

  /**
   * Pass 12, 2.1: what finishes a works stage on site (bills.create or crm.manage, as the site link),
   * until it is demanded, here or before the ERP (re-review N-3).
   */
  app.put('/api/bookings/:id/stages/:stageId/works-trigger', {
    preHandler: [app.authenticate, async (req) => {
      if (!can(req.user.role, 'bills.create') && !can(req.user.role, 'crm.manage')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
    }],
  }, async (req) => {
    const { id, stageId } = stageParams.parse(req.params);
    const { trigger } = worksTriggerSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      await lockBooking(tx, id);
      if (!(await isWorksBooking(tx, id))) throw notWorks();
      const [s] = await tx.select().from(bookingStages).where(and(eq(bookingStages.id, stageId), eq(bookingStages.bookingId, id))).for('update');
      if (!s) throw notFound('Stage');
      const [inv] = s.salesInvoiceId ? await tx.select({ status: salesInvoices.status }).from(salesInvoices).where(eq(salesInvoices.id, s.salesInvoiceId)) : [];
      if (inv && inv.status !== 'cancelled') throw new DomainError('ALREADY_DEMANDED', 409, `The ${s.name} stage is already demanded`);
      // Re-review N-3: a stage demanded before the ERP keeps its trigger, or running bills would stop recovering it.
      await assertNotBeforeErp(tx, s.id);
      await tx.update(bookingStages).set({ worksTrigger: trigger }).where(eq(bookingStages.id, stageId));
      await writeAudit(tx, { actor, ...audit, action: 'works_trigger', entity: 'booking_stages', entityId: stageId, before: { worksTrigger: s.worksTrigger }, after: { worksTrigger: trigger } });
    });
    return getBooking(app.db, id);
  });

  /**
   * Pass 12, 2.1: bill a works booking by its stages or by measurement (running bills, 2.2). To
   * measurement while no stage other than an advance has a live demand; to stages while no running
   * bill is live (409 BILLING_MODE_LOCKED, naming what holds it).
   */
  app.put('/api/bookings/:id/billing-mode', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { mode } = billingModeSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    await app.db.transaction(async (tx) => {
      const b = await lockBooking(tx, id);
      if (!(await isWorksBooking(tx, id))) throw notWorks();
      if (b.stage === 'cancelled') throw new DomainError('BOOKING_CANCELLED', 409, 'The booking is cancelled');
      const before = b.billingMode ?? 'stages';
      if (before === mode) return;
      const held = await billingModeLock(tx, id, mode);
      if (held) throw billingModeLocked(held);
      await tx.update(bookings).set({ billingMode: mode, updatedAt: new Date() }).where(eq(bookings.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'billing_mode', entity: 'bookings', entityId: id, before: { billingMode: before }, after: { billingMode: mode } });
    });
    return getBooking(app.db, id);
  });
}
