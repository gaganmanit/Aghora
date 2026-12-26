import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  bpsPct,
  checkDocTransition,
  DOC_STATUSES,
  ERROR_MESSAGES,
  LOST_REASON_LABEL,
  formatINR,
  formatSqft,
  discountBps,
  extraLinePaise,
  fyOf,
  QUOTATION_PREFIX,
  quotationCreateSchema,
  quotationPatchSchema,
  quoteCopySchema,
  quotationPricing,
  sameQuotationPricing,
  quoteAcceptSchema,
  quoteDeclineSchema,
  QUOTE_TIERS,
  sumAreas,
  TIER_LABEL,
  tierAmounts,
  type DocStatus,
  type QuotationCreate,
  type QuotationPatch,
  marginBps,
  OPEN_LEAD_STAGES,
  QUOTE_FOLLOW_UP_DAYS,
  type MeasureRow,
  type QuoteTier,
  type Role,
  TRADE_LABEL,
  tradesOf,
  WHATSAPP_TEXT_LIMIT,
  worksMargin,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { bookings, leadFollowUps, leads, quotationExtras, quotationFloors, quotationLineMeasures, quotationLines, quotations, quotationStages, quotationTiers, quoteTiers, units } from '../db/schema/sales.js';
import { DomainError, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { clipShare, shareLangQuery, shareText, type ShareLang } from '../messages/shareTexts.js';
import { projects, settings } from '../db/schema/masters.js';
import { users } from '../db/schema/identity.js';
import { actorAndAudit, addDays, areaOut, officeOnly, type AuditInfo } from './common.js';
import { addFollowUp, advanceLead, logActivity } from './leads.js';
import { revisionChanged } from '../db/revision.js';
import { seesCost } from './tiers.js';
import { copyLines, extraSnaps, lineMeasuresOf, linkExtras, listNowOf, measureRowInput, prepareWorks, worksLinesOf, worksSnaps, type ExtraSnap, type PreparedMeasureRow, type PreparedWorksLine, type WorksSnap } from './worksQuotations.js';

const DOC_TYPE = 'quotation';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), leadId: z.string().uuid().optional() });

interface Prepared {
  header: Omit<typeof quotations.$inferInsert, 'id' | 'createdBy' | 'status' | 'leadId' | 'docNo' | 'version' | 'parentId'>;
  floors: Array<Omit<typeof quotationFloors.$inferInsert, 'id' | 'quotationId'>>;
  tiers: Array<Omit<typeof quotationTiers.$inferInsert, 'id' | 'quotationId'>>;
  extras: Array<Omit<typeof quotationExtras.$inferInsert, 'id' | 'quotationId'>>;
  stages: Array<Omit<typeof quotationStages.$inferInsert, 'id' | 'quotationId'>>;
  /** Pass 11, 2b.3: a works quotation's priced lines (none on a turnkey quotation). */
  lines: PreparedWorksLine[];
  /** Pass 12, 1.2: each line's measurement rows, by position. */
  measures: PreparedMeasureRow[][];
}

/** What a quotation already holds, kept on a later save, the submit and a revision: each tier's cost, and each list line's rates. */
interface Held {
  costs?: Map<QuoteTier, number | null>;
  works?: Map<string, WorksSnap>;
  /** 2b.5: our cost per list line used as an extra. */
  extras?: Map<string, ExtraSnap>;
}

type Input = Omit<QuotationCreate, 'leadId'>;

/**
 * Prices a quotation from today's rate card: built-up area = the floors' areas; each tier's
 * list rate and spec sheet come from the rate card (snapshotted), its quoted rate from the
 * input; extras are the same for every tier; GST at setting `sales.gst_bps`. The discount is
 * the deepest cut of a quoted rate below its list rate.
 */
async function prepare(db: Tx, leadId: string, input: Input, held: Held = {}): Promise<Prepared> {
  const costs = held.costs;
  const [lead] = await db.select({ path: leads.path, stage: leads.stage }).from(leads).where(eq(leads.id, leadId));
  if (!lead) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown lead');
  if (lead.path !== 'turnkey') throw new DomainError('LEAD_NOT_TURNKEY', 422, input.kind === 'works' ? 'Quotations for trade works are for construction leads; book a unit for a unit lead' : 'Three-tier quotations are for turnkey construction leads');
  if (lead.stage === 'lost') throw new DomainError('LEAD_CLOSED', 409, 'The lead is lost; reopen it first');
  // Keep one commercial basis stable until this save or workflow transition commits.
  const card = new Map((await db.select().from(quoteTiers).orderBy(asc(quoteTiers.tier)).for('share')).map((t) => [t.tier, t]));
  const [tax] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'sales.gst_bps')).for('share');
  if (!tax) throw new Error('Setting not found: sales.gst_bps');
  const gstBps = tax.value as number;
  // Pass 13, 2.1: only a works quotation offers optional lines; a whole-house one offers its tiers.
  if (input.kind !== 'works' && input.lines.some((l) => l.optional)) throw new DomainError('OPTIONAL_WORKS_ONLY', 422, ERROR_MESSAGES.OPTIONAL_WORKS_ONLY);
  if (input.kind === 'works') return prepareWorksQuotation(db, input, gstBps, held.works);
  const builtUpSqft = sumAreas(input.floors.map((f) => f.areaSqft));
  const extras = input.extras ?? [];
  const links = await linkExtras(db, extras, held.extras);
  const tiers = QUOTE_TIERS.map((tier) => {
    const list = card.get(tier);
    if (!list) throw new Error(`Rate card tier missing: ${tier}`);
    const quoted = input.tiers.find((t) => t.tier === tier)!;
    const a = tierAmounts({ builtUpSqft, ratePaise: quoted.ratePaise, extras, gstBps });
    return {
      tier,
      label: list.label,
      tagline: list.tagline,
      listRatePaise: list.ratePaise,
      ratePaise: quoted.ratePaise,
      // Our cost is taken from the card when the quotation is made, then kept (Pass 7, 2.2).
      costRatePaise: costs ? (costs.get(tier) ?? null) : (list.costRatePaise ?? null),
      specs: list.specs,
      constructionPaise: a.constructionPaise,
      extrasPaise: a.extrasPaise,
      taxablePaise: a.taxablePaise,
      cgstPaise: a.cgstPaise,
      sgstPaise: a.sgstPaise,
      roundOffPaise: a.roundOffPaise,
      totalPaise: a.totalPaise,
    };
  });
  return {
    header: {
      quoteDate: input.quoteDate,
      validUntil: input.validUntil,
      plotAreaSqft: input.plotAreaSqft ?? null,
      plotDimensions: input.plotDimensions ?? null,
      facing: input.facing ?? null,
      siteLocation: input.siteLocation ?? null,
      builtUpSqft,
      gstBps,
      discountBps: Math.max(...tiers.map((t) => discountBps(t.listRatePaise, t.ratePaise))),
      terms: input.terms ?? null,
      notes: input.notes ?? null,
      kind: 'turnkey',
      ...NO_WORKS_TOTALS,
    },
    floors: input.floors.map((f, i) => ({ lineNo: i + 1, name: f.name, areaSqft: f.areaSqft })),
    tiers,
    extras: extras.map((e, i) => ({ lineNo: i + 1, description: e.description, qty: e.qty, unit: links[i]!.unit, ratePaise: e.ratePaise, amountPaise: extraLinePaise(e), tradeRateId: links[i]!.tradeRateId, costRatePaise: links[i]!.costRatePaise })),
    stages: input.stages.map((s, i) => ({ lineNo: i + 1, name: s.name, bps: s.bps })),
    lines: [],
    measures: [],
  };
}

