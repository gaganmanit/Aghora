/**
 * GSTR-2B (auto-drafted ITC statement) JSON as downloaded from the GST portal
 * (Returns > GSTR-2B > Download JSON) or returned by the GSTN returns API.
 *
 * Shape (portal download; the API wraps the same object in one more `data`):
 *   { data: { gstin, rtnprd: "MMYYYY", version, gendt: "DD-MM-YYYY",
 *     docdata: { b2b: [ { ctin, trdnm, supfildt, supprd,
 *       inv: [ { inum, typ, dt: "DD-MM-YYYY", val, pos, rev: "Y"|"N", itcavl: "Y"|"N"|"T", rsn,
 *         items: [ { num, rt, txval, igst, cgst, sgst, cess } ] } ] } ],
 *       b2ba, cdnr, cdnra, isd, impg, impgsez, ... } } }
 * Amounts are rupees (numbers with up to 2 decimals). The older GSTR-2A layout
 * (`idt`, `itms: [{ num, itm_det: {...} }]`) is read too.
 *
 * Only B2B invoices are reconciled against purchase bills; other sections are counted
 * and reported as skipped.
 */

export interface Gstr2bInvoice {
  /** Supplier GSTIN (ctin), upper case. */
  ctin: string;
  supplierName: string | null;
  invoiceNo: string;
  /** YYYY-MM-DD */
  invoiceDate: string;
  invoiceValuePaise: number;
  taxablePaise: number;
  igstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  cessPaise: number;
  placeOfSupply: string | null;
  reverseCharge: boolean;
  /** itcavl: "N" means the portal says ITC is not available on it. */
  itcAvailable: boolean;
  invoiceType: string | null;
  /** Supplier's GSTR-1 period, YYYY-MM, when given. */
  supplierPeriod: string | null;
}

export interface Gstr2bParsed {
  /** The recipient GSTIN of the statement (ours), when present. */
  gstin: string | null;
  /** Return period as YYYY-MM, when present. */
  period: string | null;
  generatedOn: string | null;
  invoices: Gstr2bInvoice[];
  /** Sections present but not reconciled (credit notes, amendments, imports...) with their record counts. */
  skipped: Array<{ section: string; count: number }>;
}

export class Gstr2bFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Gstr2bFormatError";
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Rupees (number or numeric string) to whole paise; absent is 0. */
export function rupeesToPaiseLoose(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  if (!Number.isFinite(n)) throw new Gstr2bFormatError(`Not an amount: ${String(v)}`);
  return Math.round(n * 100);
}

/** "24-11-2016" or "24/11/2016" (or already ISO) to "2016-11-24". */
export function ddmmyyyyToIso(v: unknown): string {
  const s = String(v ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (!m) throw new Gstr2bFormatError(`Not a date (DD-MM-YYYY): ${s || "(empty)"}`);
  const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) throw new Gstr2bFormatError(`Not a real date: ${s}`);
  return iso;
}

/** "112026" (MMYYYY) to "2026-11". */
export function mmyyyyToPeriod(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const m = /^(\d{2})(\d{4})$/.exec(s);
  if (!m) return null;
  const month = Number(m[1]);
  return month >= 1 && month <= 12 ? `${m[2]}-${m[1]}` : null;
}

/** Finds the object that carries `docdata` (portal file: data; API: data.data). */
function statementRoot(json: unknown): Obj {
  let node: unknown = json;
  for (let depth = 0; depth < 4 && isObj(node); depth++) {
    if (isObj(node.docdata)) return node;
    node = node.data;
  }
  throw new Gstr2bFormatError("This is not a GSTR-2B JSON file: no docdata section found");
}

function itemTotals(inv: Obj) {
  const t = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const items = Array.isArray(inv.items) ? inv.items : Array.isArray(inv.itms) ? inv.itms : null;
  if (items && items.length > 0) {
    for (const raw of items) {
      const it = isObj(raw) && isObj(raw.itm_det) ? raw.itm_det : raw;
      if (!isObj(it)) continue;
      t.taxable += rupeesToPaiseLoose(it.txval);
      t.igst += rupeesToPaiseLoose(it.igst ?? it.iamt);
      t.cgst += rupeesToPaiseLoose(it.cgst ?? it.camt);
      t.sgst += rupeesToPaiseLoose(it.sgst ?? it.samt);
      t.cess += rupeesToPaiseLoose(it.cess ?? it.csamt);
    }
    return t;
  }
  // Some exports carry the totals on the invoice itself.
  return {
    taxable: rupeesToPaiseLoose(inv.txval),
    igst: rupeesToPaiseLoose(inv.igst),
    cgst: rupeesToPaiseLoose(inv.cgst),
    sgst: rupeesToPaiseLoose(inv.sgst),
    cess: rupeesToPaiseLoose(inv.cess),
  };
}

