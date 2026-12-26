import { formatINR, roundDiv } from "./money";
import { daysBetween } from "./schemas/inventory";
import { amountInWords } from "./words";
import { periodLabel, TDS_SECTION_393_NOTE } from "./compliance";

/**
 * Sales, quotations, bookings and JV land: constants and the money maths the API and the web
 * share. Areas are decimal strings in square feet (up to 3 decimals, like quantities); money is
 * integer paise; rates and shares are basis points (100 = 1%).
 */

// --- tiers -------------------------------------------------------------------------------------

/** The three construction tiers, cheapest first. Never "Budget" or "Platinum". */
export const QUOTE_TIERS = ["essential", "smart", "premium"] as const;
export type QuoteTier = (typeof QUOTE_TIERS)[number];
export const TIER_LABEL: Record<QuoteTier, string> = { essential: "Essential", smart: "Smart", premium: "Premium" };

/** The rows of every tier's specification sheet, in print order. */
export const SPEC_KEYS = [
  "structure",
  "brick",
  "cement",
  "steel",
  "flooring",
  "sanitary",
  "electrical",
  "paint",
  "doors_windows",
] as const;
export type SpecKey = (typeof SPEC_KEYS)[number];
export const SPEC_LABEL: Record<SpecKey, string> = {
  structure: "Structure",
  brick: "Walls (brick work)",
  cement: "Cement",
  steel: "Steel",
  flooring: "Flooring tiles",
  sanitary: "Sanitary and CP fittings",
  electrical: "Electrical",
  paint: "Paint",
  doors_windows: "Doors and windows",
};

/** Client rate card printed 11 Dec 2026 (Gaggan): per sq ft of built-up area, before GST. */
export const DEFAULT_TIER_RATES_PAISE: Record<QuoteTier, number> = { essential: 145_000, smart: 155_000, premium: 170_000 };

/**
 * Starting specification sheets. Editable on the rate card; these are first-draft wordings for
 * the owner to correct, not commitments. Tiles carry a rupee allowance per sq ft.
 */
export const DEFAULT_TIER_SPECS: Record<QuoteTier, Record<SpecKey, string>> = {
  essential: {
    structure: "RCC framed structure, M20 concrete, to the structural drawings",
    brick: "Fly-ash bricks: 9 in outer walls, 4.5 in partition walls",
    cement: "PPC cement (UltraTech, ACC or equal)",
    steel: "Fe 500 TMT bars, ISI marked",
    flooring: "Vitrified tiles, allowance ₹45 per sq ft",
    sanitary: "Parryware or Hindware sanitary ware, standard CP fittings",
    electrical: "ISI FR copper wiring, Anchor Roma or equal modular switches",
    paint: "Inside: putty and tractor emulsion; outside: weather-proof exterior emulsion",
    doors_windows: "Main door: sal wood frame with flush shutter; aluminium sliding windows",
  },
  smart: {
    structure: "RCC framed structure, M25 concrete, design checked by a structural engineer",
    brick: "First-class red clay bricks: 9 in outer walls, 4.5 in partition walls",
    cement: "OPC 53 / PPC cement (UltraTech or ACC)",
    steel: "Fe 500D TMT bars (Jindal Panther, Kamdhenu or equal)",
    flooring: "Vitrified tiles, allowance ₹65 per sq ft",
    sanitary: "Cera or Hindware Italian sanitary ware, Jaquar Continental CP fittings",
    electrical: "Havells FRLS copper wiring, Legrand or Havells modular switches",
    paint: "Inside: putty and premium emulsion (Asian Paints Apcolite); outside: Apex Ultima",
    doors_windows: "Main door: teak frame, laminated flush doors; UPVC sliding windows",
  },
  premium: {
    structure: "RCC framed structure, M25 concrete, earthquake-resistant detailing, soil test included",
    brick: "AAC blocks or first-class red bricks with RCC bands",
    cement: "OPC 53 cement (UltraTech or ACC), ready-mix for slabs",
    steel: "Fe 550D TMT bars (Tata Tiscon or JSW Neosteel)",
    flooring: "Large-format vitrified or granite, allowance ₹100 per sq ft",
    sanitary: "Jaquar or Kohler sanitary ware and CP fittings, concealed cisterns",
    electrical: "Finolex FRLS copper wiring, Schneider or Legrand premium modular switches",
    paint: "Inside: putty and luxury emulsion (Asian Paints Royale); outside: Apex Ultima Protek",
    doors_windows: "Main door: teak frame and teak panel door; UPVC windows with mosquito mesh",
  },
};

// --- client choices (Pass 9, 2.5) ----------------------------------------------------------------

