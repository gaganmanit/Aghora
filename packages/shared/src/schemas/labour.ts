import { z } from "zod";
import { LABOUR_SKILLS } from "./masters";
import { dateSchema } from "./accounting";

export const ATTENDANCE_STATUSES = ["P", "H", "A"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const WAGE_SHEET_PREFIX = "WS";

/** Supervisors may mark attendance up to this many days back; older dates need a manager or the owner. */
export const ATTENDANCE_BACKDATE_DAYS = 7;
export const MAX_OT_HOURS = 24;
/** Longest range the attendance grid returns. */
export const MAX_ATTENDANCE_RANGE_DAYS = 92;

const OT_RE = /^(\d{1,2})(?:\.(\d))?$/;

/** Overtime hours (number or string), 0–24 with at most one decimal, as a string such as "4.0". */
export const otHoursSchema = z.union([z.number(), z.string()]).transform((value, ctx) => {
  const m = OT_RE.exec(String(value).trim());
  const hours = m ? Number(`${m[1]}.${m[2] ?? 0}`) : NaN;
  if (!m || hours > MAX_OT_HOURS) {
    ctx.addIssue({ code: "custom", message: `OT hours must be 0 to ${MAX_OT_HOURS} with at most one decimal` });
    return z.NEVER;
  }
  return `${Number(m[1])}.${m[2] ?? 0}`;
});

/** Values shown when the operator first edited a row. Null means it was unmarked. */
const attendanceObservationSchema = z.object({
  status: z.enum(ATTENDANCE_STATUSES),
  otHours: otHoursSchema,
  taskId: z.string().uuid().nullable(),
}).strict();

export const attendanceEntrySchema = z
  .object({
    partyId: z.string().uuid(),
    expected: attendanceObservationSchema.nullable().optional(),
    status: z.enum(ATTENDANCE_STATUSES),
    otHours: otHoursSchema.default("0.0"),
    /** The project task / BOQ activity the labourer worked on (labour cost by task). */
    taskId: z.string().uuid().nullish(),
  })
  .strict();

/** Body of PUT /api/projects/:id/attendance/:date: one entry per labourer, with the phone's position. */
export const attendanceMarkSchema = z
  .object({
    entries: z.array(attendanceEntrySchema).min(1).max(500),
    expectedOperatorId: z.string().uuid().optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if ((body.lat === undefined) !== (body.lng === undefined)) {
      ctx.addIssue({ code: "custom", path: ["lat"], message: "Give latitude and longitude together" });
    }
    const seen = new Set<string>();
    body.entries.forEach((e, i) => {
      if (seen.has(e.partyId)) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "partyId"], message: "Each labourer appears once" });
      }
      seen.add(e.partyId);
      if (e.status === "A" && Number(e.otHours) > 0) {
        ctx.addIssue({ code: "custom", path: ["entries", i, "otHours"], message: "No overtime on an absent day" });
      }
    });
  });
export type AttendanceMark = z.infer<typeof attendanceMarkSchema>;

const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

const fromNotAfterTo = (r: { from: string; to: string }) => r.from <= r.to;

/** Query of GET /api/projects/:id/attendance. */
export const attendanceRangeSchema = z
  .object({ from: dateSchema, to: dateSchema })
  .refine(fromNotAfterTo, { message: "from must not be after to", path: ["to"] })
  .refine((r) => daysBetween(r.from, r.to) < MAX_ATTENDANCE_RANGE_DAYS, {
    message: `Ask for at most ${MAX_ATTENDANCE_RANGE_DAYS} days at a time`,
    path: ["to"],
  });

/** Body of POST /api/wage-sheets: wages for a project's unbilled attendance in a date range. */
export const wageSheetCreateSchema = z
  .object({ projectId: z.string().uuid(), from: dateSchema, to: dateSchema })
  .strict()
  .refine(fromNotAfterTo, { message: "from must not be after to", path: ["to"] });
export type WageSheetCreate = z.infer<typeof wageSheetCreateSchema>;

/** Pay a posted wage sheet in one payment voucher; optionally set off each labourer's open advance (Pass 7, 4.5). */
/**
 * POST /api/wage-sheets/:id/pay. A sheet from before Pass 7 is paid only after the owner has
 * confirmed its earlier payments were checked (POST /api/wage-sheets/:id/confirm-earlier-payments).
 */