const flag = (v: unknown, yes = "Y") => String(v ?? "").trim().toUpperCase() === yes;

/** Parses a GSTR-2B JSON document (already JSON.parse'd). Throws Gstr2bFormatError on a malformed file. */
export function parseGstr2b(json: unknown): Gstr2bParsed {
  const root = statementRoot(json);
  const docdata = root.docdata as Obj;
  const invoices: Gstr2bInvoice[] = [];
  const b2b = docdata.b2b === undefined ? [] : docdata.b2b;
  if (!Array.isArray(b2b)) throw new Gstr2bFormatError("docdata.b2b must be a list of suppliers");
  b2b.forEach((supplier, si) => {
    if (!isObj(supplier)) throw new Gstr2bFormatError(`b2b[${si}] is not a supplier record`);
    const ctin = String(supplier.ctin ?? "").trim().toUpperCase();
    if (!ctin) throw new Gstr2bFormatError(`b2b[${si}] has no supplier GSTIN (ctin)`);
    const invs = Array.isArray(supplier.inv) ? supplier.inv : [];
    invs.forEach((raw, ii) => {
      if (!isObj(raw)) throw new Gstr2bFormatError(`b2b[${si}].inv[${ii}] is not an invoice`);
      const invoiceNo = String(raw.inum ?? "").trim();
      if (!invoiceNo) throw new Gstr2bFormatError(`An invoice of ${ctin} has no number (inum)`);
      const t = itemTotals(raw);
      invoices.push({
        ctin,
        supplierName: typeof supplier.trdnm === "string" && supplier.trdnm.trim() ? supplier.trdnm.trim() : null,
        invoiceNo,
        invoiceDate: ddmmyyyyToIso(raw.dt ?? raw.idt),
        invoiceValuePaise: rupeesToPaiseLoose(raw.val),
        taxablePaise: t.taxable,
        igstPaise: t.igst,
        cgstPaise: t.cgst,
        sgstPaise: t.sgst,
        cessPaise: t.cess,
        placeOfSupply: raw.pos === undefined || raw.pos === null ? null : String(raw.pos).padStart(2, "0"),
        reverseCharge: flag(raw.rev ?? raw.rchrg),
        itcAvailable: !flag(raw.itcavl, "N"),
        invoiceType: typeof raw.typ === "string" ? raw.typ : typeof raw.inv_typ === "string" ? raw.inv_typ : null,
        supplierPeriod: mmyyyyToPeriod(supplier.supprd),
      });
    });
  });

  const skipped: Gstr2bParsed["skipped"] = [];
  for (const [section, value] of Object.entries(docdata)) {
    if (section === "b2b" || !Array.isArray(value)) continue;
    let count = 0;
    for (const entry of value) {
      const inner = isObj(entry) ? (entry.inv ?? entry.nt ?? entry.doclist ?? entry.boe) : undefined;
      count += Array.isArray(inner) ? inner.length : 1;
    }
    if (count > 0) skipped.push({ section, count });
  }

  return {
    gstin: typeof root.gstin === "string" ? root.gstin.trim().toUpperCase() : null,
    period: mmyyyyToPeriod(root.rtnprd),
    generatedOn: root.gendt ? ddmmyyyyToIsoOrNull(root.gendt) : null,
    invoices,
    skipped,
  };
}

function ddmmyyyyToIsoOrNull(v: unknown): string | null {
  try {
    return ddmmyyyyToIso(v);
  } catch {
    return null;
  }
}

/** Total tax (IGST + CGST + SGST + cess) of an invoice. */
export const gstr2bTax = (i: Pick<Gstr2bInvoice, "igstPaise" | "cgstPaise" | "sgstPaise" | "cessPaise">) =>
  i.igstPaise + i.cgstPaise + i.sgstPaise + i.cessPaise;