/** The specification rows a client chooses after booking, in order. */
export const CHOICE_SPEC_KEYS = ["flooring", "sanitary", "electrical", "paint", "doors_windows"] as const satisfies readonly SpecKey[];
export const CHOICE_STATUSES = ["open", "chosen", "withdrawn"] as const;
export type ChoiceStatus = (typeof CHOICE_STATUSES)[number];
export const CHOICE_STATUS_LABEL: Record<ChoiceStatus, string> = { open: "Waiting for the client", chosen: "Chosen", withdrawn: "Withdrawn" };
/** Days before Needed by that an open choice escalates. */
export const CHOICE_DUE_DAYS = 5;

/** "Vitrified tiles, allowance ₹45 per sq ft" → { ratePaise: 4500, unit: "sq ft" }; null when the line names none. */
export function specAllowance(spec: string | null | undefined): { ratePaise: number; unit: string } | null {
  const m = /allowance\s*(?:of\s*)?(?:₹|rs\.?\s*)\s*([\d,]+(?:\.\d{1,2})?)\s*(?:per|\/)\s*([a-z][a-z .]*[a-z])/i.exec(spec ?? "");
  if (!m) return null;
  const [rupees, paise = ""] = m[1]!.replace(/,/g, "").split(".");
  return { ratePaise: Number(rupees) * 100 + Number(paise.padEnd(2, "0")), unit: m[2]!.trim().toLowerCase() };
}

/**
 * What a choice costs over its allowance, before GST: (chosen rate − allowance rate) × quantity,
 * rounded to the paisa; 0 within the allowance; null while any of the three is missing.
 */
export function choiceUpgradePaise(allowanceRatePaise: number | null | undefined, chosenRatePaise: number | null | undefined, qty: string | null | undefined): number | null {
  if (allowanceRatePaise == null || chosenRatePaise == null || qty == null) return null;
  if (chosenRatePaise <= allowanceRatePaise) return 0;
  return areaValuePaise(qty, chosenRatePaise - allowanceRatePaise);
}

// --- CRM ---------------------------------------------------------------------------------------

export const LEAD_STAGES = ["new", "contacted", "site_visit", "quoted", "negotiation", "won", "lost"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_STAGE_LABEL: Record<LeadStage, string> = {
  new: "New",
  contacted: "Contacted",
  site_visit: "Site visit",
  quoted: "Quoted",
  negotiation: "Negotiation",
  won: "Won",
  lost: "Lost",
};
/** Stages a lead is still being worked in. */
export const OPEN_LEAD_STAGES: readonly LeadStage[] = ["new", "contacted", "site_visit", "quoted", "negotiation"];

export const LEAD_SOURCES = ["walk_in", "referral", "website", "social", "channel_partner", "hoarding", "phone", "other"] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  walk_in: "Walk-in",
  referral: "Referral",
  website: "Website enquiry",
  social: "Social media",
  channel_partner: "Channel partner",
  hoarding: "Hoarding / banner",
  phone: "Phone enquiry",
  other: "Other",
};

/** Turnkey: build on the client's own plot. Unit: buy a unit in one of our developments. */
export const SALE_PATHS = ["turnkey", "unit"] as const;
export type SalePath = (typeof SALE_PATHS)[number];

