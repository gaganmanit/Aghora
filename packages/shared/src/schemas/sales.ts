import { z } from "zod";
import {
  AUTHORITY_STATUSES,
  BOOKING_STAGES,
  JV_APPROVAL_KINDS,
  JV_SHARE_MODELS,
  JV_STATUSES,
  LEAD_SOURCES,
  LEAD_STAGES,
  LOST_REASONS,
  MANUAL_ACTIVITY_KINDS,
  QUOTE_TIERS,
  RECEIPT_TDS_SECTIONS,
  SALE_PATHS,
  TRANCHE_KINDS,
  UNIT_KINDS,
  UNIT_SHARES,
  plotAreaSqft,
} from "../sales";
import { ERROR_MESSAGES } from "../messages";
import { dateSchema } from "./accounting";
import { bankSchema, gstinSchema, panSchema } from "./masters";
import { paymentStagesSchema } from "./stages";
import { QUOTATION_KINDS, TRADE_UNITS, TRADES, WORKS_MAX_LINES } from "../trades";
import { measureRowSchema } from "../works";

export { paymentStagesSchema };

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const bps = z.number().int().min(0).max(10000);
/** Up to ₹1,000 crore. */
const paise = z.number().int().min(0).max(10_000_000_000_000);
const phone = z.string().trim().regex(/^\+?\d{10,15}$/, "Phone must be 10 to 15 digits");
const email = z.string().trim().toLowerCase().email("Enter a valid email").max(150);
const stateCode = z.string().regex(/^[0-9]{2}$/, "State code must be 2 digits");