export const wageSheetPaySchema = z
  .object({
    cashBankAccountId: z.string().uuid(),
    setOffAdvances: z.boolean(),
    /** Pass 8, 4.1: the cheque or UTR number (Group 1's field); dropped when advances cover it all (a journal). */
    instrumentRef: z.string().trim().min(1).max(40).nullish(),
  })
  .strict();
export type WageSheetPay = z.infer<typeof wageSheetPaySchema>;

// --- Pass 9, 4.1 (research L1): a new labourer added on site ------------------------------------

/**
 * Body of POST /api/projects/:id/labourers: the supervisor adds a labourer who has just arrived.
 * No daily rate: the office sets it (PUT /api/labourers/:id/rate) before his wages are worked out.
 */
export const newLabourerSchema = z
  .object({
    name: z.string().trim().min(2, "Enter the labourer's name").max(150),
    phone: z.string().trim().regex(/^\+?\d{10,15}$/, "Phone must be 10 to 15 digits").nullish(),
    skill: z.enum(LABOUR_SKILLS),
    /** Review I-4: one id per labourer the person means, kept across retries on a poor network. */
    requestId: z.string().uuid().optional(),
    /** Review I-4: the login that opened the dialog; another login is refused. */
    expectedOperatorId: z.string().uuid().optional(),
    /** Add even though a labourer with the same name is on the list (after LABOURER_POSSIBLE_DUPLICATE). */
    confirmDuplicate: z.boolean().optional(),
  })
  .strict();
export type NewLabourer = z.infer<typeof newLabourerSchema>;

/** Body of PUT /api/labourers/:id/rate (the office). */
export const labourerRateSchema = z.object({ dailyRatePaise: z.number().int().min(1, "Enter a daily rate above zero").max(10_000_000) }).strict();

// --- Pass 11, 3.5 (research L1): a gang in one go, with rates -------------------------------------

/** Rows of a gang the office adds at once. */
export const GANG_MAX_ROWS = 50;

/** The list header of labourers: the daily rate is in rupees; the skill as on the party form. */
export const LABOUR_IMPORT_HEADER = ["name", "skill", "phone", "daily_rate"] as const;

/**
 * One row of the gang grid as typed. Each row is checked on the server and a mistake is shown on its
 * row (a missing rate, an unknown skill), so the shape here is loose.
 */
export const gangRowSchema = z
  .object({
    name: z.string().max(150),
    skill: z.string().max(40),
    phone: z.string().max(20).nullish(),
    dailyRatePaise: z.number().int().min(0).max(10_000_000).nullish(),
  })
  .strict();
export type GangRow = z.infer<typeof gangRowSchema>;

export const gangSchema = z
  .object({
    requestId: z.string().uuid(),
    rows: z.array(gangRowSchema).min(1, "Add at least one labourer").max(GANG_MAX_ROWS, `Up to ${GANG_MAX_ROWS} labourers at a time`),
    /** Row numbers of possible duplicates to add anyway. */
    createAnyway: z.array(z.number().int().min(1)).max(GANG_MAX_ROWS).optional(),
  })
  .strict();
export type Gang = z.infer<typeof gangSchema>;

/** "Semi skilled", "semi-skilled" and "SEMI_SKILLED" are all semi_skilled; anything else is null. */
export function readSkill(text: string): (typeof LABOUR_SKILLS)[number] | null {
  const key = text.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (LABOUR_SKILLS as readonly string[]).includes(key) ? (key as (typeof LABOUR_SKILLS)[number]) : null;
}

/** Pass 11, 3.6 (research L2): the answer the labour consultant gave about registration, and its date. */
export const headcountAnswerSchema = z
  .object({
    answer: z.string().trim().min(5, "Write the answer in at least 5 characters").max(500),
    answeredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date"),
  })
  .strict();
export type HeadcountAnswerInput = z.infer<typeof headcountAnswerSchema>;

/** Shown beside the headcount: whose workers count is for the consultant. */
export const HEADCOUNT_NOTE =
  "The count is labourers marked present plus contractors' workers on the daily report. Whether contractors' workers count, and which registrations apply, is for your labour consultant or the CA to confirm.";