export const ACTIVITY_KINDS = ["note", "call", "whatsapp", "meeting", "site_visit", "email", "stage", "quote", "follow_up", "booking"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
/** Kinds a person logs by hand (the rest are written by the system). */
export const MANUAL_ACTIVITY_KINDS = ["note", "call", "whatsapp", "meeting", "site_visit", "email"] as const;

export const FOLLOW_UP_STATUSES = ["open", "done", "cancelled"] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

// --- quotations --------------------------------------------------------------------------------

/** What happened to an approved quotation with the client. */
/** Days after sending a quotation that a call is booked for the lead's owner (Pass 7, 2.3). */
export const QUOTE_FOLLOW_UP_DAYS = 3;

export const QUOTE_OUTCOMES = ["accepted", "declined", "superseded"] as const;
export type QuoteOutcome = (typeof QUOTE_OUTCOMES)[number];

export const QUOTATION_PREFIX = "QT";
export const LEAD_PREFIX = "LD";
export const BOOKING_PREFIX = "BK";
/** Journal entries that book channel partner commission. */
export const COMMISSION_PREFIX = "CM";
export const JV_AGREEMENT_PREFIX = "JVL";
/** Sign-off number of a JV approval (checklist item) once the owner signs. */
export const JV_SIGNOFF_PREFIX = "JVC";

/** A payment stage: a name and its share in basis points; a schedule totals 10000 (100%). */
export interface PaymentStage {
  name: string;
  bps: number;
}

/**
 * Default construction-linked schedule. The rate card of 11 Dec 2026 lists the first eight
 * (90% in all); "Handover" carries the last 10% so the schedule totals 100%. Owner to confirm.
 */
export const DEFAULT_PAYMENT_STAGES: readonly PaymentStage[] = [
  { name: "Advance", bps: 1000 },
  { name: "Plinth", bps: 500 },
  { name: "Slab", bps: 1500 },
  { name: "Brick work and plaster", bps: 1500 },
  { name: "Electrical", bps: 1500 },
  { name: "Tiles", bps: 1000 },
  { name: "Kitchen and bathroom", bps: 1000 },
  { name: "Painting, doors and windows", bps: 1000 },
  { name: "Handover", bps: 1000 },
];

const AREA_RE = /^(\d{1,9})(?:\.(\d{1,3}))?$/;

/** "1234.5" sq ft → 1234500n (thousandths). Throws on anything else. */
export function areaToMilli(area: string): bigint {
  const m = AREA_RE.exec(area.trim());
  if (!m) throw new RangeError(`invalid area: "${area}"`);
  return BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0"));
}

/** Sum of areas, exactly, as a decimal string with 3 places. */
export function sumAreas(areas: readonly string[]): string {
  const t = areas.reduce((s, a) => s + areaToMilli(a), 0n);
  return `${t / 1000n}.${String(t % 1000n).padStart(3, "0")}`;
}

/** Area (thousandths of a sq ft) × rate per sq ft, in paise, rounded half up. */
export function areaValuePaise(area: string, ratePaise: number): number {
  return roundDiv(areaToMilli(area) * BigInt(ratePaise), 1000n);
}

/** GST on a taxable value at `gstBps`, split CGST/SGST (intra-state, each half rounded) or IGST. */
export function gstOn(taxablePaise: number, gstBps: number, interState = false): { cgstPaise: number; sgstPaise: number; igstPaise: number; gstPaise: number } {
  const t = BigInt(taxablePaise);
  if (interState) {
    const igst = roundDiv(t * BigInt(gstBps), 10000n);
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: igst, gstPaise: igst };
  }
  const half = roundDiv(t * BigInt(gstBps), 20000n);
  return { cgstPaise: half, sgstPaise: half, igstPaise: 0, gstPaise: 2 * half };
}

export interface ExtraLineInput {
  qty: string;
  ratePaise: number;
}

export interface TierAmounts {
  /** Built-up area × rate. */
  constructionPaise: number;
  /** Add-ons and extras (the same for every tier). */
  extrasPaise: number;
  /** Before GST, after any lump-sum discount. */
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  gstPaise: number;
  /** Rounded to the rupee. */
  roundOffPaise: number;
  totalPaise: number;
}

/** qty (up to 3 decimals) × rate in paise. */
export function extraLinePaise(l: ExtraLineInput): number {
  return areaValuePaise(l.qty, l.ratePaise);
}

/** One tier's price: area × rate + extras, GST (intra-state; construction is taxed where the site is), rounded to the rupee. */
export function tierAmounts(input: { builtUpSqft: string; ratePaise: number; extras: readonly ExtraLineInput[]; gstBps: number }): TierAmounts {
  const constructionPaise = areaValuePaise(input.builtUpSqft, input.ratePaise);
  const extrasPaise = input.extras.reduce((s, l) => s + extraLinePaise(l), 0);
  const taxablePaise = constructionPaise + extrasPaise;
  const g = gstOn(taxablePaise, input.gstBps);
  const raw = taxablePaise + g.gstPaise;
  const totalPaise = roundDiv(BigInt(raw), 100n) * 100;
  return { constructionPaise, extrasPaise, taxablePaise, cgstPaise: g.cgstPaise, sgstPaise: g.sgstPaise, gstPaise: g.gstPaise, roundOffPaise: totalPaise - raw, totalPaise };
}

/** How far a quoted rate is below the list rate, in basis points (0 when at or above list). */
export function discountBps(listRatePaise: number, quotedRatePaise: number): number {
  if (listRatePaise <= 0 || quotedRatePaise >= listRatePaise) return 0;
  return roundDiv(BigInt(listRatePaise - quotedRatePaise) * 10000n, BigInt(listRatePaise));
}

/**
 * Margin of a quoted rate over our cost per sq ft, in basis points of the rate (Pass 7, 2.2):
 * null when the cost is not known or the rate is not positive. Shown to the approver only.
 */
export function marginBps(ratePaise: number, costRatePaise: number | null): number | null {
  if (costRatePaise == null || ratePaise <= 0) return null;
  return Math.round(((ratePaise - costRatePaise) * 10000) / ratePaise);
}