const NO_WORKS_TOTALS = { worksTaxablePaise: null, worksCgstPaise: null, worksSgstPaise: null, worksRoundOffPaise: null, worksTotalPaise: null, forUnitId: null, defectMonths: null };

/**
 * Pass 11, 2b.3: a works quotation: priced lines, GST at `sales.gst_bps` on the total, no floors,
 * tiers or extras, and a built-up area of 0. The discount for the approval rule is the cut of the
 * listed lines below the list.
 */
async function prepareWorksQuotation(db: Tx, input: Input, gstBps: number, snaps?: Map<string, WorksSnap>): Promise<Prepared> {
  const w = await prepareWorks(db, input.lines, gstBps, snaps);
  // Pass 12, 3.3: only a unit of the land owner's share may be named.
  if (input.forUnitId) {
    const [u] = await db.select({ share: units.share }).from(units).where(eq(units.id, input.forUnitId));
    if (u?.share !== 'landowner') throw new DomainError('UNIT_NOT_LANDOWNER', 422, ERROR_MESSAGES.UNIT_NOT_LANDOWNER);
  }
  return {
    header: {
      quoteDate: input.quoteDate,
      validUntil: input.validUntil,
      plotAreaSqft: input.plotAreaSqft ?? null,
      plotDimensions: input.plotDimensions ?? null,
      facing: input.facing ?? null,
      siteLocation: input.siteLocation ?? null,
      builtUpSqft: '0',
      gstBps,
      discountBps: w.discountBps,
      terms: input.terms ?? null,
      notes: input.notes ?? null,
      kind: 'works',
      worksTaxablePaise: w.taxablePaise,
      worksCgstPaise: w.cgstPaise,
      worksSgstPaise: w.sgstPaise,
      worksRoundOffPaise: w.roundOffPaise,
      worksTotalPaise: w.totalPaise,
      forUnitId: input.forUnitId ?? null,
      // Pass 12, 3.11: 0 months unless the quotation offers some.
      defectMonths: input.defectMonths ?? 0,
    },
    floors: [],
    tiers: [],
    extras: [],
    stages: input.stages.map((s, i) => ({ lineNo: i + 1, name: s.name, bps: s.bps })),
    lines: w.lines,
    measures: w.measures,
  };
}

/** What a quotation holds now, for re-pricing it or a revision of it. */
async function heldBy(db: DbOrTx, id: string): Promise<Held> {
  return { costs: await quotationCosts(db, id), works: await worksSnaps(db, id), extras: await extraSnaps(db, id) };
}

/** Check what the operator reviewed against the authoritative, locked master data. */
function assertReviewedPricing(p: Prepared, reviewed: ReturnType<typeof quotationPricing>): void {
  if (!sameQuotationPricing(quotationPricing(p.header.gstBps, p.tiers), reviewed)) {
    throw conflict('QUOTE_PRICING_CHANGED');
  }
}

/**
 * A works quotation has no rate card to review; its lines carry their own rates. The GST rate it
 * was saved with must still be the setting's (Pass 11, 2b.3), as for a turnkey quotation.
 */
function assertSameGst(p: Prepared, savedGstBps: number): void {
  if (p.header.gstBps !== savedGstBps) throw conflict('QUOTE_PRICING_CHANGED');
}

async function saveChildren(tx: Tx, id: string, p: Prepared): Promise<void> {
  // 1.2: a line's rows go before the line.
  await tx.delete(quotationLineMeasures).where(inArray(quotationLineMeasures.quotationLineId, tx.select({ id: quotationLines.id }).from(quotationLines).where(eq(quotationLines.quotationId, id))));
  for (const t of [quotationFloors, quotationTiers, quotationExtras, quotationStages, quotationLines]) await tx.delete(t).where(eq(t.quotationId, id));
  if (p.floors.length) await tx.insert(quotationFloors).values(p.floors.map((f) => ({ ...f, quotationId: id })));
  if (p.tiers.length) await tx.insert(quotationTiers).values(p.tiers.map((t) => ({ ...t, quotationId: id })));
  if (p.extras.length) await tx.insert(quotationExtras).values(p.extras.map((e) => ({ ...e, quotationId: id })));
  await tx.insert(quotationStages).values(p.stages.map((s) => ({ ...s, quotationId: id })));
  if (!p.lines.length) return;
  const saved = await tx.insert(quotationLines).values(p.lines.map((l) => ({ ...l, quotationId: id }))).returning({ id: quotationLines.id, lineNo: quotationLines.lineNo });
  const lineId = new Map(saved.map((l) => [l.lineNo, l.id]));
  const rows = p.measures.flatMap((m, i) => m.map((r) => ({ ...r, quotationLineId: lineId.get(i + 1)! })));
  if (rows.length) await tx.insert(quotationLineMeasures).values(rows);
}

const tierOrder = sql`array_position(array['essential','smart','premium']::text[], ${quotationTiers.tier})`;

