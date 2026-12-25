import { z } from "zod";
import { parseCsv } from "./bankcsv";
import { ERROR_MESSAGES } from "./messages";
import { normaliseIndianMobile } from "./phone";
import { CSV_FORMULA_RE } from "./schemas/procurement";

/**
 * Review M-1: a phone cell as a contact list or our own export writes it: +91 and spaces or dashes,
 * maybe with the apostrophe `csvCell` puts before a leading +. Such a cell is not a formula.
 */
const PHONE_CELL_RE = /^'?\+?[\d\s-]+$/;

/** A phone cell as read from a list: the apostrophe dropped, and an Indian mobile as its ten digits. */
export function importPhone(cell: string): string {
  const v = cell.trim().replace(/^'/, "");
  return v ? normaliseIndianMobile(v) : "";
}

/** Pass 11, 1.6: the lists that come in through one import, with a preview and a retry-safe run. */
export const IMPORT_KINDS = ["items", "parties", "labourers", "opening_stock", "rate_card", "trade_rates"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const IMPORT_ROW_STATUSES = ["new", "already_there", "possible_duplicate", "error"] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

export const importRequestSchema = z
  .object({
    csv: z.string().min(1).max(500_000),
    createAnyway: z.array(z.number().int().min(1)).max(500).optional(),
    requestId: z.string().uuid(),
  })
  .strict();
export type ImportRequest = z.infer<typeof importRequestSchema>;

/** One row of a checked list, as the preview and a refusal show it. */
export interface ImportRowResult {
  row: number;
  status: ImportRowStatus;
  /** What the row is (an item's code, a party's name), for the table. */
  label?: string;
  message?: string;
}

/** What an import answers: the rows, and how many were added. */
export interface ImportResult {
  rows: ImportRowResult[];
  added: number;
  skipped: number;
}

/**
 * Reads a CSV list whose first line starts with `header` in order (columns after it are ignored).
 * Blank lines are skipped; rows are numbered from 1, the first line after the header. A cell that
 * starts like a spreadsheet formula is an error on its row (a plain negative number is not, nor, in
 * a `phone` column, a number like +91 98260 00111: review M-1 reads it as the ten digits).
 */
export function readCsvList<H extends string>(
  csv: string,
  header: readonly H[],
  maxRows: number,
): { error?: string; rows: Array<{ row: number; cells: Record<H, string>; error?: string }> } {
  const all = parseCsv(csv);
  const head = (all[0] ?? []).map((h) => h.trim().toLowerCase());
  if (header.some((h, i) => head[i] !== h)) return { error: ERROR_MESSAGES.IMPORT_HEADER(header.join(",")), rows: [] };
  const body = all.slice(1);
  if (body.length === 0) return { error: ERROR_MESSAGES.IMPORT_NO_ROWS, rows: [] };
  if (body.length > maxRows) return { error: ERROR_MESSAGES.IMPORT_TOO_MANY(maxRows), rows: [] };
  return {
    rows: body.map((raw, i) => {
      const isPhone = (j: number) => header[j] === "phone" && PHONE_CELL_RE.test((raw[j] ?? "").trim());
      const cells = Object.fromEntries(header.map((h, j) => [h, isPhone(j) ? importPhone(raw[j] ?? "") : (raw[j] ?? "").trim()])) as Record<H, string>;
      const formula = raw.slice(0, header.length).some((c, j) => !isPhone(j) && CSV_FORMULA_RE.test(c) && !/^-?\d+(\.\d+)?$/.test(c.trim()));
      return formula ? { row: i + 1, cells, error: ERROR_MESSAGES.IMPORT_FORMULA } : { row: i + 1, cells };
    }),
  };
}