/** "Margin 18.2% (₹400 per sq ft)", or "Margin not known". Never printed. */
export function marginLabel(ratePaise: number, costRatePaise: number | null): string {
  const bps = marginBps(ratePaise, costRatePaise);
  if (bps === null || costRatePaise == null) return "Margin not known";
  return `Margin ${Number((bps / 100).toFixed(1))}% (${formatINR(ratePaise - costRatePaise).replace(/\.00$/, "")} per sq ft)`;
}

/**
 * Splits an amount across stages by their shares; every stage is rounded down to the rupee
 * except the last, which takes the remainder, so the parts always add up to the whole.
 */
export function splitByStages(totalPaise: number, stages: readonly Pick<PaymentStage, "bps">[]): number[] {
  if (stages.length === 0) return [];
  const out: number[] = [];
  let used = 0;
  stages.forEach((s, i) => {
    if (i === stages.length - 1) {
      out.push(totalPaise - used);
      return;
    }
    const exact = (BigInt(totalPaise) * BigInt(s.bps)) / 10000n;
    const rupees = Number(exact / 100n) * 100;
    out.push(rupees);
    used += rupees;
  });
  return out;
}

export const stagesTotalBps = (stages: readonly Pick<PaymentStage, "bps">[]) => stages.reduce((s, x) => s + x.bps, 0);

/** A basis-point share as a percentage label: 1500 → "15%", 250 → "2.5%". */
export const bpsPct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/** Square feet as a short label: "1,234.5 sq ft". */
export function formatSqft(area: string | number): string {
  const n = typeof area === "number" ? area : Number(area);
  return `${n.toLocaleString("en-IN", { maximumFractionDigits: 3 })} sq ft`;
}

/** Square feet in one acre (land parcels are spoken of in acres). */
export const SQFT_PER_ACRE = 43_560;

// --- units and bookings ------------------------------------------------------------------------

