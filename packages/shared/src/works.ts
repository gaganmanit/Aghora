import { z } from "zod";
import { dateSchema } from "./schemas/accounting";
import { mbLineSchema, type MeasureType } from "./schemas/contracts";
import type { Trade, TradeUnit } from "./trades";

/**
 * Pass 12: running a trade works job. A works booking keeps its own copy of the quoted lines (the
 * job's lines, 1.1); the client's measurement book (1.4), the supervisor's Job screen (1.6) and
 * later groups' bills, extras and costs work on them. Later groups add their constants and schemas
 * at the end of this file.
 */

/** Where a job line came from: the quotation at booking, or an agreed extra (3.1). */
export const JOB_LINE_SOURCES = ["quoted", "extra"] as const;
export type JobLineSource = (typeof JOB_LINE_SOURCES)[number];

/**
 * How a line in each unit is measured, with the contract book's `measuredQty`: an area is any two
 * of length, breadth and height (a wall L × H, a floor L × B), a volume all three, a running length
 * the length, a count the number, and weight or a lump sum a direct quantity.
 */
export const MEASURE_TYPE_OF_UNIT: Record<TradeUnit, MeasureType> = {
  sqft: "area",
  sqm: "area",
  cum: "volume",
  cft: "volume",
  rft: "length",
  rmt: "length",
  nos: "count",
  point: "count",
  kg: "direct",
  mt: "direct",
  lump_sum: "direct",
};

/** A job line as the API returns it to the office. Our cost only to roles that see cost. */
export interface JobLine {
  id: string;
  lineNo: number;
  source: JobLineSource;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  qty: string;
  /** The quantity agreed: the line's quantity, plus agreed changes (3.1). */
  agreedQty: string;
  ratePaise: number;
  costRatePaise: number | null;
  sac: string | null;
  gstBps: number | null;
  amountPaise: number;
  quotationLineId: string | null;
  extraLineId: string | null;
}

// --- 1.2: length, breadth and height on a quoted line -----------------------------------------

/**
 * One measurement row: the contract book's row (its rules and messages) without the description,
 * with the place ("Hall, north wall") in place of the location.
 */
export const measureRowSchema = mbLineSchema
  .omit({ woItemId: true, description: true, location: true })
  .extend({ place: z.string().trim().min(1).max(150).nullish() })
  .strict();
export type MeasureRowInput = z.infer<typeof measureRowSchema>;

/** A measurement row as the API returns it: dimensions as entered, the signed quantity it gives. */
export interface MeasureRow {
  rowNo: number;
  place: string | null;
  nos: string;
  length: string | null;
  breadth: string | null;
  height: string | null;
  /** Negative for a deduction. */
  qty: string;
  deduction: boolean;
}

// --- 1.4: the client's measurement book against the job's lines -------------------------------

/** A verified sheet's number: JM/{fy}/{seq}. */
export const JOB_MEASUREMENT_PREFIX = "JM";

const uuid = z.string().uuid();

/** One row of a client's measurement sheet: a measurement row on one of the job's lines. */
export const jobMeasureRowSchema = measureRowSchema.extend({ jobLineId: uuid }).strict();
export type JobMeasureRowInput = z.infer<typeof jobMeasureRowSchema>;

const jobMeasurementFields = {
  measuredOn: dateSchema,
  note: z.string().trim().min(1).max(1000).nullish(),
  rows: z.array(jobMeasureRowSchema).min(1, "Record at least one measurement").max(300, "Up to 300 rows on one sheet"),
};

/** POST /api/job-measurements. A phone may send it twice: the request id returns the first sheet. */
export const jobMeasurementCreateSchema = z.object({ bookingId: uuid, ...jobMeasurementFields, requestId: uuid }).strict();
export type JobMeasurementCreate = z.infer<typeof jobMeasurementCreateSchema>;

/** PATCH /api/job-measurements/:id (the maker, while a draft); `rows` replaces all rows. */
export const jobMeasurementPatchSchema = z
  .object(jobMeasurementFields)
  .partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0, "Nothing to update");
export type JobMeasurementPatch = z.infer<typeof jobMeasurementPatchSchema>;

// --- 1.5: the measurement sheet the client signs -----------------------------------------------

/** POST /api/job-measurements/:id/signed-copy: the client's signed sheet, filed in Documents. */
export const jobMeasurementSignedCopySchema = z.object({ documentId: uuid }).strict();
export type JobMeasurementSignedCopy = z.infer<typeof jobMeasurementSignedCopySchema>;

// --- 2.1: works stages read from the site's records, and how the job is billed -----------------

/**
 * What finishes a works booking's stage on site: the booking itself, the first day of work (an
 * attendance row, a verified client measurement or a daily report sent in), or every job line
 * measured to its agreed quantity. A stage with none is matched by name, as before.
 */
export const WORKS_STAGE_TRIGGERS = ["on_booking", "start_of_work", "all_measured"] as const;
export type WorksTrigger = (typeof WORKS_STAGE_TRIGGERS)[number];
export const WORKS_TRIGGER_LABEL: Record<WorksTrigger, string> = {
  on_booking: "On booking",
  start_of_work: "On the first day of work (attendance, measurement or daily report)",
  all_measured: "When every line is measured",
};
/** A stage with one of these triggers is an advance: demanded as a stage even when the job is billed by measurement. */
export const ADVANCE_TRIGGERS: readonly WorksTrigger[] = ["on_booking", "start_of_work"];

/** How a works booking is billed: its payment stages, or running bills from the measurement (2.2). */
export const BILLING_MODES = ["stages", "measurement"] as const;
export type BillingMode = (typeof BILLING_MODES)[number];
export const BILLING_MODE_LABEL: Record<BillingMode, string> = { stages: "by stages", measurement: "by measurement" };

/** PUT /api/bookings/:id/stages/:stageId/works-trigger: null goes back to the name match. */
export const worksTriggerSchema = z.object({ trigger: z.enum(WORKS_STAGE_TRIGGERS).nullable() }).strict();
/** PUT /api/bookings/:id/billing-mode. */
export const billingModeSchema = z.object({ mode: z.enum(BILLING_MODES) }).strict();
