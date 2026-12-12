/**
 * Bank statement CSV import: a small RFC 4180 reader, column mappings and presets for the
 * usual net-banking CSV downloads of HDFC, SBI and ICICI. Banks change their layouts, so the
 * presets only pre-fill a mapping the user can change (every column is chosen by header).
 *
 * Sign convention: amountPaise > 0 is money into the account (deposit / credit on the
 * statement), < 0 money out (withdrawal / debit on the statement).
 */

export const DATE_FORMATS = ["DD/MM/YYYY", "DD/MM/YY", "DD-MM-YYYY", "DD-MM-YY", "DD MMM YYYY", "DD-MMM-YYYY", "DD-MMM-YY", "YYYY-MM-DD", "MM/DD/YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export interface ColumnMapping {
  /** Header text of each column (matched ignoring case, spaces and punctuation). */
  date: string;
  description: string;
  ref?: string | null;
  /** Either separate withdrawal and deposit columns ... */
  withdrawal?: string | null;
  deposit?: string | null;
  /** ... or one signed amount column (optionally with a Dr/Cr column). */
  amount?: string | null;
  drCr?: string | null;
  balance?: string | null;
  dateFormat: DateFormat;
}

export const BANK_PRESETS = {
  hdfc: {
    label: "HDFC Bank (net banking, delimited)",
    mapping: {
      date: "Date",
      description: "Narration",
      ref: "Chq./Ref.No.",
      withdrawal: "Withdrawal Amt.",
      deposit: "Deposit Amt.",
      balance: "Closing Balance",
      dateFormat: "DD/MM/YY",
    },
  },
  sbi: {
    label: "State Bank of India (account statement)",
    mapping: {
      date: "Txn Date",
      description: "Description",
      ref: "Ref No./Cheque No.",
      withdrawal: "Debit",
      deposit: "Credit",
      balance: "Balance",
      dateFormat: "DD MMM YYYY",
    },
  },
  icici: {
    label: "ICICI Bank (detailed statement)",
    mapping: {
      date: "Transaction Date",
      description: "Transaction Remarks",
      ref: "Cheque Number",
      withdrawal: "Withdrawal Amount (INR )",
      deposit: "Deposit Amount (INR )",
      balance: "Balance (INR )",
      dateFormat: "DD/MM/YYYY",
    },
  },
} as const satisfies Record<string, { label: string; mapping: ColumnMapping }>;
export type BankPreset = keyof typeof BANK_PRESETS;

/** Reads CSV text into rows of cells (quoted fields, doubled quotes, CRLF/LF; a leading BOM is dropped). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Header text for matching: lower case letters and digits only. */
export const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const s = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dt = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== s ? null : s;
}

/** A statement date in `format` as YYYY-MM-DD, or null. A trailing time ("12:30:00") is ignored. */
export function parseStatementDate(raw: string, format: DateFormat): string | null {
  const v = raw.trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, "");
  let m: RegExpExecArray | null;
  switch (format) {
    case "YYYY-MM-DD":
      m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
      return m ? iso(+m[1]!, +m[2]!, +m[3]!) : null;
    case "MM/DD/YYYY":
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
      return m ? iso(+m[3]!, +m[1]!, +m[2]!) : null;
    case "DD MMM YYYY":
    case "DD-MMM-YYYY":
    case "DD-MMM-YY":
      m = /^(\d{1,2})[\s-]+([A-Za-z]{3,4})[\s-]+(\d{2,4})$/.exec(v);
      if (!m) return null;
      return MONTHS[m[2]!.toLowerCase()] ? iso(+m[3]!, MONTHS[m[2]!.toLowerCase()]!, +m[1]!) : null;
    default:
      m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(v);
      return m ? iso(+m[3]!, +m[2]!, +m[1]!) : null;
  }
}

/** "1,23,456.70", "₹ 500", "(250.00)", "1,000.00 Cr" to signed paise; empty is null. */
export function parseStatementAmount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  let v = raw.trim();
  if (v === "" || v === "-" || v === "--") return null;
  let sign = 1;
  if (/\bdr\.?$/i.test(v)) sign = -1;
  v = v.replace(/\b(cr|dr)\.?$/i, "").trim();
  if (/^\(.*\)$/.test(v)) {
    sign = -sign;
    v = v.slice(1, -1);
  }
  v = v.replace(/[₹,\s]|INR|Rs\.?/gi, "");
  if (v.startsWith("-")) {
    sign = -sign;
    v = v.slice(1);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return Number.NaN;
  const [whole, frac = ""] = v.split(".");
  return sign * (Number(whole) * 100 + Number(frac.padEnd(2, "0")));
}

export interface StatementLine {
  /** 1-based row of the CSV the line came from. */
  rowNo: number;
  date: string;
  description: string;
  ref: string | null;
  amountPaise: number;
  balancePaise: number | null;
}