export const UNIT_STATUSES = ["available", "held", "booked", "sold"] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];
/** Pass 7, 2.7: a unit is for sale, or kept for the landowners under an area-share JV. */
export const UNIT_SHARES = ["sale", "landowner"] as const;
export type UnitShare = (typeof UNIT_SHARES)[number];
/** Pass 13, 2.7: what a unit is. A plot takes length, breadth, road width, corner and khasra number. */
export const UNIT_KINDS = ["flat", "house", "plot", "shop"] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];
export const UNIT_KIND_LABEL: Record<UnitKind, string> = { flat: "Flat", house: "House", plot: "Plot", shop: "Shop" };
/** A plot's area in square feet: length × breadth, to 3 decimals. */
export function plotAreaSqft(lengthFt: string, breadthFt: string): string {
  const milli = roundDiv(areaToMilli(lengthFt) * areaToMilli(breadthFt), 1000n);
  const whole = Math.trunc(milli / 1000);
  const frac = String(milli % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
export const UNIT_STATUS_LABEL: Record<UnitStatus, string> = { available: "Available", held: "Held (token)", booked: "Booked", sold: "Sold" };

/** pre_booking: token / EOI received, scope or unit held; booked: agreement executed. */
export const BOOKING_STAGES = ["pre_booking", "booked", "cancelled"] as const;
export type BookingStage = (typeof BOOKING_STAGES)[number];
export const BOOKING_STAGE_LABEL: Record<BookingStage, string> = { pre_booking: "Pre-booking", booked: "Booked", cancelled: "Cancelled" };

/** Pass 13, 2.8: pass_through is money received for the buyer (stamp duty, registry), to 2190, never the price. */
export const BOOKING_RECEIPT_KINDS = ["token", "payment", "advance_adjustment", "pass_through"] as const;
export type BookingReceiptKind = (typeof BOOKING_RECEIPT_KINDS)[number];

/**
 * Channel partner commission: accrued (tagged on a pre-booking), eligible (agreement executed),
 * approved (booked to the ledger), paid (payment voucher posted), cancelled (booking cancelled first).
 */
export const COMMISSION_STATUSES = ["accrued", "eligible", "approved", "paid", "cancelled"] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];

/** Chart codes the sales and JV postings use. */
/** TDS a client deducts on a booking receipt (Pass 7, 2.6). 194-IA: buying property; 194C: works contract. */
export const RECEIPT_TDS_SECTIONS = ["194-IA", "194C"] as const;
export type ReceiptTdsSection = (typeof RECEIPT_TDS_SECTIONS)[number];
export const TDS_RECEIVABLE_ACCOUNT = "1180";
export const CLIENT_DEBTORS_ACCOUNT = "1130";
export const CLIENT_ADVANCES_ACCOUNT = "2160";
/** Pass 13, 2.8: buyers' money for registry and stamp duty, received and paid out for them. */
export const BUYERS_MONEY_ACCOUNT = "2190";
/** Pass 13, 2.8: the heading of money paid for the buyer on a demand. CA to confirm which charges qualify. */
export const PASS_THROUGH_HEADING = "Paid on your behalf (not part of the price)";
export const TDS_PAYABLE_ACCOUNT = "2140";
export const JV_DEPOSIT_ACCOUNT = "1400";
export const JV_ADVANCE_ACCOUNT = "1410";
export const COMMISSION_PAYABLE_ACCOUNT = "2400";
export const COMMISSION_EXPENSE_ACCOUNT = "5710";

/** Receivables aging buckets by days since the invoice date. */
export const AGING_BUCKETS = ["d0_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABEL: Record<AgingBucket, string> = { d0_30: "0–30 days", d31_60: "31–60 days", d61_90: "61–90 days", d90_plus: "90+ days" };

export function agingBucket(days: number): AgingBucket {
  if (days <= 30) return "d0_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90_plus";
}

// Whole days between ISO dates: `daysBetween` is shared with site stock (./schemas/inventory).

export interface LedgerMove {
  date: string;
  debitPaise: number;
  creditPaise: number;
}

/**
 * Open debits of a debtor after first-in-first-out settlement: every credit clears the oldest
 * debits first. Returns what is left of each debit (in date order) and any unapplied credit.
 */
export function openItemsFifo(moves: readonly LedgerMove[]): { open: Array<{ date: string; amountPaise: number }>; unappliedPaise: number } {
  const sorted = [...moves].sort((a, b) => a.date.localeCompare(b.date));
  const debits = sorted.filter((m) => m.debitPaise > 0).map((m) => ({ date: m.date, amountPaise: m.debitPaise }));
  let credit = sorted.reduce((s, m) => s + m.creditPaise, 0);
  for (const d of debits) {
    if (credit <= 0) break;
    const take = Math.min(credit, d.amountPaise);
    d.amountPaise -= take;
    credit -= take;
  }
  return { open: debits.filter((d) => d.amountPaise > 0), unappliedPaise: credit };
}

/** Aged totals of a debtor's open items as at `asOf`. */
export function ageReceivables(moves: readonly LedgerMove[], asOf: string): Record<AgingBucket, number> & { totalPaise: number; unappliedPaise: number; oldestDate: string | null } {
  const { open, unappliedPaise } = openItemsFifo(moves);
  const out = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, totalPaise: 0, unappliedPaise, oldestDate: open[0]?.date ?? null };
  for (const o of open) {
    out[agingBucket(Math.max(0, daysBetween(o.date, asOf)))] += o.amountPaise;
    out.totalPaise += o.amountPaise;
  }
  return out;
}

// --- JV land -----------------------------------------------------------------------------------

export const JV_STATUSES = ["negotiation", "active", "closed", "terminated"] as const;
export type JvStatus = (typeof JV_STATUSES)[number];
export const JV_STATUS_LABEL: Record<JvStatus, string> = { negotiation: "Negotiation", active: "Active", closed: "Closed", terminated: "Terminated" };

/** Area share: the landowner gets part of the built area; revenue share: part of the sale proceeds. */
export const JV_SHARE_MODELS = ["area", "revenue"] as const;
export type JvShareModel = (typeof JV_SHARE_MODELS)[number];

/** deposit: refundable security deposit (1400); advance: adjustable land advance (1410). */
export const TRANCHE_KINDS = ["deposit", "advance"] as const;
export type TrancheKind = (typeof TRANCHE_KINDS)[number];

export const JV_APPROVAL_KINDS = [
  "title_search",
  "land_records",
  "encumbrance",
  "demarcation",
  "landowner_kyc",
  "jv_agreement",
  "diversion",
  "tncp_layout",
  "rera",
  "building_permission",
  "other",
] as const;
export type JvApprovalKind = (typeof JV_APPROVAL_KINDS)[number];
export const JV_APPROVAL_LABEL: Record<JvApprovalKind, string> = {
  title_search: "Title search report",
  land_records: "Khasra / khatauni (B-1, P-II) records",
  encumbrance: "Encumbrance certificate",
  demarcation: "Physical demarcation",
  landowner_kyc: "Landowner KYC",
  jv_agreement: "JV agreement execution",
  diversion: "Land diversion (SDM order)",
  tncp_layout: "T&CP layout approval",
  rera: "RERA registration",
  building_permission: "Building permission",
  other: "Other",
};
/** The checklist a new JV starts with (the master prompt's due-diligence stages plus statutory approvals). */
export const DEFAULT_JV_APPROVALS: readonly JvApprovalKind[] = [
  "title_search",
  "land_records",
  "encumbrance",
  "demarcation",
  "landowner_kyc",
  "jv_agreement",
  "diversion",
  "tncp_layout",
  "rera",
  "building_permission",
];

/** Where an approval stands with the authority (separate from the internal sign-off). */
export const AUTHORITY_STATUSES = ["not_started", "applied", "granted", "refused", "not_required"] as const;
export type AuthorityStatus = (typeof AUTHORITY_STATUSES)[number];
export const AUTHORITY_STATUS_LABEL: Record<AuthorityStatus, string> = {
  not_started: "Not started",
  applied: "Applied",
  granted: "Granted",
  refused: "Refused",
  not_required: "Not required",
};

/** A tranche as the schedule shows it. */
export const TRANCHE_STATES = ["scheduled", "due", "overdue", "part_paid", "paid"] as const;
export type TrancheState = (typeof TRANCHE_STATES)[number];

/** A tranche's state on `today` from its due date, amount and what is paid (posted vouchers). */
export function trancheState(t: { dueDate: string | null; amountPaise: number; paidPaise: number }, today: string, dueSoonDays = 30): TrancheState {
  if (t.paidPaise >= t.amountPaise) return "paid";
  if (t.dueDate && t.dueDate < today) return "overdue";
  if (t.paidPaise > 0) return "part_paid";
  if (t.dueDate && daysBetween(today, t.dueDate) <= dueSoonDays) return "due";
  return "scheduled";
}

/** Terms printed on a proposal unless the quotation has its own. */
export const DEFAULT_QUOTE_TERMS = [
  "Rates are per sq ft of built-up area measured on the approved drawings, excluding GST, which is charged extra at the prevailing rate.",
  "Payments are due within 7 days of each stage demand. Work on the next stage starts once the previous demand is paid.",
  "Building permission, plan approval fees, electricity and water connection charges and any government levies are paid by the client.",
  "Items outside the chosen tier's specification, and changes made after work starts, are charged as extra work at agreed rates.",
  "Construction time is counted from the plinth stage and excludes delays from late payments, client changes or force majeure.",
  "This quotation is valid until the date shown. A civil labour contract or construction agreement will be signed on booking.",
].join("\n");

/** Pass 7, 2.8: the tax point on money paid to landowners under a revenue-share JV (the CA confirms it). */
export const LANDOWNER_TDS_NOTE = "TDS under 194-IC at 10% applies to money paid to the landowners. CA to confirm.";

// --- Pass 8, Group 2: extras, lost reasons, receipts, reminders, RERA ----------------------------

/** Pass 8, 2.2: why a lead was lost or a quotation declined. Older rows have none ("Not given"). */
export const LOST_REASONS = ["price", "other_builder", "budget", "postponed", "plot", "no_response", "other"] as const;
export type LostReason = (typeof LOST_REASONS)[number];
export const LOST_REASON_LABEL: Record<LostReason | "not_given", string> = {
  price: "Price",
  other_builder: "Chose another builder",
  budget: "Budget or loan not ready",
  postponed: "Postponed",
  plot: "Location or plot issue",
  no_response: "No response",
  other: "Other",
  not_given: "Not given",
};

/** Pass 8, 2.1: a client extra after the agreement. */
export const EXTRA_STATUSES = ["proposed", "agreed", "withdrawn"] as const;
export type ExtraStatus = (typeof EXTRA_STATUSES)[number];
export const EXTRA_STATUS_LABEL: Record<ExtraStatus, string> = { proposed: "Waiting for the client", agreed: "Client agreed", withdrawn: "Withdrawn" };

/** Most characters a WhatsApp share text carries (Pass 7 rule). */
export const WHATSAPP_TEXT_LIMIT = 1000;

/** Rupees for a message: "₹5,00,000", or "₹1,250.50" when there are paise. */
export const rupeesText = (paise: number) => formatINR(paise).replace(/\.00$/, "");

/** A date for a message: "22 Dec 2026". */
export function messageDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m! - 1];
  return `${d} ${month} ${y}`;
}