/** Area in sq ft as a decimal string (up to 3 decimals, above zero); plain numbers are accepted. */
export const areaSchema = z.preprocess(
  (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
  z
    .string()
    .trim()
    .regex(/^\d{1,9}(\.\d{1,3})?$/, "Area must be a number with up to 3 decimals")
    .refine((a) => Number(a) > 0, "Area must be above zero"),
);

// --- rate card ---------------------------------------------------------------------------------

export const specRowSchema = z.object({ label: text(60), value: text(300) }).strict();

/** Owner's edit of one tier on the rate card. */
export const tierUpdateSchema = z
  .object({
    ratePaise: z.number().int().min(100).max(100_000_000),
    tagline: z.string().trim().max(160).nullish(),
    specs: z.array(specRowSchema).min(1, "Give at least one specification").max(25),
    /** Our cost per sq ft, never printed (Pass 7, 2.2). Left out: unchanged; null: not known. */
    costRatePaise: z.number().int().min(0).max(100_000_000).nullish(),
  })
  .strict();
export type TierUpdate = z.infer<typeof tierUpdateSchema>;

// --- leads -------------------------------------------------------------------------------------

const leadFields = {
  name: text(120),
  phone,
  email: email.nullish(),
  location: text(200).nullish(),
  source: z.enum(LEAD_SOURCES),
  channelPartnerId: uuid.nullish(),
  /** Pass 13, 2.6: a referral lead may name the client who sent it. */
  referredByPartyId: uuid.nullish(),
  path: z.enum(SALE_PATHS).default("turnkey"),
  plotAreaSqft: areaSchema.nullish(),
  plotDimensions: text(60).nullish(),
  budgetPaise: paise.nullish(),
  tierInterest: z.enum(QUOTE_TIERS).nullish(),
  /** Unit leads: the development project they are interested in. */
  projectId: uuid.nullish(),
  assignedTo: uuid.nullish(),
  notes: text(2000).nullish(),
};

function leadRules(l: { source?: string; channelPartnerId?: string | null }, ctx: z.RefinementCtx): void {
  if (l.source === "channel_partner" && !l.channelPartnerId) {
    ctx.addIssue({ code: "custom", path: ["channelPartnerId"], message: "Choose the channel partner who brought the lead" });
  }
}

export const leadCreateSchema = z.object(leadFields).strict().superRefine(leadRules);
export type LeadCreate = z.infer<typeof leadCreateSchema>;

export const leadPatchSchema = z
  .object(leadFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type LeadPatch = z.infer<typeof leadPatchSchema>;

/**
 * Pass 8, 2.2: losing a lead needs `reasonCode` (the API answers LOST_REASON_REQUIRED without it);
 * the note is needed only for "Other".
 */
export const leadStageSchema = z
  .object({ stage: z.enum(LEAD_STAGES), reason: text(300).nullish(), reasonCode: z.enum(LOST_REASONS).nullish() })
  .strict()
  .superRefine((s, ctx) => {
    if (s.stage === "lost" && s.reasonCode === "other" && !s.reason) ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the lead was lost" });
  });

export const activityCreateSchema = z.object({ kind: z.enum(MANUAL_ACTIVITY_KINDS), body: text(2000) }).strict();

export const followUpCreateSchema = z
  .object({ dueDate: dateSchema, purpose: text(300), assignedTo: uuid.nullish() })
  .strict();
export type FollowUpCreate = z.infer<typeof followUpCreateSchema>;

/** Close a follow-up with what came of it, optionally booking the next one. */
export const followUpDoneSchema = z
  .object({ outcome: text(500).nullish(), next: followUpCreateSchema.nullish() })
  .strict();

// --- quotations --------------------------------------------------------------------------------

export const quoteFloorSchema = z.object({ name: text(40), areaSqft: areaSchema }).strict();
export const quoteExtraSchema = z
  .object({
    /** Pass 11, 2b.5: the line of the trade rate list this extra comes from; null when typed. */
    tradeRateId: uuid.nullish(),
    description: text(200),
    qty: areaSchema,
    unit: text(20),
    ratePaise: z.number().int().min(1).max(10_000_000_000),
  })
  .strict();
export type QuoteExtra = z.infer<typeof quoteExtraSchema>;

/**
 * Pass 11, 2b.3: one line of a works quotation. A line from the trade rate list names it; its
 * trade and unit then come from the list, and its description and rate are the quotation's
 * (the rate starts at the list's selling rate and may be changed here). A typed line names none.
 */
export const worksLineSchema = z
  .object({
    tradeRateId: uuid.nullish(),
    trade: z.enum(TRADES),
    description: text(200),
    unit: z.enum(TRADE_UNITS),
    qty: areaSchema,
    ratePaise: z.number().int().min(1, "Enter the rate").max(10_000_000_000),
    /** Pass 12, 1.2: the rows behind the quantity. With rows, the server takes the quantity from them. */
    measures: z.array(measureRowSchema).max(50, "Up to 50 rows on one line").optional(),
    /** Pass 13, 2.1: offered, not included in the total unless the client takes it at booking. */
    optional: z.boolean().optional(),
  })
  .strict();
export type WorksLine = z.infer<typeof worksLineSchema>;

/** What staff reviewed. The server still prices from its own rate card. */
const pricingBasisSchema = z.object({
  gstBps: bps,
  tiers: z.array(z.object({
    tier: z.enum(QUOTE_TIERS),
    label: z.string().min(1).max(100),
    tagline: z.string().max(160).nullable(),
    listRatePaise: z.number().int().min(100).max(100_000_000),
    specs: z.array(specRowSchema).max(25),
  }).strict()).length(3).refine((tiers) => new Set(tiers.map((t) => t.tier)).size === 3, "Each tier once"),
}).strict();
export type QuotationPricing = z.infer<typeof pricingBasisSchema>;

type PriceSource = {
  tier: (typeof QUOTE_TIERS)[number];
  label: string;
  tagline?: string | null;
  listRatePaise?: number;
  ratePaise?: number;
  specs: readonly { label: string; value: string }[];
};

/** Copy the printed fields in stable order. Negotiated prices do not change the list rate. */
export function quotationPricing(gstBps: number, tiers: readonly PriceSource[]): QuotationPricing {
  return {
    gstBps,
    tiers: QUOTE_TIERS.map((tier) => {
      const row = tiers.find((t) => t.tier === tier);
      const listRatePaise = row?.listRatePaise ?? row?.ratePaise;
      if (!row || listRatePaise == null) throw new Error("Missing rate for " + tier);
      return {
        tier, label: row.label, tagline: row.tagline ?? null, listRatePaise,
        specs: row.specs.map(({ label, value }) => ({ label, value })),
      };
    }),
  };
}

export function sameQuotationPricing(a: QuotationPricing, b: QuotationPricing): boolean {
  return JSON.stringify(quotationPricing(a.gstBps, a.tiers)) === JSON.stringify(quotationPricing(b.gstBps, b.tiers));
}

const quotationFields = {
  pricingBasis: pricingBasisSchema.optional(),
  quoteDate: dateSchema,
  validUntil: dateSchema,
  plotAreaSqft: areaSchema.nullish(),
  plotDimensions: text(60).nullish(),
  facing: text(30).nullish(),
  siteLocation: text(300).nullish(),
  /** A turnkey quotation's floors (at least one); none on a works quotation (Pass 11, 2b.3). */
  floors: z.array(quoteFloorSchema).max(10).default([]),
  /** The quoted rate of each tier (the list rate comes from the rate card). All three on a turnkey quotation, none on a works one. */
  tiers: z
    .array(z.object({ tier: z.enum(QUOTE_TIERS), ratePaise: z.number().int().min(100).max(100_000_000) }).strict())
    .max(3, "Price all three tiers")
    .refine((t) => new Set(t.map((x) => x.tier)).size === t.length, "Each tier once")
    .default([]),
  extras: z.array(quoteExtraSchema).max(30).default([]),
  /** Pass 11, 2b.3: a works quotation's priced lines (at least one); none on a turnkey quotation. */
  lines: z.array(worksLineSchema).max(WORKS_MAX_LINES, `Up to ${WORKS_MAX_LINES} lines on one quotation`).default([]),
  stages: paymentStagesSchema,
  terms: text(4000).nullish(),
  notes: text(1000).nullish(),
  /** Pass 12, 3.3: a works quotation for a land owner's own unit (a unit of the land owner's share). */
  forUnitId: uuid.nullish(),
  /** Pass 12, 3.11: a works quotation's defect repair months after completion (0 by default); none on turnkey. */
  defectMonths: z.number().int().min(0, "0 to 120 months").max(120, "0 to 120 months").nullish(),
};

function quoteRules(q: { quoteDate?: string; validUntil?: string; kind?: string; floors?: unknown[]; tiers?: unknown[]; lines?: unknown[]; forUnitId?: string | null; defectMonths?: number | null }, ctx: z.RefinementCtx): void {
  if (q.quoteDate && q.validUntil && q.validUntil < q.quoteDate) {
    ctx.addIssue({ code: "custom", path: ["validUntil"], message: "Valid-until cannot be before the quotation date" });
  }
  const floors = q.floors?.length ?? 0, tiers = q.tiers?.length ?? 0, lines = q.lines?.length ?? 0;
  if (q.kind === "works") {
    // Pass 11, 2b.3: priced lines, and no built-up area or tiers.
    if (lines === 0) ctx.addIssue({ code: "custom", path: ["lines"], message: "Add at least one line of work" });
    if (floors > 0 || tiers > 0) ctx.addIssue({ code: "custom", path: ["floors"], message: "A trade works quotation has no floors or tiers" });
  } else {
    if (floors === 0) ctx.addIssue({ code: "custom", path: ["floors"], message: "Add the built-up area of at least one floor" });
    if (tiers !== 3) ctx.addIssue({ code: "custom", path: ["tiers"], message: "Price all three tiers" });
    // Pass 13, 2.1: an optional line on a whole-house quotation is refused by the server (422 OPTIONAL_WORKS_ONLY).
    const optional = (q.lines ?? []).some((l) => (l as { optional?: boolean }).optional === true);
    if (lines > 0 && !optional) ctx.addIssue({ code: "custom", path: ["lines"], message: "A whole-house quotation has no trade lines; add them as extras" });
    if (q.forUnitId) ctx.addIssue({ code: "custom", path: ["forUnitId"], message: "Only a trade works quotation is for a land owner's unit" });
    if (q.defectMonths !== undefined && q.defectMonths !== null) ctx.addIssue({ code: "custom", path: ["defectMonths"], message: "The defect repair period of a house is in its agreement" });
  }
}

export const quotationCreateSchema = z
  .object({ leadId: uuid, kind: z.enum(QUOTATION_KINDS).default("turnkey"), ...quotationFields })
  .strict()
  .superRefine(quoteRules);
export type QuotationCreate = z.infer<typeof quotationCreateSchema>;

export const quotationPatchSchema = z
  .object({ ...quotationFields, expectedUpdatedAt: z.string().datetime() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).some((k) => k !== "expectedUpdatedAt" && k !== "pricingBasis"), "Nothing to update");
export type QuotationPatch = z.infer<typeof quotationPatchSchema>;

/** Pass 11, 2b.6: a turnkey quotation is accepted in one tier; a works quotation in whole, with no tier. */
export const quoteAcceptSchema = z.object({ tier: z.enum(QUOTE_TIERS).optional(), note: text(500).nullish() }).strict();
export const quoteDeclineSchema = z
  .object({ reason: text(500).nullish(), reasonCode: z.enum(LOST_REASONS).nullish() })
  .strict()
  .superRefine((s, ctx) => {
    if (s.reasonCode === "other" && !s.reason) ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the client declined" });
  });

// --- channel partners --------------------------------------------------------------------------

const partnerFields = {
  name: text(120),
  firmName: text(150).nullish(),
  phone,
  email: email.nullish(),
  pan: panSchema.nullish(),
  gstin: gstinSchema.nullish(),
  reraNo: text(60).nullish(),
  address: text(500).nullish(),
  bank: bankSchema.nullish(),
  /** Overrides setting `sales.commission_bps` for this partner. */
  commissionBps: bps.nullish(),
  active: z.boolean().optional(),
};
export const channelPartnerCreateSchema = z.object(partnerFields).strict();
export type ChannelPartnerCreate = z.infer<typeof channelPartnerCreateSchema>;
export const channelPartnerPatchSchema = z
  .object(partnerFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");

// --- units -------------------------------------------------------------------------------------

const feetSchema = (decimals: 2 | 3) =>
  z.preprocess(
    (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : v),
    z
      .string()
      .trim()
      .regex(decimals === 3 ? /^\d{1,6}(\.\d{1,3})?$/ : /^\d{1,4}(\.\d{1,2})?$/, `Feet must be a number with up to ${decimals} decimals`)
      .refine((a) => Number(a) > 0, "Feet must be above zero"),
  );

const unitFields = {
  unitNo: text(30),
  unitType: text(40),
  block: text(30).nullish(),
  floor: text(20).nullish(),
  /** Pass 13, 2.7: a plot with length and breadth may leave the area out; it is length × breadth. */
  areaSqft: areaSchema.optional(),
  carpetAreaSqft: areaSchema.nullish(),
  ratePaise: z.number().int().min(1).max(100_000_000),
  otherChargesPaise: paise.default(0),
  facing: text(30).nullish(),
  notes: text(500).nullish(),
  /** Pass 13, 2.7: flat, house, plot or shop; the plot fields are for a plot only. */
  kind: z.enum(UNIT_KINDS).default("flat"),
  plotLengthFt: feetSchema(3).nullish(),
  plotBreadthFt: feetSchema(3).nullish(),
  roadWidthFt: feetSchema(2).nullish(),
  corner: z.boolean().default(false),
  khasraNo: text(60).nullish(),
};

type UnitShape = {
  kind?: (typeof UNIT_KINDS)[number];
  areaSqft?: string;
  plotLengthFt?: string | null;
  plotBreadthFt?: string | null;
  roadWidthFt?: string | null;
  corner?: boolean;
  khasraNo?: string | null;
};

/**
 * Pass 13, 2.7: the plot fields only on a plot, and a plot's area is its length × breadth (left
 * out, it is worked out). `requireArea`: a new unit needs its area (or a plot's two sides).
 */
export function unitRule(u: UnitShape, ctx: z.RefinementCtx, requireArea = true): void {
  if (u.kind !== "plot" && (u.plotLengthFt || u.plotBreadthFt || u.roadWidthFt || u.khasraNo || u.corner)) {
    ctx.addIssue({ code: "custom", path: ["kind"], message: ERROR_MESSAGES.PLOT_FIELDS_ONLY_FOR_PLOT });
  }
  // A side that is not yet a number has its own message; the area is checked once both are.
  const feet = (v: string | null | undefined) => typeof v === "string" && /^\d{1,9}(\.\d{1,3})?$/.test(v.trim());
  if (u.plotLengthFt && u.plotBreadthFt) {
    if (!feet(u.plotLengthFt) || !feet(u.plotBreadthFt)) return;
    const area = plotAreaSqft(u.plotLengthFt, u.plotBreadthFt);
    if (u.areaSqft !== undefined && Number(u.areaSqft) !== Number(area)) ctx.addIssue({ code: "custom", path: ["areaSqft"], message: ERROR_MESSAGES.PLOT_AREA_NOT_LENGTH_BREADTH(area) });
  } else if (requireArea && u.areaSqft === undefined) {
    ctx.addIssue({ code: "custom", path: ["areaSqft"], message: ERROR_MESSAGES.UNIT_AREA_REQUIRED });
  }
}

/** The area a unit is stored with: a plot's length × breadth when both are given, else the area entered. */
export function unitAreaOf(u: { areaSqft?: string; plotLengthFt?: string | null; plotBreadthFt?: string | null }): string | undefined {
  return u.plotLengthFt && u.plotBreadthFt ? plotAreaSqft(u.plotLengthFt, u.plotBreadthFt) : u.areaSqft;
}

export const unitCreateSchema = z
  .object({ projectId: uuid, ...unitFields })
  .strict()
  .superRefine((u, ctx) => unitRule(u, ctx));
export type UnitCreate = z.infer<typeof unitCreateSchema>;
export const unitBulkSchema = z
  .object({ projectId: uuid, units: z.array(z.object(unitFields).strict().superRefine((u, ctx) => unitRule(u, ctx))).min(1).max(500) })
  .strict()
  .refine((b) => new Set(b.units.map((u) => u.unitNo.toUpperCase())).size === b.units.length, "Unit numbers must be unique");
export const unitPatchSchema = z
  .object({ ...unitFields, share: z.enum(UNIT_SHARES), landownerNote: text(300).nullish() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");

// --- bookings ----------------------------------------------------------------------------------

/** The buyer or client: an existing client party, or a new one to create. */
export const bookingClientSchema = z.union([
  z.object({ partyId: uuid }).strict(),
  z
    .object({
      name: text(150),
      phone: phone.nullish(),
      pan: panSchema.nullish(),
      gstin: gstinSchema.nullish(),
      stateCode: stateCode.nullish(),
      address: text(500).nullish(),
    })
    .strict(),
]);
export type BookingClient = z.infer<typeof bookingClientSchema>;

const bookingCommon = {
  client: bookingClientSchema,
  leadId: uuid.nullish(),
  channelPartnerId: uuid.nullish(),
  bookingDate: dateSchema,
  /** Consideration before GST. */
  agreementValuePaise: paise.refine((p) => p > 0, "Enter the agreement value"),
  gstBps: bps,
  /** Token / EOI amount the buyer pays to hold the unit (recorded through a receipt voucher). */
  tokenAmountPaise: paise.nullish(),
  holdUntil: dateSchema.nullish(),
  stages: paymentStagesSchema,
  notes: text(1000).nullish(),
};

/** A unit sale from our own or JV development. */
export const unitBookingCreateSchema = z.object({ unitId: uuid, ...bookingCommon }).strict();
export type UnitBookingCreate = z.infer<typeof unitBookingCreateSchema>;

/** A won turnkey lead becomes a client, a project and a booking with its payment schedule. */
export const leadConvertSchema = z
  .object({
    quotationId: uuid,
    /** The accepted tier; none for a trade works quotation (Pass 11, 2b.6). */
    tier: z.enum(QUOTE_TIERS).optional(),
    client: bookingClientSchema,
    /** Pass 12, 3.3: none for a land owner's works quotation, which is booked in the unit's project. */
    project: z.object({ code: text(30), name: text(150), siteAddress: text(500), stateCode }).strict().optional(),
    channelPartnerId: uuid.nullish(),
    bookingDate: dateSchema,
    agreementRevision: z.number().int().positive().optional(),
    /** Default: the accepted tier's value before GST, or a works quotation's total before GST. */
    agreementValuePaise: paise.refine((p) => p > 0, "Enter the contract value").nullish(),
    tokenAmountPaise: paise.nullish(),
    /** The construction agreement is signed now (else the booking starts as a pre-booking). */
    agreementDate: dateSchema.nullish(),
    notes: text(1000).nullish(),
    /** Pass 12, 2.6: the owner (users.manage) assigns the project's supervisor at conversion. */
    supervisorUserId: uuid.nullish(),
    /** Pass 13, 2.1: the optional lines of a works quotation the client took (none by default). */
    chosenOptionalLineIds: z.array(uuid).max(100).optional(),
  })
  .strict();
export type LeadConvert = z.infer<typeof leadConvertSchema>;

export const agreementSchema = z.object({ agreementDate: dateSchema }).strict();
export const bookingCancelSchema = z.object({ reason: text(500) }).strict();
export const holdExtendSchema = z.object({ holdUntil: dateSchema }).strict();
export const registerSaleSchema = z.object({ registeredOn: dateSchema, note: text(300).nullish() }).strict();

/** Money received from the client: becomes a draft receipt voucher for the accountant. */
const bookingMoneyRequest = { requestId: uuid.optional(), expectedOperatorId: uuid.optional() };
const hasMoneyOperator = (v: { requestId?: string; expectedOperatorId?: string }) => !v.requestId || !!v.expectedOperatorId;
const operatorRequired = { message: "Confirm the original operator", path: ["expectedOperatorId"] };
export const bookingReceiptSchema = z
  .object({
    ...bookingMoneyRequest,
    /** Pass 13, 2.8: pass_through is the buyer's money for stamp duty or registry, kept out of the price. */
    kind: z.enum(["token", "payment", "pass_through"]),
    date: dateSchema,
    cashBankAccountId: uuid,
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
    narration: text(300).nullish(),
    /** TDS the client deducted, within the gross amount (Pass 7, 2.6). */
    tdsPaise: paise.optional(),
    tdsSection: z.enum(RECEIPT_TDS_SECTIONS).optional(),
    /** Pass 8, 2.3: the cheque or UTR number, kept on the receipt voucher. */
    instrumentRef: z.string().trim().min(1).max(40).nullish(),
  })
  .strict()
  .refine(hasMoneyOperator, operatorRequired);
export type BookingReceiptInput = z.infer<typeof bookingReceiptSchema>;

/** Pass 13, 2.8: a charge paid for the buyer, on the buyer's written authority filed in Documents. */
export const passThroughCreateSchema = z
  .object({
    what: z.string().trim().min(3, "Say what it is, e.g. Stamp duty").max(120),
    paidTo: z.string().trim().min(3, "Say who it is paid to, e.g. Sub-registrar, Bhopal").max(120),
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
    authorityDocumentId: uuid,
  })
  .strict();
export type PassThroughCreate = z.infer<typeof passThroughCreateSchema>;
export const passThroughPaySchema = z.object({ date: dateSchema, cashBankAccountId: uuid }).strict();

export const demandCreateSchema = z.object({
  invoiceDate: dateSchema,
  dueDate: dateSchema.nullish(),
  /** Why the stage is demanded before the site recorded it as done (Pass 7, 2.5). */
  earlyReason: z.string().max(300).optional(),
}).strict();
export const advanceAdjustSchema = z.object({
  ...bookingMoneyRequest, date: dateSchema, amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
}).strict().refine(hasMoneyOperator, operatorRequired);

/** Pays an approved commission: a draft payment voucher for the accountant. */
export const commissionPaySchema = z.object({
  date: dateSchema,
  cashBankAccountId: uuid,
  // Older clients can still pay unchanged active bookings.
  expected: z.object({
    operatorId: uuid,
    bookingId: uuid,
    bookingStage: z.enum(BOOKING_STAGES),
    netPaise: paise,
    cancelledVoucherId: uuid.nullable(),
  }).strict().optional(),
}).strict();

// --- JV land -----------------------------------------------------------------------------------

export const landownerSchema = z
  .object({
    name: text(120),
    phone: phone.nullish(),
    pan: panSchema.nullish(),
    address: text(500).nullish(),
    /** This owner's part of the landowners' share. */
    shareBps: bps,
  })
  .strict();

export const trancheInputSchema = z
  .object({
    name: text(120),
    kind: z.enum(TRANCHE_KINDS),
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
    dueDate: dateSchema.nullish(),
    /** Approvals that must be signed off before this tranche can be paid. */
    requires: z.array(z.enum(JV_APPROVAL_KINDS)).max(11).default([]),
  })
  .strict();
export type TrancheInput = z.infer<typeof trancheInputSchema>;

const jvFields = {
  name: text(150),
  village: text(120),
  tehsil: text(80).nullish(),
  district: text(80),
  khasraNos: text(300),
  areaSqft: areaSchema,
  shareModel: z.enum(JV_SHARE_MODELS),
  /** Landowners' share of the built area or revenue; the firm keeps the rest. */
  ownerShareBps: bps,
  depositPaise: paise.default(0),
  advancePaise: paise.default(0),
  agreementDate: dateSchema.nullish(),
  status: z.enum(JV_STATUSES).default("negotiation"),
  projectId: uuid.nullish(),
  notes: text(2000).nullish(),
  landowners: z
    .array(landownerSchema)
    .min(1, "Add the landowner")
    .max(20)
    .superRefine((owners, ctx) => {
      const total = owners.reduce((s, o) => s + o.shareBps, 0);
      if (total !== 10000) ctx.addIssue({ code: "custom", message: `Landowners' shares must total 100% (now ${total / 100}%)` });
    }),
};

export const jvCreateSchema = z
  .object({ ...jvFields, tranches: z.array(trancheInputSchema).max(30).default([]) })
  .strict();
export type JvCreate = z.infer<typeof jvCreateSchema>;
export const jvPatchSchema = z
  .object(jvFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type JvPatch = z.infer<typeof jvPatchSchema>;

export const jvApprovalPatchSchema = z
  .object({
    authorityStatus: z.enum(AUTHORITY_STATUSES),
    authority: text(120).nullish(),
    refNo: text(80).nullish(),
    appliedOn: dateSchema.nullish(),
    grantedOn: dateSchema.nullish(),
    validUntil: dateSchema.nullish(),
    notes: text(1000).nullish(),
  })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export const jvApprovalCreateSchema = z.object({ kind: z.enum(JV_APPROVAL_KINDS), label: text(120).nullish() }).strict();

export const tranchePaySchema = z
  .object({
    expectedOperatorId: uuid.optional(),
    requestId: uuid.optional(),
    date: dateSchema,
    cashBankAccountId: uuid,
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
    narration: text(300).nullish(),
  })
  .strict();

// --- Pass 8, Group 2 ---------------------------------------------------------------------------

/** 2.1: extra work the client asked for after the agreement, before GST. */
/**
 * Pass 12, 3.1: one line of an extra by quantity. A list line names `tradeRateId` and takes its
 * trade, unit, SAC, GST and our cost from the list (the rate starts at the list's selling rate and
 * may be changed); a reduction names the job line it lowers (`qty` is how much less, written as a
 * positive number) and takes that line's trade, unit and rate; a typed line gives trade, unit and rate.
 */
export const bookingExtraLineSchema = z
  .object({
    tradeRateId: uuid.nullish(),
    reducesJobLineId: uuid.nullish(),
    trade: z.enum(TRADES).nullish(),
    description: text(200),
    unit: z.enum(TRADE_UNITS).nullish(),
    qty: areaSchema,
    ratePaise: z.number().int().min(1, "Enter the rate").max(10_000_000_000).nullish(),
  })
  .strict();
export type BookingExtraLineInput = z.infer<typeof bookingExtraLineSchema>;

export const bookingExtraCreateSchema = z
  .object({
    description: z.string().trim().min(3, "Describe the extra work in a few words").max(300),
    /** A lump sum, as before 3.1; an extra by quantity gives `lines` instead and its amount is their sum. */
    amountPaise: paise.refine((p) => p > 0, "Enter the amount").optional(),
    /** Pass 9, 2.5: the client choice whose upgrade this extra bills. */
    choiceId: uuid.optional(),
    /** Pass 12, 3.1: lines by quantity, 1 to 30. */
    lines: z.array(bookingExtraLineSchema).min(1, "Add at least one line").max(30, "Up to 30 lines on one extra").optional(),
  })
  .strict()
  .refine((v) => v.amountPaise !== undefined || v.lines !== undefined, { message: "Enter the amount", path: ["amountPaise"] });
export type BookingExtraCreate = z.infer<typeof bookingExtraCreateSchema>;
export const bookingExtraAgreeSchema = z
  .object({
    note: z.string().trim().min(5, "Say how the client agreed, in at least 5 characters").max(500),
    /** The Documents entry holding the client's WhatsApp reply. */
    documentId: uuid.nullish(),
    /** Pass 12, 3.2: on a project with a RERA number, whether the extra changes the sanctioned plan or specification. */
    planChange: z.boolean().nullish(),
    /** Pass 12, 3.2: the allottee's signed consent and the architect's or engineer's note (Documents). */
    consentDocumentId: uuid.nullish(),
    architectNoteDocumentId: uuid.nullish(),
  })
  .strict();
export const bookingExtraWithdrawSchema = z.object({ reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300) }).strict();
export const bookingExtraDemandSchema = z.object({ invoiceDate: dateSchema, dueDate: dateSchema.nullish() }).strict();

/** 2.5: a development project's RERA number and the bank ledger that holds 70% (owner only). */
export const projectReraSchema = z
  .object({
    reraNo: z.string().trim().min(1).max(60).nullable(),
    reraAccountId: uuid.nullable(),
    /** Pass 9, 2.6: the day the account was designated (today when first chosen, unless given). */
    reraAccountFrom: dateSchema.nullish(),
    /** Pass 9, 2.6: why the date changes (needed when it does). */
    reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300).nullish(),
    /** Pass 11, 2.5: why the project is exempt from RERA registration, instead of a number. */
    exemptReason: z.string().trim().min(10, "Say why, in at least 10 characters").max(300, "Keep it under 300 characters").nullish(),
    /** Pass 11, 2.5: the filed paper for the exemption (Documents, on this project). */
    exemptDocumentId: uuid.nullish(),
  })
  .strict();

// --- Pass 9, Group 2 --------------------------------------------------------------------------

/** 2.3: the site milestones that finish a client stage (1 to 5 from the project's list), or null for the name match. */
export const stageSiteLinkSchema = z
  .object({ siteMilestones: z.array(text(200)).min(1, "Choose at least one milestone").max(5, "Choose at most five milestones").nullable() })
  .strict();
export type StageSiteLink = z.infer<typeof stageSiteLinkSchema>;

/** 2.5: an open client choice as the office edits it. */
export const bookingChoiceUpdateSchema = z
  .object({
    name: text(80),
    neededBy: dateSchema.nullable(),
    /** Allowance per unit, before GST; null: none in the tier. */
    allowanceRatePaise: paise.refine((p) => p > 0, "Enter the allowance, or leave it blank").nullish(),
    allowanceUnit: text(20).nullish(),
    qty: areaSchema.nullish(),
  })
  .strict();
export type BookingChoiceUpdate = z.infer<typeof bookingChoiceUpdateSchema>;
/** 2.5: the client's choice, with the reply filed in Documents (owner ruling 5). */
export const bookingChoiceChooseSchema = z
  .object({
    choice: z.string().trim().min(2, "Say what the client chose").max(300),
    /** Per allowance unit, before GST. */
    chosenRatePaise: paise.nullish(),
    replyDocumentId: uuid,
  })
  .strict();
export type BookingChoiceChoose = z.infer<typeof bookingChoiceChooseSchema>;
export const bookingChoiceWithdrawSchema = z.object({ reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300) }).strict();

// --- Pass 10, Group 2 -------------------------------------------------------------------------

/**
 * 2.1: the booking's dates as the office records them. A field left out stays as it is; null
 * clears it. A revised completion date needs a note of 5 to 300 characters (checked by the API,
 * REVISED_DATE_NEEDS_NOTE), and actual dates cannot be in the future (DATE_IN_FUTURE).
 */
export const bookingDatesSchema = z
  .object({
    actualStartOn: dateSchema.nullish(),
    actualCompletionOn: dateSchema.nullish(),
    revisedCompletionOn: dateSchema.nullish(),
    revisedNote: z.string().max(1000).nullish(),
  })
  .strict();
export type BookingDatesInput = z.infer<typeof bookingDatesSchema>;

/** 2.2: the sales credit note series (CN/26-27/00001), numbered on approval. */
export const SALES_CREDIT_NOTE_PREFIX = "CN";

/** 2.2: a credit the client earns for omitted or downgraded work, before GST. */
export const bookingCreditCreateSchema = z
  .object({
    description: z.string().trim().min(3, "Describe the work left out or changed, in a few words").max(300),
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
  })
  .strict();
export type BookingCreditCreate = z.infer<typeof bookingCreditCreateSchema>;
/** 2.2: the client's signed change, filed in Documents (the client's or the project's). */
export const bookingCreditAgreeSchema = z.object({ agreedDocumentId: uuid.nullish() }).strict();
export const bookingCreditWithdrawSchema = z.object({ reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300) }).strict();

/** 2.3: the final account as the office saves it: floors measured jointly, and the rate per sq ft before GST. */
export const finalAccountSaveSchema = z
  .object({
    floors: z.array(z.object({ name: text(80), areaSqft: areaSchema }).strict()).min(1, "Add at least one floor").max(20),
    ratePaise: paise.refine((p) => p > 0, "Enter the rate"),
    /** Why the rate differs from the agreed one (FINAL_RATE_NEEDS_NOTE when it does and this is empty). */
    rateNote: z.string().trim().max(300).nullish(),
    measurementDocumentId: uuid.nullish(),
  })
  .strict();
export type FinalAccountSave = z.infer<typeof finalAccountSaveSchema>;
export const finalAccountSignSchema = z.object({ signedDocumentId: uuid.nullish(), signedOn: dateSchema }).strict();
export const finalAccountReopenSchema = z.object({ reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300) }).strict();
/**
 * Pass 13 T-1: POST /api/bookings/:id/works-final-account/old-invoices/check. The owner checks the
 * named old invoices of the client in the approved opening, once, and says why signing does not bill
 * their work again. The same request id again returns the first check.
 */
export const worksOldInvoiceCheckSchema = z
  .object({
    openingRowIds: z
      .array(uuid)
      .min(1, "Choose the old invoices you checked")
      .max(50)
      .refine((ids) => new Set(ids.map((x) => x.toLowerCase())).size === ids.length, "Each invoice once"),
    reason: z.string().trim().min(5, "Say why, in at least 5 characters").max(300),
    requestId: uuid,
  })
  .strict();
export type WorksOldInvoiceCheck = z.infer<typeof worksOldInvoiceCheckSchema>;

/** 2.4: a client's TDS line as seen in Form 168 (earlier 26AS). */
export const clientTdsSeenSchema = z
  .object({
    seenOn: dateSchema,
    seenPaise: paise.refine((p) => p > 0, "Enter the amount seen"),
    note: z.string().trim().max(300).nullish(),
  })
  .strict();
export type ClientTdsSeen = z.infer<typeof clientTdsSeenSchema>;

/** 2.5: the typed estimate of the cost to finish a turnkey booking, at 31 March. */
export const wipEstimateSchema = z.object({ toFinishPaise: paise }).strict();
export type WipEstimate = z.infer<typeof wipEstimateSchema>;

// --- Pass 11, 2.3: stage money taken before the ERP ---------------------------------------------

/** A row of the opening's client stages section: a stage demanded before the ERP, or money received with no demand. */
export const CLIENT_STAGE_KINDS = ["stage", "advance"] as const;
export type ClientStageKind = (typeof CLIENT_STAGE_KINDS)[number];

/**
 * The `ref` of a client stages row. `stage`: what was demanded and what of it was received
 * (the row posts the unpaid part to 1130 as an old due); `advance`: received with no demand
 * (posts to 2160). The proof is filed in Documents on the client or the project.
 */
export const clientStageRefSchema = z
  .object({
    bookingId: uuid,
    stageId: uuid.nullable(),
    kind: z.enum(CLIENT_STAGE_KINDS),
    demandedPaise: paise,
    receivedPaise: paise,
    proofDocumentId: uuid,
  })
  .strict();
export type ClientStageRef = z.infer<typeof clientStageRefSchema>;

/** Shown beside money taken before the ERP. */
export const BEFORE_ERP_CA_NOTE = "Whether that money was taxed and how it is carried: CA to confirm.";

/**
 * Pass 11, 2.6: a land payment (JV tranche) made before the ERP, a row of the opening's JV tranches
 * section. The amount is the row's debit on 1400 or 1410, like a payment made in the app.
 */
export const jvTrancheRefSchema = z
  .object({
    trancheId: uuid,
    paidOn: dateSchema,
    reference: z.string().trim().min(1, "Enter the cheque or transfer reference").max(60),
    proofDocumentId: uuid,
  })
  .strict();
export type JvTrancheRef = z.infer<typeof jvTrancheRefSchema>;

/** Shown on a land payment made before the ERP: it was recorded without the tranche's approvals gate. */
export const PAID_BEFORE_ERP_NOTE = "Paid before the ERP; approvals not checked";

// --- Pass 12, 1.3: copy a works quotation to another lead ---------------------------------------

export const quoteCopySchema = z.object({ leadId: uuid }).strict();
export type QuoteCopy = z.infer<typeof quoteCopySchema>;

// --- Pass 12, 3.11: the defect repair period on a works quotation ------------------------------

/** The terms line a works quotation prints for its defect repair months (null: made before, prints nothing). */
export function defectTermsLine(months: number | null | undefined): string | null {
  if (months === null || months === undefined) return null;
  return months === 0 ? "No defect repair period is offered." : `Defect repair: ${months} ${months === 1 ? "month" : "months"} after completion.`;
}

/**
 * Pass 13, 2.4 (research B2): a call about an unpaid demand. A promise is a date and an amount
 * together; the next call date is optional. The request id makes a resend after a dropped
 * connection save once.
 */
export const collectionNoteSchema = z
  .object({
    note: text(1000),
    promisedOn: dateSchema.nullish(),
    promisedPaise: z.number().int().positive().max(10_000_000_000_000).nullish(),
    nextCallOn: dateSchema.nullish(),
    requestId: uuid.optional(),
  })
  .superRefine((v, ctx) => {
    if (!!v.promisedOn !== !!v.promisedPaise) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [v.promisedOn ? "promisedPaise" : "promisedOn"],
        message: "A promise needs both the date and the amount",
      });
    }
  });