/** A quotation with the lead, floors, the three tiers, extras, stages, versions, files and history. */
export async function getQuotation(db: DbOrTx, id: string) {
  const [q] = await db.select().from(quotations).where(eq(quotations.id, id));
  if (!q) throw docNotFound();
  const [lead] = await db
    .select({ id: leads.id, leadNo: leads.leadNo, name: leads.name, phone: leads.phone, email: leads.email, location: leads.location, stage: leads.stage, channelPartnerId: leads.channelPartnerId })
    .from(leads)
    .where(eq(leads.id, q.leadId));
  const floors = await db.select().from(quotationFloors).where(eq(quotationFloors.quotationId, id)).orderBy(asc(quotationFloors.lineNo));
  const tiers = await db.select().from(quotationTiers).where(eq(quotationTiers.quotationId, id)).orderBy(tierOrder);
  const extras = await db.select().from(quotationExtras).where(eq(quotationExtras.quotationId, id)).orderBy(asc(quotationExtras.lineNo));
  const stages = await db.select().from(quotationStages).where(eq(quotationStages.quotationId, id)).orderBy(asc(quotationStages.lineNo));
  const lines = q.kind === 'works' ? await worksLinesOf(db, id) : [];
  const measures = q.kind === 'works' ? await lineMeasuresOf(db, id) : new Map<number, MeasureRow[]>();
  const versions = q.docNo
    ? await db
        .select({ id: quotations.id, version: quotations.version, status: quotations.status, outcome: quotations.outcome, quoteDate: quotations.quoteDate, createdAt: quotations.createdAt, sentAt: quotations.sentAt, validUntil: quotations.validUntil })
        .from(quotations)
        .where(eq(quotations.docNo, q.docNo))
        .orderBy(asc(quotations.version))
    : [];
  const [newer] = await db
    .select({ id: quotations.id })
    .from(quotations)
    .where(and(eq(quotations.leadId, q.leadId), ne(quotations.status, 'cancelled'), q.docNo ? eq(quotations.docNo, q.docNo) : sql`false`, gt(quotations.version, q.version)))
    .limit(1);
  const [booking] = await db.select({ id: bookings.id, bookingNo: bookings.bookingNo, stage: bookings.stage }).from(bookings)
    .where(eq(bookings.quotationId, id))
    .orderBy(sql`${bookings.stage} = 'cancelled'`, desc(bookings.createdAt), desc(bookings.id)).limit(1);
  const { worksTaxablePaise, worksCgstPaise, worksSgstPaise, worksRoundOffPaise, worksTotalPaise, ...header } = q;
  // Pass 12, 3.3: "Work for the land owner in unit 201 of {project}".
  const [forUnit] = q.forUnitId
    ? await db.select({ id: units.id, unitNo: units.unitNo, projectId: units.projectId, projectName: projects.name }).from(units).innerJoin(projects, eq(projects.id, units.projectId)).where(eq(units.id, q.forUnitId))
    : [];
  return {
    forUnit: forUnit ?? null,
    ...header,
    plotAreaSqft: areaOut(q.plotAreaSqft),
    builtUpSqft: areaOut(q.builtUpSqft)!,
    lead: lead!,
    floors: floors.map((f) => ({ name: f.name, areaSqft: areaOut(f.areaSqft)! })),
    // Our cost never travels with the commercial document (Pass 7, 2.2): see presentQuotation.
    tiers: tiers.map(({ id: _id, quotationId: _q, costRatePaise: _cost, ...t }) => t),
    extras: extras.map((e) => ({ tradeRateId: e.tradeRateId, description: e.description, qty: areaOut(e.qty)!, unit: e.unit, ratePaise: e.ratePaise, amountPaise: e.amountPaise })),
    stages: stages.map((s) => ({ name: s.name, bps: s.bps })),
    // Pass 11, 2b.3: a works quotation's lines (our cost travels only through presentQuotation) and totals.
    // Pass 12, 1.2: with the rows behind each quantity (the office's screen; never printed).
    lines: lines.map(({ costRatePaise: _cost, ...l }) => ({ ...l, measures: measures.get(l.lineNo) ?? [] })),
    works:
      q.kind === 'works'
        ? {
            taxablePaise: worksTaxablePaise!, cgstPaise: worksCgstPaise!, sgstPaise: worksSgstPaise!, roundOffPaise: worksRoundOffPaise!, totalPaise: worksTotalPaise!,
            // Pass 13, 2.1: the optional lines before GST, shown below the total and never in it (only when there are some).
            ...(lines.some((l) => l.optional) ? { optionalPaise: lines.filter((l) => l.optional).reduce((s, l) => s + l.amountPaise, 0) } : {}),
          }
        : null,
    versions,
    /** A later version exists (this one can no longer be revised, accepted or sent). */
    superseded: !!newer || q.outcome === 'superseded',
    newerVersionId: newer?.id ?? null,
    booking: booking ?? null,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type QuotationDetail = Awaited<ReturnType<typeof getQuotation>>;

/**
 * Pass 11, 2.1: what Settings lack for a quotation to go out: the firm's address (blank after
 * trimming) and its GSTIN (null). `lock` holds the two settings until the approval commits.
 */
export async function companyGaps(db: DbOrTx, lock = false): Promise<{ address: boolean; gstin: boolean }> {
  const query = db.select({ key: settings.key, value: settings.value }).from(settings)
    .where(inArray(settings.key, ['company.address', 'company.gstin'])).orderBy(asc(settings.key));
  const values = new Map((lock ? await query.for('share') : await query).map((r) => [r.key, r.value]));
  const address = values.get('company.address');
  return { address: typeof address !== 'string' || address.trim() === '', gstin: !values.get('company.gstin') };
}

export type CompanyGap = 'COMPANY_ADDRESS_MISSING' | 'COMPANY_GSTIN_MISSING';

/** The gaps a quotation still in approval would go out with: the GSTIN only when it adds GST. None once approved. */
async function companyMissing(db: DbOrTx, q: { status: DocStatus; gstBps: number }): Promise<CompanyGap[]> {
  if (q.status !== 'draft' && q.status !== 'submitted' && q.status !== 'verified') return [];
  const gaps = await companyGaps(db);
  return [...(gaps.address ? ['COMPANY_ADDRESS_MISSING' as const] : []), ...(gaps.gstin && q.gstBps > 0 ? ['COMPANY_GSTIN_MISSING' as const] : [])];
}

/** The cost per sq ft each tier of a quotation was made with. */
async function quotationCosts(db: DbOrTx, id: string): Promise<Map<QuoteTier, number | null>> {
  const rows = await db.select({ tier: quotationTiers.tier, cost: quotationTiers.costRatePaise }).from(quotationTiers).where(eq(quotationTiers.quotationId, id));
  return new Map(rows.map((r) => [r.tier, r.cost]));
}

/**
 * What a reader receives: owners and managers also get each tier's cost and margin (display
 * only; it never blocks approval). Print and PDF never do (Pass 7, 2.2).
 */
async function presentQuotation(db: DbOrTx, q: QuotationDetail, role: Role, print = false) {
  const withNames = { ...(await withPeople(db, q)), companyMissing: await companyMissing(db, q) };
  // Pass 12, 1.2: the PDF and the print page carry quantities, not the rows behind them.
  if (print) return { ...withNames, lines: withNames.lines.map(({ measures: _m, ...l }) => l) };
  // 1.3: each line of the list says when the list has moved since it was priced (office screens only).
  const now = q.kind === 'works' && q.status !== 'cancelled' ? await listNowOf(db, q.lines) : [];
  const office = { ...withNames, lines: withNames.lines.map((l, i) => ({ ...l, listNow: now[i] ?? null })) };
  if (!seesCost(role)) return office;
  const costs = await quotationCosts(db, q.id);
  // Pass 11, 2b.4: each works line's cost and margin, and the margin over the lines with a cost.
  const lineCosts = new Map(q.kind === 'works' ? (await worksLinesOf(db, q.id)).map((l) => [l.lineNo, l.costRatePaise]) : []);
  const lines = office.lines.map((l) => {
    const costRatePaise = lineCosts.get(l.lineNo) ?? null;
    return { ...l, costRatePaise, marginBps: marginBps(l.ratePaise, costRatePaise) };
  });
  // 2b.5: an extra from the list carries our cost then.
  const extraCosts = await db.select({ lineNo: quotationExtras.lineNo, cost: quotationExtras.costRatePaise }).from(quotationExtras).where(eq(quotationExtras.quotationId, q.id)).orderBy(asc(quotationExtras.lineNo));
  return {
    ...office,
    extras: q.extras.map((e, i) => {
      const costRatePaise = extraCosts[i]?.cost ?? null;
      return { ...e, costRatePaise, marginBps: marginBps(e.ratePaise, costRatePaise) };
    }),
    tiers: q.tiers.map((t) => {
      const costRatePaise = costs.get(t.tier) ?? null;
      return { ...t, costRatePaise, marginBps: marginBps(t.ratePaise, costRatePaise) };
    }),
    lines,
    ...(q.kind === 'works' ? { worksMargin: worksMargin(lines) } : {}),
  };
}

function asInput(q: QuotationDetail): Input {
  return {
    kind: q.kind,
    lines: q.lines.map((l) => ({
      tradeRateId: l.tradeRateId, trade: l.trade, description: l.description, unit: l.unit, qty: l.qty, ratePaise: l.ratePaise,
      ...(l.optional ? { optional: true } : {}),
      ...(l.measures.length ? { measures: l.measures.map((m) => measureRowInput(l.unit, m)) } : {}),
    })),
    quoteDate: q.quoteDate,
    validUntil: q.validUntil,
    plotAreaSqft: q.plotAreaSqft,
    plotDimensions: q.plotDimensions,
    facing: q.facing,
    siteLocation: q.siteLocation,
    floors: q.floors,
    tiers: q.tiers.map((t) => ({ tier: t.tier, ratePaise: t.ratePaise })),
    extras: q.extras.map((e) => ({ tradeRateId: e.tradeRateId, description: e.description, qty: e.qty, unit: e.unit, ratePaise: e.ratePaise })),
    stages: q.stages,
    terms: q.terms,
    notes: q.notes,
    forUnitId: q.forUnitId,
    defectMonths: q.defectMonths,
  };
}

const snapshot = (q: QuotationDetail) => {
  const { attachments: _a, history: _h, versions: _v, ...rest } = q;
  return rest;
};

/** The business fields two versions of a quotation are compared on (Pass 7, 2.4). */
export interface QuotationSnapshot {
  validUntil: string;
  terms: string | null;
  tiers: ReadonlyArray<{ tier: QuoteTier; ratePaise: number }>;
  floors: ReadonlyArray<{ name: string; areaSqft: string }>;
  extras: ReadonlyArray<{ description: string; qty: string; unit: string; ratePaise: number }>;
  stages: ReadonlyArray<{ name: string; bps: number }>;
  /** Pass 11, 2b.3: a works quotation's lines (none on a turnkey quotation). */
  lines?: ReadonlyArray<{ trade: keyof typeof TRADE_LABEL; description: string; qty: string; unit: string; ratePaise: number; optional?: boolean }>;
}
export interface QuotationChange { field: string; label: string; from: string | null; to: string | null }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const qtyText = (qty: string) => Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const key = (name: string) => name.trim().toLowerCase();

/**
 * What changed from `prev` to `next`, in plain words: tier rates, the area of each floor,
 * extras (by name), payment stages (by name and share), validity and terms. Read-only; no table.
 */
export function quotationChanges(prev: QuotationSnapshot, next: QuotationSnapshot): QuotationChange[] {
  const out: QuotationChange[] = [];
  const add = (field: string, label: string, from: string | null, to: string | null) => { if (from !== to) out.push({ field, label, from, to }); };
  for (const tier of QUOTE_TIERS) {
    const a = prev.tiers.find((t) => t.tier === tier), b = next.tiers.find((t) => t.tier === tier);
    if (a && b) add(`tiers.${tier}.ratePaise`, `${TIER_LABEL[tier]} rate`, `${rupees(a.ratePaise)} per sq ft`, `${rupees(b.ratePaise)} per sq ft`);
  }
  /** Matches rows by name: changed and removed ones in the old order, then added ones. */
  function byName<T extends { name: string }>(field: string, kind: string, a: readonly T[], b: readonly T[], text: (r: T) => string, changed: (x: T, y: T) => void) {
    for (const x of a) {
      const y = b.find((r) => key(r.name) === key(x.name));
      if (y) changed(x, y);
      else add(`${field}.${x.name}`, `${kind} removed`, text(x), null);
    }
    for (const y of b) if (!a.some((r) => key(r.name) === key(y.name))) add(`${field}.${y.name}`, `${kind} added`, null, text(y));
  }
  byName('floors', 'Floor', prev.floors, next.floors, (f) => `${f.name}, ${formatSqft(f.areaSqft)}`,
    (x, y) => add(`floors.${x.name}.areaSqft`, `${x.name} area`, formatSqft(x.areaSqft), formatSqft(y.areaSqft)));
  const named = (rows: QuotationSnapshot['extras']) => rows.map((e) => ({ ...e, name: e.description }));
  byName('extras', 'Extra', named(prev.extras), named(next.extras), (e) => `${e.description}, ${qtyText(e.qty)} ${e.unit}`, (x, y) => {
    add(`extras.${x.name}.qty`, `${x.name} quantity`, `${qtyText(x.qty)} ${x.unit}`, `${qtyText(y.qty)} ${y.unit}`);
    add(`extras.${x.name}.ratePaise`, `${x.name} rate`, `${rupees(x.ratePaise)} per ${x.unit}`, `${rupees(y.ratePaise)} per ${y.unit}`);
  });
  // Pass 11, 2b.3: lines by trade and description.
  const lineNamed = (rows: QuotationSnapshot['lines']) => (rows ?? []).map((l) => ({ ...l, name: `${TRADE_LABEL[l.trade]}: ${l.description}` }));
  byName('lines', 'Line', lineNamed(prev.lines), lineNamed(next.lines), (l) => `${l.name}, ${qtyText(l.qty)} ${l.unit} at ${rupees(l.ratePaise)}`, (x, y) => {
    add(`lines.${x.name}.qty`, `${x.name} quantity`, `${qtyText(x.qty)} ${x.unit}`, `${qtyText(y.qty)} ${y.unit}`);
    add(`lines.${x.name}.ratePaise`, `${x.name} rate`, `${rupees(x.ratePaise)} per ${x.unit}`, `${rupees(y.ratePaise)} per ${y.unit}`);
    // Pass 13, 2.1.
    add(`lines.${x.name}.optional`, `${x.name}`, x.optional ? 'Optional' : 'Included', y.optional ? 'Optional' : 'Included');
  });
  byName('stages', 'Stage', prev.stages, next.stages, (st) => `${st.name}, ${bpsPct(st.bps)}`,
    (x, y) => add(`stages.${x.name}.bps`, `${x.name} share`, bpsPct(x.bps), bpsPct(y.bps)));
  add('validUntil', 'Valid until', longDate(prev.validUntil), longDate(next.validUntil));
  add('terms', 'Terms', prev.terms?.trim() || null, next.terms?.trim() || null);
  return out;
}

/** The version this one was revised from, and what changed since; null for a first version. */
async function changesFromPrevious(db: DbOrTx, id: string) {
  const next = await getQuotation(db, id);
  if (!next.parentId) return { against: null, changes: [] };
  const prev = await getQuotation(db, next.parentId);
  return { against: { id: prev.id, version: prev.version }, changes: quotationChanges(prev, next) };
}

/** Quotations newest first, each with its three tier totals. */
export async function listQuotations(db: DbOrTx, f: { status?: DocStatus; leadId?: string }) {
  const conds: Array<SQL | undefined> = [f.status ? eq(quotations.status, f.status) : undefined, f.leadId ? eq(quotations.leadId, f.leadId) : undefined];
  const rows = await db
    .select({
      id: quotations.id,
      docNo: quotations.docNo,
      version: quotations.version,
      status: quotations.status,
      outcome: quotations.outcome,
      acceptedTier: quotations.acceptedTier,
      leadId: quotations.leadId,
      leadNo: leads.leadNo,
      leadName: leads.name,
      location: sql<string | null>`coalesce(${quotations.siteLocation}, ${leads.location})`,
      quoteDate: quotations.quoteDate,
      validUntil: quotations.validUntil,
      builtUpSqft: quotations.builtUpSqft,
      discountBps: quotations.discountBps,
      // Pass 11, 2b.8: whole house or trade works, and a works quotation's total.
      kind: quotations.kind,
      worksTotalPaise: quotations.worksTotalPaise,
      sentAt: quotations.sentAt,
      createdBy: quotations.createdBy,
      createdAt: quotations.createdAt,
      latest: sql<boolean>`not exists (select 1 from quotations n where n.doc_no = "quotations"."doc_no" and n.version > "quotations"."version" and n.status <> 'cancelled')`,
    })
    .from(quotations)
    .innerJoin(leads, eq(leads.id, quotations.leadId))
    .where(and(...conds))
    .orderBy(desc(quotations.quoteDate), desc(quotations.createdAt));
  const totals = rows.length
    ? await db
        .select({ quotationId: quotationTiers.quotationId, tier: quotationTiers.tier, totalPaise: quotationTiers.totalPaise })
        .from(quotationTiers)
        .where(inArray(quotationTiers.quotationId, rows.map((r) => r.id)))
    : [];
  return rows.map((r) => ({
    ...r,
    builtUpSqft: areaOut(r.builtUpSqft)!,
    tiers: Object.fromEntries(totals.filter((t) => t.quotationId === r.id).map((t) => [t.tier, t.totalPaise])) as Record<QuoteTier, number>,
  }));
}

/** Acquire the lead before its quotation, matching conversion and stage changes.
 * No-key-update still lets retained agreement/activity foreign keys take key-share locks.
 * Quotation lead ids are immutable through the API. Call only within a transaction.
 */
async function lockQuotationLead(tx: DbOrTx, id: string) {
  const [q] = await tx.select({ leadId: quotations.leadId }).from(quotations).where(eq(quotations.id, id));
  if (q) await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, q.leadId)).for('no key update');
}