export interface MappedStatement {
  headerRow: number;
  lines: StatementLine[];
  errors: Array<{ rowNo: number; message: string }>;
  /** Rows after the table that were not transactions (totals, footers), skipped. */
  ignored: number;
}

/** Index of `header` in a header row, or -1. */
function col(headers: string[], header: string | null | undefined): number {
  if (!header) return -1;
  const k = headerKey(header);
  return headers.findIndex((h) => headerKey(h) === k);
}

/** The first row (among the first 40) holding the mapping's date and description headers. */
export function findHeaderRow(rows: string[][], mapping: Pick<ColumnMapping, "date" | "description">): number {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    if (col(rows[i]!, mapping.date) >= 0 && col(rows[i]!, mapping.description) >= 0) return i;
  }
  return -1;
}

/** The preset whose headers appear in the file, if any. */
export function detectPreset(rows: string[][]): BankPreset | null {
  for (const [id, p] of Object.entries(BANK_PRESETS) as Array<[BankPreset, (typeof BANK_PRESETS)[BankPreset]]>) {
    const at = findHeaderRow(rows, p.mapping);
    if (at >= 0 && (col(rows[at]!, p.mapping.withdrawal) >= 0 || col(rows[at]!, p.mapping.deposit) >= 0)) return id;
  }
  return null;
}

/**
 * Applies a column mapping to CSV rows. Rows before the header row are preamble; rows whose
 * date cell is not a date (separator lines, "Opening balance", totals) are ignored, and rows
 * with a date but a bad amount are reported as errors.
 */
export function mapStatement(rows: string[][], mapping: ColumnMapping): MappedStatement {
  const headerRow = findHeaderRow(rows, mapping);
  if (headerRow < 0) {
    return { headerRow: -1, lines: [], errors: [{ rowNo: 0, message: `No header row with "${mapping.date}" and "${mapping.description}" columns` }], ignored: 0 };
  }
  const h = rows[headerRow]!;
  const idx = {
    date: col(h, mapping.date),
    description: col(h, mapping.description),
    ref: col(h, mapping.ref),
    withdrawal: col(h, mapping.withdrawal),
    deposit: col(h, mapping.deposit),
    amount: col(h, mapping.amount),
    drCr: col(h, mapping.drCr),
    balance: col(h, mapping.balance),
  };
  const errors: MappedStatement["errors"] = [];
  if (idx.amount < 0 && idx.withdrawal < 0 && idx.deposit < 0) {
    errors.push({ rowNo: headerRow + 1, message: "Map an amount column, or withdrawal and deposit columns" });
    return { headerRow, lines: [], errors, ignored: 0 };
  }
  const lines: StatementLine[] = [];
  let ignored = 0;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const rowNo = i + 1;
    const date = parseStatementDate(r[idx.date] ?? "", mapping.dateFormat);
    if (!date) {
      ignored++;
      continue;
    }
    let amount: number | null;
    if (idx.amount >= 0) {
      amount = parseStatementAmount(r[idx.amount]);
      const dc = idx.drCr >= 0 ? (r[idx.drCr] ?? "").trim().toUpperCase() : "";
      if (amount !== null && !Number.isNaN(amount) && (dc.startsWith("DR") || dc === "D")) amount = -Math.abs(amount);
      if (amount !== null && !Number.isNaN(amount) && (dc.startsWith("CR") || dc === "C")) amount = Math.abs(amount);
    } else {
      const out = parseStatementAmount(idx.withdrawal >= 0 ? r[idx.withdrawal] : undefined);
      const inn = parseStatementAmount(idx.deposit >= 0 ? r[idx.deposit] : undefined);
      if (Number.isNaN(out) || Number.isNaN(inn)) amount = Number.NaN;
      else amount = (inn ? Math.abs(inn) : 0) - (out ? Math.abs(out) : 0);
      if ((out ?? 0) === 0 && (inn ?? 0) === 0) amount = null;
    }
    if (amount === null || Number.isNaN(amount) || amount === 0) {
      errors.push({ rowNo, message: amount === null || amount === 0 ? "No amount on this row" : "Amount is not a number" });
      continue;
    }
    const bal = idx.balance >= 0 ? parseStatementAmount(r[idx.balance]) : null;
    lines.push({
      rowNo,
      date,
      description: (r[idx.description] ?? "").trim().replace(/\s+/g, " ").slice(0, 500) || "(no narration)",
      ref: idx.ref >= 0 ? (r[idx.ref] ?? "").trim().replace(/^0+$/, "").slice(0, 100) || null : null,
      amountPaise: amount,
      balancePaise: bal === null || Number.isNaN(bal) ? null : bal,
    });
  }
  return { headerRow, lines, errors, ignored };
}
