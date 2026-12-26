import { z } from "zod";
import { dateSchema } from "./accounting";
import { milliToQty, positiveQtySchema, qtyToMilli } from "./procurement";

/**
 * Site execution (M10 + M9 depth): daily progress reports (DPR) with contractor manpower, work
 * done, material use and hindrances; the contractor daily alignment against material norms;
 * project tasks that attendance is tagged to; and the attendance day record (group photo).
 */

export const DPR_PREFIX = "DPR";

export const WEATHER = ["clear", "hot", "cloudy", "light_rain", "heavy_rain", "cold", "windy"] as const;
export type Weather = (typeof WEATHER)[number];
export const WEATHER_LABEL: Record<Weather, string> = {
  clear: "Clear",
  hot: "Hot",
  cloudy: "Cloudy",
  light_rain: "Light rain",
  heavy_rain: "Heavy rain",
  cold: "Cold",
  windy: "Windy / dust",
};

export const HINDRANCE_CATEGORIES = ["material", "labour", "weather", "drawing", "client", "equipment", "payment", "other"] as const;
export type HindranceCategory = (typeof HINDRANCE_CATEGORIES)[number];
export const HINDRANCE_LABEL: Record<HindranceCategory, string> = {
  material: "Material shortage",
  labour: "Labour shortage",
  weather: "Weather",
  drawing: "Drawing / design pending",
  client: "Client decision",
  equipment: "Equipment breakdown",
  payment: "Payment / funds",
  other: "Other",
};

/** Alignment of a contractor's day: material used against the norm for the work reported. */
export const ALIGNMENT_FLAGS = ["ok", "over", "under", "no_issue"] as const;
export type AlignmentFlag = (typeof ALIGNMENT_FLAGS)[number];

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

// --- project tasks (attendance tagging) -------------------------------------------------------------

export const taskCreateSchema = z
  .object({
    /** E.g. "Block A 2nd floor slab shuttering". */
    name: text(150),
    code: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "Code: letters, digits and dashes, up to 20")).nullish(),
    active: z.boolean().optional(),
  })
  .strict();
export type TaskCreate = z.infer<typeof taskCreateSchema>;
export const taskPatchSchema = z
  .object({ name: text(150), code: taskCreateSchema.shape.code, active: z.boolean() })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type TaskPatch = z.infer<typeof taskPatchSchema>;

/** Body of POST /api/projects/:id/attendance/:date/day: the day's record (for the group photo) with the phone's position. */
export const attendanceDaySchema = z
  .object({
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
    note: text(300).nullish(),
  })
  .strict()
  .refine((d) => (d.lat == null) === (d.lng == null), { path: ["lat"], message: "Give latitude and longitude together" });
export type AttendanceDay = z.infer<typeof attendanceDaySchema>;

// --- DPR ------------------------------------------------------------------------------------------

export const dprManpowerSchema = z
  .object({
    /** Contractor whose people these are. Direct labour comes from attendance, not here. */
    contractorId: uuid,
    trade: text(80),
    headcount: z.number().int().min(1).max(2000),
    note: text(200).nullish(),
  })
  .strict();

export const dprWorkSchema = z
  .object({
    activity: text(200),
    location: text(150).nullish(),
    qty: positiveQtySchema.nullish(),
    uom: text(20).nullish(),
    /** Completion of the activity so far, 0-100. */
    pctComplete: z.number().int().min(0).max(100).nullish(),
    /** The work-order scope line this progress is against (its contractor then follows). */
    woItemId: uuid.nullish(),
    contractorId: uuid.nullish(),
    /** Material norm to check the day's issues against. */
    normId: uuid.nullish(),
    /** Pass 12, 1.7: the job line this work is against; its unit is the row's unit. */
    jobLineId: uuid.nullish(),
  })
  .strict()
  .superRefine((w, ctx) => {
    if ((w.qty == null) !== (w.uom == null) && !w.jobLineId) ctx.addIssue({ code: "custom", path: ["uom"], message: "Give quantity and unit together" });
    if (w.normId && w.qty == null) ctx.addIssue({ code: "custom", path: ["qty"], message: "A norm check needs the quantity done" });
  });
export type DprWork = z.infer<typeof dprWorkSchema>;