/** A receipt's amount in words, in sentence case: 50000000 → "Five lakh rupees only". */
export function rupeesInWords(paise: number): string {
  const m = /^Rupees (.+?)(?: and (.+) Paise)? Only$/.exec(amountInWords(paise))!;
  const words = m[1]!.toLowerCase();
  const unit = Math.floor(paise / 100) === 1 ? "rupee" : "rupees";
  const head = `${words[0]!.toUpperCase()}${words.slice(1)} ${unit}`;
  return m[2] ? `${head} and ${m[2].toLowerCase()} paise only` : `${head} only`;
}

/** Cuts a list message to the WhatsApp limit, ending "…and N more" when lines are left out. */
export function fitLines(head: string, lines: readonly string[], tail: string, limit = WHATSAPP_TEXT_LIMIT): string {
  for (let keep = lines.length; keep >= 0; keep--) {
    const left = lines.length - keep;
    const body = [head, ...lines.slice(0, keep), ...(left > 0 ? [`…and ${left} more`] : []), tail].filter(Boolean).join("\n");
    if (body.length <= limit) return body;
  }
  return `${head}\n…and ${lines.length} more`.slice(0, limit);
}

/** Pass 8, 2.1: the text asking the client to confirm an extra. */
export function extraShareText(e: { clientName: string; description: string; amountPaise: number }): string {
  const text = `Dear ${e.clientName}, as discussed: ${e.description}. Extra cost ${rupeesText(e.amountPaise)} + GST. Please reply YES to confirm. – Aghora Buildcon`;
  return text.length <= WHATSAPP_TEXT_LIMIT ? text : `${text.slice(0, WHATSAPP_TEXT_LIMIT - 1)}…`;
}