export async function createQuotation(tx: Tx, input: QuotationCreate, actor: Actor, audit: AuditInfo = {}, from?: { docNo: string; version: number; parentId: string }) {
  const { leadId, ...rest } = input;
  await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId)).for('no key update');
  const p = await prepare(tx, leadId, rest, from ? await heldBy(tx, from.parentId) : {});
  if (input.pricingBasis && p.header.kind !== 'works') assertReviewedPricing(p, input.pricingBasis);
  const [row] = await tx
    .insert(quotations)
    .values({ ...p.header, leadId, createdBy: actor.id, docNo: from?.docNo ?? null, version: from?.version ?? 1, parentId: from?.parentId ?? null })
    .returning({ id: quotations.id });
  await saveChildren(tx, row!.id, p);
  const after = await getQuotation(tx, row!.id);
  await logActivity(tx, leadId, 'quote', from ? `Revision v${from.version} of ${from.docNo} drafted` : 'Quotation drafted', actor.id, { type: 'quotation', id: row!.id });
  await writeAudit(tx, { actor, ...audit, action: from ? 'revise' : 'create', entity: 'quotations', entityId: row!.id, after: snapshot(after) });
  return after;
}

export async function updateQuotation(tx: Tx, id: string, patch: QuotationPatch, actor: Actor, audit: AuditInfo = {}) {
  await lockQuotationLead(tx, id);
  const [locked] = await tx.select().from(quotations).where(eq(quotations.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} quotation cannot be edited`);
  if (locked.createdBy !== actor.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft quotation');
  if (revisionChanged(patch.expectedUpdatedAt, locked.updatedAt)) {
    throw conflict('QUOTE_DRAFT_CHANGED');
  }
  const before = await getQuotation(tx, id);
  const { expectedUpdatedAt: _expected, ...values } = patch;
  const merged = quotationCreateSchema.parse({ leadId: locked.leadId, ...asInput(before), ...values });
  const { leadId, ...rest } = merged;
  const p = await prepare(tx, leadId, rest, await heldBy(tx, id));
  // Older tabs have no explicit review token and can save only while the snapshot still matches.
  if (p.header.kind === 'works') assertSameGst(p, before.gstBps);
  else assertReviewedPricing(p, patch.pricingBasis ?? quotationPricing(before.gstBps, before.tiers));
  const updatedAt = new Date(Math.max(Date.now(), locked.updatedAt.getTime() + 1));
  await tx.update(quotations).set({ ...p.header, updatedAt }).where(eq(quotations.id, id));
  await saveChildren(tx, id, p);
  const after = await getQuotation(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'quotations', entityId: id, before: snapshot(before), after: snapshot(after) });
  return after;
}

/**
 * Pass 12, 1.3: a copy of a works quotation for another lead: a new draft through createQuotation
 * (no number, version 1, dated today with the usual validity, at today's GST rate), its list lines at
 * today's list (copyLines), its stages, terms and note. The source is not changed; the copy is audited
 * with the source's number and version.
 */
export async function copyQuotation(tx: Tx, sourceId: string, leadId: string, actor: Actor, audit: AuditInfo = {}) {
  const source = await getQuotation(tx, sourceId);
  if (source.kind !== 'works') throw new DomainError('COPY_WORKS_ONLY', 422, ERROR_MESSAGES.COPY_WORKS_ONLY);
  const [lead] = await tx.select({ location: leads.location }).from(leads).where(eq(leads.id, leadId));
  if (!lead) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown lead');
  const { lines, copied } = await copyLines(tx, source.lines);
  const days = await getSetting<number>(tx, 'sales.quote_validity_days');
  const today = todayIst();
  const created = await createQuotation(
    tx,
    // The site is the new lead's, never the source client's.
    quotationCreateSchema.parse({ leadId, kind: 'works', quoteDate: today, validUntil: addDays(today, days), siteLocation: lead.location ?? null, lines, stages: source.stages, terms: source.terms, notes: source.notes, defectMonths: source.defectMonths ?? 0 }),
    actor,
    audit,
  );
  const from = { id: source.id, docNo: source.docNo, version: source.version };
  await writeAudit(tx, { actor, ...audit, action: 'copy', entity: 'quotations', entityId: created.id, after: { from } });
  return { created, copied, from };
}

/**
 * Sending books "Call about QT-0007 v2" for the lead's owner, QUOTE_FOLLOW_UP_DAYS later but
 * never after the validity date, unless an open call is already due by then (Pass 7, 2.3).
 * The caller holds the lead lock.
 */
async function bookQuoteCall(tx: Tx, q: QuotationDetail, actor: Actor): Promise<void> {
  const [lead] = await tx.select({ stage: leads.stage, assignedTo: leads.assignedTo }).from(leads).where(eq(leads.id, q.leadId));
  if (!lead || !OPEN_LEAD_STAGES.includes(lead.stage)) return;
  const soon = addDays(todayIst(), QUOTE_FOLLOW_UP_DAYS);
  const dueDate = q.validUntil < soon ? q.validUntil : soon;
  const [already] = await tx.select({ id: leadFollowUps.id }).from(leadFollowUps)
    .where(and(eq(leadFollowUps.leadId, q.leadId), eq(leadFollowUps.status, 'open'), lte(leadFollowUps.dueDate, dueDate))).limit(1);
  if (already) return;
  await addFollowUp(tx, q.leadId, { dueDate, purpose: `Call about ${q.docNo} v${q.version}`, assignedTo: lead.assignedTo ?? actor.id }, actor);
}

/** An approved quotation still open with the client: not superseded, no outcome. */
function assertOpen(q: QuotationDetail, what: string): void {
  if (q.status !== 'posted') throw new DomainError('NOT_APPROVED', 409, `Only an approved quotation can be ${what}`);
  if (q.superseded) throw new DomainError('SUPERSEDED', 409, 'A newer version of this quotation exists');
  if (q.outcome) throw new DomainError('QUOTE_CLOSED', 409, `This quotation is already ${q.outcome}`);
}

/** The amount the inbox and approval read: the Smart tier's total, or a works quotation's total (Pass 11, 2b.3). */
const smartTotal = sql<number>`coalesce("quotations"."works_total_paise", (select t.total_paise from quotation_tiers t where t.quotation_id = "quotations"."id" and t.tier = 'smart'))`.mapWith(Number);

type QuoteDoc = WorkflowDoc & { leadId: string; quoteDate: string; docNo: string | null; version: number; validUntil: string };

async function loadDoc(db: DbOrTx, id: string, lock: boolean): Promise<QuoteDoc | null> {
  const base = () =>
    db
    .select({
      id: quotations.id,
      status: quotations.status,
      date: quotations.quoteDate,
      createdBy: quotations.createdBy,
      leadId: quotations.leadId,
      quoteDate: quotations.quoteDate,
      validUntil: quotations.validUntil,
      docNo: quotations.docNo,
      version: quotations.version,
      discount: quotations.discountBps,
      amountPaise: smartTotal,
    })
    .from(quotations)
    .where(eq(quotations.id, id));
  if (lock) await lockQuotationLead(db, id);
  const [r] = lock ? await base().for('update') : await base();
  if (!r) return null;
  const limit = await getSetting<number | null>(db, 'sales.manager_discount_limit_bps');
  const { discount, ...rest } = r;
  return { ...rest, projectId: null, journalEntryId: null, rules: { discountBps: discount, discountLimitBps: limit } };
}

registerDocType<QuoteDoc>(DOC_TYPE, {
  table: quotations as never,
  postsToLedger: false,
  load: (db, id) => loadDoc(db, id, false),
  loadForUpdate: (tx, id) => loadDoc(tx, id, true),
  /** The saved pricing basis must still match before this draft enters approval. */
  async beforeSubmit(tx, doc) {
    const q = await getQuotation(tx, doc.id);
    if (q.validUntil < todayIst()) throw new DomainError('QUOTE_EXPIRED', 422, 'The validity date has passed; set a new one before submitting');
    const p = await prepare(tx, q.leadId, asInput(q), await heldBy(tx, doc.id));
    if (q.kind === 'works') assertSameGst(p, q.gstBps);
    else assertReviewedPricing(p, quotationPricing(q.gstBps, q.tiers));
    await tx.update(quotations).set({ ...p.header, updatedAt: new Date() }).where(eq(quotations.id, doc.id));
    await saveChildren(tx, doc.id, p);
    doc.rules = { ...doc.rules, discountBps: p.header.discountBps };
  },
  /**
   * Pass 11, 2.1: an empty firm address stops approval; GST without the firm's GSTIN needs the
   * approver's recorded confirmation (confirm-no-gstin). The snapshot then keeps the GSTIN null.
   */
  async beforeApprove(tx, doc) {
    const gaps = await companyGaps(tx, true);
    if (gaps.address) throw new DomainError('COMPANY_ADDRESS_MISSING', 422, ERROR_MESSAGES.COMPANY_ADDRESS_MISSING);
    if (!gaps.gstin) return;
    const [q] = await tx.select({ gstBps: quotations.gstBps, okBy: quotations.gstinMissingOkBy }).from(quotations).where(eq(quotations.id, doc.id));
    if (q!.gstBps > 0 && !q!.okBy) throw new DomainError('QUOTE_GSTIN_UNCONFIRMED', 422, ERROR_MESSAGES.QUOTE_GSTIN_UNCONFIRMED);
  },
  /** Approval clears the quotation to send: v1 takes the next QT number, a revision keeps its own and supersedes the one before. */
  async post(tx, doc, actor) {
    const entryNo = doc.docNo ?? (await nextNumber(tx, QUOTATION_PREFIX, fyOf(doc.quoteDate)));
    if (doc.docNo) {
      await tx
        .update(quotations)
        .set({ outcome: 'superseded', outcomeAt: new Date(), outcomeBy: actor.id, updatedAt: new Date() })
        .where(and(eq(quotations.docNo, doc.docNo), sql`${quotations.version} < ${doc.version}`, eq(quotations.status, 'posted'), sql`${quotations.outcome} is null`));
    }
    const [client] = await tx.select({ name: leads.name, phone: leads.phone, email: leads.email, location: leads.location })
      .from(leads).where(eq(leads.id, doc.leadId)).for('share');
    if (!client) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown lead');
    const company = new Map((await tx.select({ key: settings.key, value: settings.value }).from(settings)
      .where(inArray(settings.key, ['company.name', 'company.address', 'company.gstin']))
      .orderBy(asc(settings.key)).for('share')).map(row => [row.key, row.value]));
    await tx.update(quotations).set({ documentContacts: {
      client,
      company: {
        companyName: (company.get('company.name') as string | undefined) ?? 'Aghora Buildcon',
        companyAddress: (company.get('company.address') as string | undefined) ?? '',
        companyGstin: (company.get('company.gstin') as string | null | undefined) ?? null,
      },
    } }).where(eq(quotations.id, doc.id));
    await logActivity(tx, doc.leadId, 'quote', `Quotation ${entryNo}${doc.version > 1 ? ` v${doc.version}` : ''} approved`, actor.id, { type: 'quotation', id: doc.id });
    return { entryNo, entryId: null };
  },
  /** Withdraw an approved quotation; not once it is booked. */
  async cancel(tx, doc, actor, reason) {
    const [b] = await tx.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.quotationId, doc.id), ne(bookings.stage, 'cancelled'))).limit(1);
    if (b) throw new DomainError('QUOTE_BOOKED', 409, 'A booking was made from this quotation; cancel the booking first');
    await logActivity(tx, doc.leadId, 'quote', `Quotation ${doc.docNo ?? ''} withdrawn: ${reason}`, actor.id, { type: 'quotation', id: doc.id });
  },
  canRead: (user) => user.role !== 'supervisor',
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    const limit = await getSetting<number | null>(db, 'sales.manager_discount_limit_bps');
    const rows = await db
      .select({
        id: quotations.id,
        status: quotations.status,
        date: quotations.quoteDate,
        amountPaise: smartTotal,
        narration: sql<string>`${leads.name} || case when ${quotations.kind} = 'works' then ' · trade works quotation' else ' · three-tier quotation' end`,
        createdBy: quotations.createdBy,
        createdAt: quotations.createdAt,
        discount: quotations.discountBps,
      })
      .from(quotations)
      .innerJoin(leads, eq(leads.id, quotations.leadId))
      .where(inArray(quotations.status, statuses));
    return rows.map(({ discount, ...r }) => ({
      ...r,
      projectId: null,
      rules: { discountBps: discount, discountLimitBps: limit },
      ownerStep: discount > 0 && (limit === null || discount > limit),
    }));
  },
});

/**
 * Quotations: quotes.create drafts and revises; an owner or manager approves (deeper discounts:
 * the owner); then sent, accepted (one tier) or declined. Office roles read.
 */
export async function quotationRoutes(app: FastifyInstance): Promise<void> {
  const readers = officeOnly(app);
  const writers = [app.authenticate, requirePermission('quotes.create')];

  app.get('/api/quotations', { preHandler: readers }, async (req) => listQuotations(app.db, listQuery.parse(req.query)));

  app.get('/api/quotations/:id', { preHandler: readers }, async (req) => {
    const { print } = z.object({ print: z.enum(['1']).optional() }).parse(req.query);
    return presentQuotation(app.db, await getQuotation(app.db, idParams.parse(req.params).id), req.user.role, !!print);
  });

  app.get('/api/quotations/:id/changes', { preHandler: readers }, async (req) => changesFromPrevious(app.db, idParams.parse(req.params).id));

  app.post('/api/quotations', { preHandler: writers }, async (req, reply) => {
    const body = quotationCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createQuotation(tx, body, actor, audit));
    return reply.status(201).send(await presentQuotation(app.db, created, req.user.role));
  });

  app.patch('/api/quotations/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = quotationPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return presentQuotation(app.db, await app.db.transaction((tx) => updateQuotation(tx, id, patch, actor, audit)), req.user.role);
  });

  app.post('/api/quotations/:id/revise', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    const created = await app.db.transaction(async (tx) => {
      await lockQuotationLead(tx, id);
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('update');
      const q = await getQuotation(tx, id);
      if (q.status !== 'posted') throw new DomainError('NOT_APPROVED', 409, 'Only an approved quotation can be revised');
      if (q.superseded) throw new DomainError('REVISION_EXISTS', 409, 'A newer version of this quotation already exists');
      if (q.outcome === 'accepted') throw new DomainError('QUOTE_CLOSED', 409, 'An accepted quotation cannot be revised');
      const days = await getSetting<number>(tx, 'sales.quote_validity_days');
      const today = todayIst();
      const input = { ...asInput(q), leadId: q.leadId, quoteDate: today, validUntil: addDays(today, days) };
      // The rate card may have moved: tiers start from the old quoted rates; the form shows the new list rates.
      return createQuotation(tx, quotationCreateSchema.parse(input), actor, audit, { docNo: q.docNo!, version: q.version + 1, parentId: q.id });
    });
    return reply.status(201).send(await presentQuotation(app.db, created, req.user.role));
  });

  // Pass 12, 1.3: a works quotation copied to another lead at today's list.
  app.post('/api/quotations/:id/copy', { preHandler: writers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { leadId } = quoteCopySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const { created, copied, from } = await app.db.transaction((tx) => copyQuotation(tx, id, leadId, actor, audit));
    const shown = await presentQuotation(app.db, created, req.user.role);
    return reply.status(201).send({ ...shown, lines: shown.lines.map((l, i) => ({ ...l, ...copied[i]! })), copiedFrom: from });
  });

  // Pass 9, 2.1: the text that goes with the PDF on WhatsApp. Sending stays the /send step below.
  app.get('/api/quotations/:id/share-text', { preHandler: readers }, async (req) =>
    quoteShareText(app.db, idParams.parse(req.params).id, shareLangQuery.parse(req.query ?? {}).lang));

  app.post('/api/quotations/:id/send', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await lockQuotationLead(tx, id);
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('update');
      const q = await getQuotation(tx, id);
      assertOpen(q, 'sent');
      await tx.update(quotations).set({ sentAt: new Date(), sentBy: actor.id, updatedAt: new Date() }).where(eq(quotations.id, id));
      await logActivity(tx, q.leadId, 'quote', `Quotation ${q.docNo}${q.version > 1 ? ` v${q.version}` : ''} sent to the client`, actor.id, { type: 'quotation', id });
      await advanceLead(tx, q.leadId, 'quoted', actor, `quotation ${q.docNo} sent`);
      await bookQuoteCall(tx, q, actor);
      await writeAudit(tx, { actor, ...audit, action: 'send', entity: 'quotations', entityId: id });
      return presentQuotation(tx, await getQuotation(tx, id), req.user.role);
    });
  });

  app.post('/api/quotations/:id/accept', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { tier, note } = quoteAcceptSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await lockQuotationLead(tx, id);
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('update');
      const q = await getQuotation(tx, id);
      assertOpen(q, 'accepted');
      if (q.validUntil < todayIst()) throw new DomainError('QUOTE_EXPIRED', 422, 'This quotation has expired; revise it with a new validity date');
      // Pass 11, 2b.6: a works quotation is accepted whole, with no tier; a turnkey one in one tier.
      if (q.kind === 'works' && tier) throw new DomainError('QUOTE_WORKS_NO_TIER', 422, ERROR_MESSAGES.QUOTE_WORKS_NO_TIER);
      if (q.kind !== 'works' && !tier) throw new DomainError('QUOTE_TIER_REQUIRED', 422, ERROR_MESSAGES.QUOTE_TIER_REQUIRED);
      const what = tier ? `the ${TIER_LABEL[tier]} tier` : 'the trade works';
      await tx
        .update(quotations)
        .set({ outcome: 'accepted', acceptedTier: tier ?? null, outcomeAt: new Date(), outcomeBy: actor.id, outcomeNote: note ?? null, sentAt: q.sentAt ?? new Date(), sentBy: q.sentBy ?? actor.id, updatedAt: new Date() })
        .where(eq(quotations.id, id));
      await logActivity(tx, q.leadId, 'quote', `Client accepted ${what} of ${q.docNo}${note ? `: ${note}` : ''}`, actor.id, { type: 'quotation', id });
      await advanceLead(tx, q.leadId, 'negotiation', actor, tier ? `${TIER_LABEL[tier]} tier accepted` : 'Trade works accepted');
      await writeAudit(tx, { actor, ...audit, action: 'accept', entity: 'quotations', entityId: id, after: { tier: tier ?? null, note: note ?? null } });
      return presentQuotation(tx, await getQuotation(tx, id), req.user.role);
    });
  });

  app.post('/api/quotations/:id/decline', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { reason: note, reasonCode } = quoteDeclineSchema.parse(req.body);
    // Pass 8, 2.2: the client's reason from the list; the note stays optional except for "Other".
    if (!reasonCode) throw new DomainError('LOST_REASON_REQUIRED', 422, ERROR_MESSAGES.LOST_REASON_REQUIRED);
    const reason = note ?? LOST_REASON_LABEL[reasonCode];
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await lockQuotationLead(tx, id);
      await tx.select({ id: quotations.id }).from(quotations).where(eq(quotations.id, id)).for('update');
      const q = await getQuotation(tx, id);
      assertOpen(q, 'declined');
      await tx.update(quotations).set({ outcome: 'declined', outcomeAt: new Date(), outcomeBy: actor.id, outcomeNote: reason, declineReasonCode: reasonCode, updatedAt: new Date() }).where(eq(quotations.id, id));
      await logActivity(tx, q.leadId, 'quote', `Client declined ${q.docNo}: ${note && reasonCode !== 'other' ? `${LOST_REASON_LABEL[reasonCode]}: ${note}` : reason}`, actor.id, { type: 'quotation', id });
      await writeAudit(tx, { actor, ...audit, action: 'decline', entity: 'quotations', entityId: id, after: { reason, reasonCode } });
      return presentQuotation(tx, await getQuotation(tx, id), req.user.role);
    });
  });

  /**
   * Pass 11, 2.1: whoever may approve the quotation confirms that it goes out adding GST while the
   * firm has no GSTIN. Recorded on the quotation and audited; approval then goes through.
   */
  app.post('/api/quotations/:id/confirm-no-gstin', { preHandler: readers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const doc = await loadDoc(tx, id, true);
      if (!doc) throw docNotFound();
      const check = checkDocTransition(DOC_TYPE, actor.role, 'approve', {
        status: doc.status,
        isCreator: doc.createdBy === actor.id,
        creatorRole: (await tx.select({ role: users.role }).from(users).where(eq(users.id, doc.createdBy)))[0]?.role ?? 'accountant',
        ownerSelfApprove: (await getSetting<boolean>(tx, 'approval.owner_self_approve')) === true,
        ...doc.rules,
      });
      if (doc.status !== 'submitted') throw new DomainError('INVALID_TRANSITION', 409, 'Only a quotation waiting for approval is confirmed');
      if (!check.ok) throw new DomainError(check.code, check.status, check.message ?? 'Only someone who may approve this quotation confirms it');
      const at = new Date();
      await tx.update(quotations).set({ gstinMissingOkBy: actor.id, gstinMissingOkAt: at, updatedAt: at }).where(eq(quotations.id, id));
      await writeAudit(tx, { actor, ...audit, action: 'confirm_no_gstin', entity: 'quotations', entityId: id, after: { gstinMissingOkBy: actor.id, gstinMissingOkAt: at.toISOString() } });
      return presentQuotation(tx, await getQuotation(tx, id), req.user.role);
    });
  });

  app.post('/api/quotations/:id/:action', { preHandler: readers }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const current = await loadDoc(app.db, id, false);
    if (!current) throw docNotFound();
    return app.db.transaction(async (tx) => {
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      const out = await presentQuotation(tx, await getQuotation(tx, id), req.user.role);
      // Pass 11, 2.1: submit saves, and says what Settings still lack for it to go out.
      return action === 'submit' ? { ...out, warnings: out.companyMissing } : out;
    });
  });
}

/**
 * Pass 9, 2.1: "Dear {lead}, our quotation {QT no} v{n} for your {built-up} sq ft house at
 * {location}: Essential ₹x, Smart ₹y, Premium ₹z per sq ft before GST. Valid till {date}. –
 * {company}". Only an approved quotation has one (QUOTE_NOT_POSTED). The file name is the
 * number with "-" for "/", and the version.
 */
export async function quoteShareText(
  db: DbOrTx,
  id: string,
  asked?: ShareLang,
): Promise<{ phone: string | null; text: string; filename: string; lang: ShareLang }> {
  const q = await getQuotation(db, id);
  if (q.status !== 'posted' || !q.docNo) throw new DomainError('QUOTE_NOT_POSTED', 409, ERROR_MESSAGES.QUOTE_NOT_POSTED);
  // Pass 13, 1.7: a lead is not a party yet, so English unless the screen asks for Hindi.
  const lang: ShareLang = asked ?? 'en';
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const place = q.siteLocation ?? q.lead.location;
  const where = place ? shareText(lang, 'quote_where', { place }) : '';
  const filename = `${q.docNo.replaceAll('/', '-')}-v${q.version}.pdf`;
  if (q.kind === 'works' && q.works) {
    // Pass 11, 2b.8: the trades and the total with GST; never our cost or the list rate.
    // Pass 13, 2.1: the optional lines are not in the total; they follow it with their amounts.
    const included = q.lines.filter((l) => !l.optional);
    const options = q.lines.filter((l) => l.optional);
    const trades = tradesOf(included).map((t) => TRADE_LABEL[t]);
    const n = included.length;
    const optionText = options.length
      ? shareText(lang, 'quote_optional', { list: options.map((l) => shareText(lang, 'quote_option', { description: l.description, amount: rupees(l.amountPaise) })).join('\n') })
      : '';
    const build = (named: string) => shareText(lang, 'quote_works', {
      client: q.lead.name,
      docNo: q.docNo!,
      version: q.version,
      trades: named,
      where,
      total: rupees(q.works!.totalPaise),
      items: shareText(lang, n === 1 ? 'quote_items_one' : 'quote_items_many', { n }),
      validTill: longDate(q.validUntil),
      company,
    }) + optionText;
    // Keep within the WhatsApp limit: drop trades from the end, saying how many are left out.
    let named = trades.join(', ');
    for (let keep = trades.length; keep > 0 && build(named).length > WHATSAPP_TEXT_LIMIT; keep--) {
      named = keep > 1
        ? shareText(lang, 'quote_more_trades', { list: trades.slice(0, keep - 1).join(', '), n: trades.length - keep + 1 })
        : shareText(lang, 'quote_trades_count', { n: trades.length });
    }
    const built = build(named);
    return { phone: q.lead.phone, text: built.length > WHATSAPP_TEXT_LIMIT ? clipShare(built, lang, WHATSAPP_TEXT_LIMIT) : built, filename, lang };
  }
  const rates = q.tiers.map((t) => `${TIER_LABEL[t.tier]} ${rupees(t.ratePaise)}`).join(', ');
  const text = shareText(lang, 'quote_turnkey', {
    client: q.lead.name,
    docNo: q.docNo,
    version: q.version,
    area: formatSqft(q.builtUpSqft),
    where,
    rates,
    validTill: longDate(q.validUntil),
    company,
  });
  return { phone: q.lead.phone, text: clipShare(text, lang), filename, lang };
}