/** Material issued today, allocated to a contractor (or to direct work when none). */
export const dprMaterialSchema = z
  .object({
    itemId: uuid,
    qty: positiveQtySchema,
    contractorId: uuid.nullish(),
    /** One of the contractor's open work orders on the site (Pass 8, 3.1). */
    workOrderId: uuid.nullish(),
    note: text(200).nullish(),
  })
  .strict();

export const dprHindranceSchema = z
  .object({
    /** Existing row of this report; omit for a newly recorded blocker. */
    id: uuid.optional(),
    category: z.enum(HINDRANCE_CATEGORIES),
    description: text(500),
    /** Hours of work lost, if known. */
    hoursLost: z.number().min(0).max(24).nullish(),
  })
  .strict();

const dprFields = {
  projectId: uuid,
  reportDate: dateSchema,
  weather: z.enum(WEATHER),
  weatherNote: text(200).nullish(),
  manpower: z.array(dprManpowerSchema).max(100).default([]),
  /** Machinery and tools on site today (free text in pass 1). */
  machinery: text(1000).nullish(),
  work: z.array(dprWorkSchema).max(100).default([]),
  materials: z.array(dprMaterialSchema).max(200).default([]),
  hindrances: z.array(dprHindranceSchema).max(50).default([]),
  notes: text(2000).nullish(),
};

/**
 * Pass 13, 1.1: `requestId` (optional) is the phone outbox's id for this report. A resend with the same
 * id and body returns the first report; with another body it is refused (DPR_REQUEST_CHANGED).
 */
const requestIdField = z.string().uuid().transform((id) => id.toLowerCase()).optional();
export const dprCreateSchema = z.object({ ...dprFields, requestId: requestIdField }).strict();
export type DprCreate = z.infer<typeof dprCreateSchema>;
export const dprPatchSchema = z
  .object({ ...dprFields, expectedUpdatedAt: z.string().datetime().optional() })
  .omit({ projectId: true, reportDate: true })
  .partial()
  .strict()
  .refine((p) => Object.keys(p).some((key) => key !== "expectedUpdatedAt"), "Nothing to update");
export type DprPatch = z.infer<typeof dprPatchSchema>;

export const hindranceResolveSchema = z.object({ note: text(300).nullish() }).strict();

// --- contractor daily alignment -------------------------------------------------------------------

export interface AlignmentNorm {
  id: string;
  name: string;
  activityUom: string;
  itemId: string;
  qtyPerUnit: string;
  tolerancePct: number;
}

export interface AlignmentRow {
  /** Null: direct (departmental) work. */
  contractorId: string | null;
  itemId: string;
  /** Norms that contributed (comma-free list of ids). */
  normIds: string[];
  /** Work done in the norms' unit (summed over the contractor's rows with norms on this item). */
  workQty: string;
  /** Work × norm, summed. */
  expectedQty: string;
  /** Issued to the contractor today. */
  actualQty: string;
  /** (actual − expected) / expected, in basis points; null when nothing was expected. */
  varianceBps: number | null;
  /** Largest tolerance of the norms involved, in basis points. */
  toleranceBps: number;
  flag: AlignmentFlag;
}

/**
 * A day's contractor alignment: for each contractor and material, the quantity the work
 * reported should have used (work qty × norm per unit) against the quantity issued to them.
 * Over the tolerance is `over` (pilferage or wastage), under it `under` (short use or
 * unreported issue); material expected but none issued is `no_issue`. Issues with no normed
 * work behind them carry no expectation (variance null, flag ok) and are listed for the
 * reviewer to see. Exact decimal maths (thousandths).
 */