/** Pass 10, 2.2: the text asking the client to sign an agreed credit (no cost or margin). */
export function creditShareText(c: { clientName: string; creditNo: number; description: string; amountPaise: number }): string {
  const text = `Dear ${c.clientName}, as discussed: ${c.description}. You get a credit of ${rupeesText(c.amountPaise)} + GST (credit CR-${c.creditNo}). Please sign the change and send it back to us. – Aghora Buildcon`;
  return text.length <= WHATSAPP_TEXT_LIMIT ? text : `${text.slice(0, WHATSAPP_TEXT_LIMIT - 1)}…`;
}

/** Pass 10, 2.2: the GST note shown with every agreed credit and credit note. */
export const CREDIT_NOTE_GST_NOTE = "Credit note under section 34 of the CGST Act. CA to confirm.";

/**
 * Pass 10, 2.3 and 2.7: the final account as sent to the client for signing: the measured area,
 * the total with GST, what was received, and the balance or the refund (no cost or margin).
 */
export function finalAccountShareText(f: { clientName: string; bookingNo: string; totalAreaSqft: string; totalPaise: number; receivedPaise: number; balancePaise: number; balanceDueBy: string | null }): string {
  const area = Number(f.totalAreaSqft).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  const balance =
    f.balancePaise > 0
      ? `Balance ${rupeesText(f.balancePaise)}${f.balanceDueBy ? `, due by ${messageDate(f.balanceDueBy)}` : ""}.`
      : f.balancePaise < 0
        ? `Refund due to you ${rupeesText(-f.balancePaise)}.`
        : "Nothing is due.";
  const text = `Dear ${f.clientName}, the final account of ${f.bookingNo}: measured area ${area} sq ft, total ${rupeesText(f.totalPaise)} with GST, received ${rupeesText(f.receivedPaise)}. ${balance} Please check it, sign it and send it back to us. – Aghora Buildcon`;
  return text.length <= WHATSAPP_TEXT_LIMIT ? text : `${text.slice(0, WHATSAPP_TEXT_LIMIT - 1)}…`;
}

/** Pass 10, 2.4: the heading note of "TDS deducted from us". */
export const CLIENT_TDS_NOTE = `Form 168 (earlier 26AS). ${TDS_SECTION_393_NOTE}.`;

/** Pass 10, 2.4: asking a client for the TDS certificate of a quarter (`quarter` as "2026-Q3"). */
export function clientTdsShareText(c: { clientName: string; amountPaise: number; quarter: string }): string {
  const text = `Dear ${c.clientName}, please send the TDS certificate (Form 16A, may now be Form 131 under the Income-tax Act 2025; CA to confirm) for ${rupeesText(c.amountPaise)} deducted in ${periodLabel(c.quarter)}. – Aghora Buildcon`;
  return text.length <= WHATSAPP_TEXT_LIMIT ? text : `${text.slice(0, WHATSAPP_TEXT_LIMIT - 1)}…`;
}

/** Pass 10, 2.5: shown on the work-in-progress worksheet and its journal. */
export const WIP_NOTE = "Percentage of completion (ICDS III). CA to confirm method and applicability.";
/** Pass 10, 2.5: work earned and not yet billed at 31 March. */
export const WIP_UNBILLED_ACCOUNT = "1196";
/** Pass 10, 2.5: billed ahead of the work earned at 31 March. */
export const WIP_BILLED_AHEAD_ACCOUNT = "2180";

/** Pass 8, 2.3: the text sent with a client's receipt. */
export function receiptShareText(r: { amountPaise: number; instrumentRef: string | null; cashOrBank: "cash" | "bank"; date: string; bookingNo: string; rvNo: string }): string {
  const by = r.instrumentRef ? ` by ${/^\d{6}$/.test(r.instrumentRef) ? "cheque" : "UTR"} ${r.instrumentRef}` : r.cashOrBank === "cash" ? " in cash" : "";
  return `Received with thanks ${rupeesText(r.amountPaise)}${by} on ${messageDate(r.date)} towards ${r.bookingNo}. Receipt ${r.rvNo}.`;
}

