import { z } from "zod";
import { parseCsv } from "./bankcsv";
import { ERROR_MESSAGES } from "./messages";
import { CSV_FORMULA_RE } from "./schemas/procurement";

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
 * starts like a spreadsheet formula is an error on its row (a plain negative number is not).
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
      const cells = Object.fromEntries(header.map((h, j) => [h, (raw[j] ?? "").trim()])) as Record<H, string>;
      const formula = raw.slice(0, header.length).some((c) => CSV_FORMULA_RE.test(c) && !/^-?\d+(\.\d+)?$/.test(c.trim()));
      return formula ? { row: i + 1, cells, error: ERROR_MESSAGES.IMPORT_FORMULA } : { row: i + 1, cells };
    }),
  };
}