export function alignDay(
  work: ReadonlyArray<{ contractorId: string | null; qty: string | null; normId: string | null }>,
  materials: ReadonlyArray<{ contractorId: string | null; itemId: string; qty: string }>,
  norms: ReadonlyMap<string, AlignmentNorm>,
): AlignmentRow[] {
  type Acc = { contractorId: string | null; itemId: string; normIds: Set<string>; work: bigint; expected: bigint; actual: bigint; tolBps: number };
  const acc = new Map<string, Acc>();
  const get = (contractorId: string | null, itemId: string) => {
    const key = `${contractorId ?? "-"}|${itemId}`;
    let a = acc.get(key);
    if (!a) {
      a = { contractorId, itemId, normIds: new Set(), work: 0n, expected: 0n, actual: 0n, tolBps: 0 };
      acc.set(key, a);
    }
    return a;
  };
  for (const w of work) {
    if (!w.normId || !w.qty) continue;
    const n = norms.get(w.normId);
    if (!n) continue;
    const a = get(w.contractorId, n.itemId);
    a.normIds.add(n.id);
    const q = qtyToMilli(w.qty);
    a.work += q;
    // thousandths × thousandths / 1000, half up
    a.expected += (2n * q * qtyToMilli(n.qtyPerUnit) + 1000n) / 2000n;
    a.tolBps = Math.max(a.tolBps, Math.round(n.tolerancePct * 100));
  }
  for (const m of materials) get(m.contractorId, m.itemId).actual += qtyToMilli(m.qty);

  return [...acc.values()].map((a) => {
    let varianceBps: number | null = null;
    let flag: AlignmentFlag = "ok";
    if (a.expected > 0n) {
      const diff = a.actual - a.expected;
      const abs = diff < 0n ? -diff : diff;
      const v = Number((2n * abs * 10000n + a.expected) / (2n * a.expected));
      varianceBps = diff < 0n ? -v : v;
      if (a.actual === 0n) flag = "no_issue";
      else if (varianceBps > a.tolBps) flag = "over";
      else if (varianceBps < -a.tolBps) flag = "under";
    } else if (a.actual > 0n) {
      flag = a.normIds.size === 0 ? "ok" : "over";
    }
    return {
      contractorId: a.contractorId,
      itemId: a.itemId,
      normIds: [...a.normIds],
      workQty: milliToQty(a.work),
      expectedQty: milliToQty(a.expected),
      actualQty: milliToQty(a.actual),
      varianceBps,
      toleranceBps: a.tolBps,
      flag,
    };
  });
}


// --- Pass 8, 3.7: site cash (spends and kharchi from the site imprest) ----------------------------

/** Journal and document number series of an approved site cash entry. */
export const SITE_CASH_PREFIX = "SC";
/** The imprest the site pays from (Site Imprest). */
export const SITE_IMPREST_ACCOUNT = "1160";
/** A voucher or journal line, as far as the site cash rule needs it. */
export interface SiteCashRuleLine {
  /** The line is on Site Imprest (1160). */
  onSiteCash: boolean;
  projectId?: string | null;
  debitPaise?: number | null;
  creditPaise?: number | null;
}

/**
 * Review I-1: site cash (1160) is kept site by site, so every 1160 line names a site (its own,
 * or the voucher's). One exception moves cash that reached 1160 with no site onto a site: when
 * every line of the entry is on 1160, a credit may have no site. Its debits still name one.
 * Returns the problem, or null, and the paise the entry takes off "not assigned to a site".
 */
export function siteCashRule(
  lines: readonly SiteCashRuleLine[],
  headerProjectId?: string | null,
): { problem: "needs_site" | null; unassignedCreditPaise: number } {
  const allSiteCash = lines.length > 0 && lines.every((l) => l.onSiteCash);
  let unassignedCreditPaise = 0;
  for (const l of lines) {
    if (!l.onSiteCash || l.projectId || headerProjectId) continue;
    const credit = l.creditPaise ?? 0;
    if (allSiteCash && credit > 0) unassignedCreditPaise += credit;
    else return { problem: "needs_site", unassignedCreditPaise: 0 };
  }
  return { problem: null, unassignedCreditPaise };
}

/** Kharchi is an advance to the labourer (Labour Advances). */
export const LABOUR_ADVANCES_ACCOUNT = "1150";
/** Heads a site spend may go to: materials, machinery and tool hire, site expenses, transport. */
export const SITE_CASH_HEADS = ["5100", "5400", "5500", "5600"] as const;

/** Pass 13, 1.2: own-UPI spends wait on 2175 until the office repays them. */
export const OWN_SPENDS_ACCOUNT = "2175";
export const SITE_CASH_PAID_FROM = ["site_cash", "own_upi"] as const;
export type SiteCashPaidFrom = (typeof SITE_CASH_PAID_FROM)[number];
export const SITE_CASH_PAID_FROM_LABEL: Record<SiteCashPaidFrom, string> = { site_cash: "Site cash", own_upi: "My own UPI" };

export const SITE_CASH_KINDS = ["spend", "kharchi"] as const;
export type SiteCashKind = (typeof SITE_CASH_KINDS)[number];
export const SITE_CASH_KIND_LABEL: Record<SiteCashKind, string> = {
  spend: "Spend",
  kharchi: "Kharchi",
};