/**
 * Pass 8, 2.4: a polite reminder of overdue demands, with the balance due today. `label` names the
 * demand as the client knows it: "stage Plinth", or "extra 1 (Puja room)".
 */
export function clientReminderText(r: { clientName: string; items: ReadonlyArray<{ label: string; amountPaise: number; dueDate: string }>; balancePaise: number }): string {
  const tail = `Balance due today ${rupeesText(r.balancePaise)}. – Aghora Buildcon`;
  const line = (s: (typeof r.items)[number]) => `${s.label} of ${rupeesText(s.amountPaise)} was due on ${messageDate(s.dueDate)}`;
  if (r.items.length === 1) {
    const text = `Dear ${r.clientName}, ${line(r.items[0]!)}. ${tail}`;
    return text.length <= WHATSAPP_TEXT_LIMIT ? text : fitLines(`Dear ${r.clientName},`, [line(r.items[0]!)], tail);
  }
  return fitLines(`Dear ${r.clientName}, these payments are overdue:`, r.items.map((s) => `- ${line(s)}`), tail);
}

/** Pass 8, 2.5: the share of allottees' money a development project keeps in its RERA account. */
export const RERA_HOLD_BPS = 7000;
export const RERA_NOTE = "Withdrawals need the engineer's, architect's and CA's certificate. CA to confirm whether GST and TDS count in collections.";

/** Pass 10, 2.6: the yearly RERA account statement is a working paper, not the certificate. */
export const RERA_YEAR_NOTE = "Working statement for the CA. MP RERA's form: CA to confirm.";
/** Pass 10, 2.6: the line for money in the account before its designation (owner ruling 11). */
export const RERA_BEFORE_NOTE = "not counted; CA to confirm";

/** Pass 9, 2.7: the quarterly list of units booked (RERA Act 2016, section 11(1)). */
export const RERA_QUARTER_NOTE =
  "Units by type for the project's page on the RERA website. Landowners' units are left out; a booking cancelled by the quarter's end is not booked. MP RERA to confirm the form and due date.";
/** "2026-Q3": the third quarter of FY 2026-27, October to December 2026 (Q4 is January to March 2027). */
export const RERA_QUARTER_RE = /^(\d{4})-Q([1-4])$/;
export function reraQuarterDates(quarter: string): { from: string; to: string } | null {
  const m = RERA_QUARTER_RE.exec(quarter);
  if (!m) return null;
  const y = Number(m[1]);
  const q = Number(m[2]);
  return ({
    1: { from: `${y}-04-01`, to: `${y}-06-30` },
    2: { from: `${y}-07-01`, to: `${y}-09-30` },
    3: { from: `${y}-10-01`, to: `${y}-12-31` },
    4: { from: `${y + 1}-01-01`, to: `${y + 1}-03-31` },
  } as const)[q as 1 | 2 | 3 | 4];
}
/** The quarter a date falls in, as "2026-Q3". */
export function reraQuarterOf(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return m <= 3 ? `${y - 1}-Q4` : `${y}-Q${Math.ceil((m - 3) / 3)}`;
}
export const RERA_RECEIPT_NOTICE = "70% of this belongs in the RERA account.";

/**
 * Pass 9, 4.9: the limits design 9 "Collections" states on screen (docs/research/dashboards/pass-09.md).
 * Site evidence is per project, so a stage name done on one block lists every booking's stage of
 * that name; and RERA collections are gross receipts with refunds not taken off.
 */
export const COLLECTIONS_MATCH_NOTE =
  "Matched by stage name across the project: a stage recorded done on one block lists every booking with that stage. Check the unit before raising a demand.";
export const COLLECTIONS_RERA_NOTE = "RERA collections are gross receipts and refunds are not subtracted. CA to confirm before treating short as final.";

// --- Pass 11, 2.4: the project's setup list after conversion ---------------------------------------

/** The things a new project needs, in the order they are usually done. Money steps are never shown to a supervisor. */
export const PROJECT_SETUP_KEYS = ["supervisor", "location", "budget", "signed_agreement", "site_float"] as const;
export type ProjectSetupKey = (typeof PROJECT_SETUP_KEYS)[number];

/** One step of the setup list. `done` is read from the records, never ticked by hand. */
export interface ProjectSetupStep {
  key: ProjectSetupKey;
  label: string;
  done: boolean;
  /** What the record says (who is assigned, the budget's total); null when there is nothing to say. */
  detail: string | null;
  /** Where the step is done. */
  link: string;
  /** Names money: left out for a supervisor. */
  money: boolean;
}

export interface ProjectSetup {
  steps: ProjectSetupStep[];
  done: number;
  total: number;
}