export type CollectionNoteInput = z.infer<typeof collectionNoteSchema>;

/** Pass 13, 2.5 (research B3): a client's cheque or demand draft received at the office. */
export const chequeCreateSchema = z
  .object({
    bookingId: uuid,
    kind: z.enum(["cheque", "dd"]).default("cheque"),
    number: z.string().trim().regex(/^[0-9]{6,10}$/, "Enter the 6-digit cheque number"),
    drawnOn: text(80),
    chequeDate: dateSchema,
    amountPaise: paise.refine((p) => p > 0, "Enter the amount"),
    requestId: uuid.optional(),
  })
  .strict();
export type ChequeCreateInput = z.infer<typeof chequeCreateSchema>;

/** Pass 13, 2.5: paying a cheque in makes the booking receipt (a draft voucher) dated the deposit day. */
export const chequeDepositSchema = z
  .object({
    depositedOn: dateSchema,
    cashBankAccountId: uuid,
    kind: z.enum(["token", "payment"]).default("payment"),
    requestId: uuid.optional(),
  })
  .strict();

/** Pass 13, 2.5: a cheque the bank sent back, with the day and the bank's reason. */
export const chequeReturnSchema = z
  .object({
    returnedOn: dateSchema,
    reason: text(200),
  })
  .strict();
