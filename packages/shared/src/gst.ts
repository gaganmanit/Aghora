import { roundDiv } from "./money";
import { tdsAmount } from "./tds";

export interface LineInput {
  /** Decimal string, up to 3 decimals, e.g. "10", "2.5", "0.125". */
  qty: string;
  ratePaise: number;
  /** GST rate in basis points (1800 = 18%). */
  gstBps: number;
  interState: boolean;
}

export interface LineTax {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface DocTotals extends LineTax {
  tdsPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  payablePaise: number;
}

const QTY_RE = /^(\d+)(?:\.(\d{1,3}))?$/;

function nonNegInt(v: number, name: string): void {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${name} must be a non-negative integer`);
}

export function computeLine(input: LineInput): LineTax {
  const m = QTY_RE.exec(input.qty.trim());
  if (!m) throw new RangeError(`invalid qty: "${input.qty}"`);
  nonNegInt(input.ratePaise, "ratePaise");
  nonNegInt(input.gstBps, "gstBps");
  const qty1000 = BigInt(m[1]!) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0"));
  const taxablePaise = roundDiv(qty1000 * BigInt(input.ratePaise), 1000n);
  const t = BigInt(taxablePaise);
  const bps = BigInt(input.gstBps);
  if (input.interState) {
    return { taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: roundDiv(t * bps, 10000n) };
  }
  // Each of CGST/SGST is on half the rate: taxable * (bps/2) / 10000.
  const half = roundDiv(t * bps, 20000n);
  return { taxablePaise, cgstPaise: half, sgstPaise: half, igstPaise: 0 };
}

/** Sum line values (tax is not recomputed on the document total). TDS applies to taxable only. */
export function computeDocTotals(
  lines: readonly LineTax[],
  opts: { tdsBps?: number; roundToRupee: boolean },
): DocTotals {
  let taxablePaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;
  for (const l of lines) {
    taxablePaise += l.taxablePaise;
    cgstPaise += l.cgstPaise;
    sgstPaise += l.sgstPaise;
    igstPaise += l.igstPaise;
  }
  const raw = taxablePaise + cgstPaise + sgstPaise + igstPaise;
  const roundedTotal = opts.roundToRupee ? roundDiv(BigInt(raw), 100n) * 100 : raw;
  const roundOffPaise = roundedTotal - raw;
  const tdsPaise = opts.tdsBps ? tdsAmount(taxablePaise, opts.tdsBps) : 0;
  return {
    taxablePaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    tdsPaise,
    roundOffPaise,
    totalPaise: roundedTotal,
    payablePaise: roundedTotal - tdsPaise,
  };
}