const siteCashFields = {
  projectId: z.string().uuid(),
  date: dateSchema,
  kind: z.enum(SITE_CASH_KINDS),
  /** The head of a spend; none for kharchi. */
  accountId: z.string().uuid().nullish(),
  /** The labourer given kharchi; none for a spend. */
  labourPartyId: z.string().uuid().nullish(),
  amountPaise: z.number().int().positive().max(10_000_000_00),
  note: z.string().trim().max(300).nullish(),
  /**
   * Pass 12, 3.8: what a spend bought, each optional: the item and its quantity (an item needs a
   * quantity), and the works job's trade (a TRADES key, checked by the API). Kharchi buys nothing.
   */
  itemId: z.string().uuid().nullish(),
  itemQty: positiveQtySchema.nullish(),
  trade: z.string().trim().min(1).max(40).nullish(),
  /**
   * Pass 13, 1.2: how a spend was paid: from the site's cash (the default), or from the supervisor's
   * own UPI, which needs the UTR or UPI reference (UPI_REF_REQUIRED) and a screenshot as its photo.
   */
  paidFrom: z.enum(SITE_CASH_PAID_FROM).nullish(),
  upiRef: z.string().trim().max(40).nullish(),
};
/** Pass 13, 1.1: `requestId` as on a daily report (SITE_CASH_REQUEST_CHANGED). Not part of an edit. */
export const siteCashCreateSchema = z.object({ ...siteCashFields, requestId: requestIdField }).strict();
export type SiteCashCreate = z.infer<typeof siteCashCreateSchema>;

/**
 * POST /api/site-cash/counts (Pass 10, 3.5): the cash counted at a site, one total. The server
 * reads the book figure; a difference needs a reason of 5 to 300 characters (CASH_COUNT_REASON).
 */
export const cashCountSchema = z
  .object({
    projectId: z.string().uuid().transform((id) => id.toLowerCase()),
    countedOn: dateSchema,
    countedPaise: z.number().int().min(0).max(10_000_000_00),
    reason: z.string().trim().max(300).nullish(),
    requestId: z.string().uuid().transform((id) => id.toLowerCase()),
  })
  .strict();
export type CashCount = z.infer<typeof cashCountSchema>;
export const siteCashPatchSchema = z.object(siteCashFields).partial().strict();
export type SiteCashPatch = z.infer<typeof siteCashPatchSchema>;

/**
 * POST /api/projects/:id/close (Pass 10, 3.6): closes a project once nothing is open. With items
 * still open, only the owner may close, giving a reason of 10 to 300 characters.
 */
export const projectCloseSchema = z
  .object({ reason: z.string().trim().max(300).nullish().transform((r) => r || null) })
  .strict();
export type ProjectClose = z.infer<typeof projectCloseSchema>;

/**
 * POST /api/site-cash/float (Pass 11, 3.7): the office gives a site its cash. Drafts a contra
 * voucher (Dr Site Imprest 1160 for the site, Cr the chosen cash or bank ledger) that goes through
 * the voucher workflow. One request id per float meant: a retry returns the first voucher.
 */
export const siteFloatSchema = z
  .object({
    projectId: z.string().uuid().transform((id) => id.toLowerCase()),
    fromAccountId: z.string().uuid().transform((id) => id.toLowerCase()),
    amountPaise: z.number().int().positive("Enter an amount above zero").max(10_000_000_00),
    date: dateSchema,
    requestId: z.string().uuid().transform((id) => id.toLowerCase()),
  })
  .strict();
export type SiteFloat = z.infer<typeof siteFloatSchema>;

/**
 * POST /api/own-spends/repay (Pass 13, 1.2): the office repays one person's posted own-UPI spends
 * with one draft payment voucher, Dr 2175 and Cr the chosen cash or bank ledger. A retry with the
 * same request id returns the first voucher.
 */
export const ownSpendRepaySchema = z
  .object({
    userId: z.string().uuid().transform((id) => id.toLowerCase()),
    entryIds: z.array(z.string().uuid().transform((id) => id.toLowerCase())).min(1, "Tick at least one spend").max(200),
    fromAccountId: z.string().uuid().transform((id) => id.toLowerCase()),
    date: dateSchema,
    requestId: z.string().uuid().transform((id) => id.toLowerCase()),
  })
  .strict();
export type OwnSpendRepay = z.infer<typeof ownSpendRepaySchema>;
