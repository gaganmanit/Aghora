import { describe, expect, it } from "vitest";
import { ddmmyyyyToIso, Gstr2bFormatError, GSTR2B_CDNR_KEYS, gstr2bTax, mmyyyyToPeriod, parseGstr2b } from "./gstr2b";

/** Shaped like a portal download (Returns > GSTR-2B > Download JSON). */
const portal = {
  data: {
    gstin: "23AAAFA1234B1Z9",
    rtnprd: "112026",
    version: "1.0",
    gendt: "14-12-2026",
    docdata: {
      b2b: [
        {
          ctin: "23abcde1234f1z5",
          trdnm: "Ram Civil Works",
          supfildt: "11-12-2026",
          supprd: "112026",
          inv: [
            {
              inum: "RCW/112",
              typ: "R",
              dt: "05-11-2026",
              val: 118000,
              pos: "23",
              rev: "N",
              itcavl: "Y",
              rsn: "",
              items: [
                { num: 1, rt: 18, txval: 60000, igst: 0, cgst: 5400, sgst: 5400, cess: 0 },
                { num: 2, rt: 18, txval: 40000.5, igst: 0, cgst: 3600.05, sgst: 3600.04, cess: 0 },
              ],
            },
            { inum: "RCW/113", typ: "R", dt: "6-11-2026", val: "5900.00", pos: 23, rev: "Y", itcavl: "N", items: [{ txval: 5000, cgst: 450, sgst: 450 }] },
          ],
        },
      ],
      cdnr: [{ ctin: "27ABCDE1234F1Z5", nt: [{ ntnum: "CN1" }, { ntnum: "CN2" }] }],
      impg: [{ refdt: "01-11-2026" }],
    },
  },
};

describe("parseGstr2b", () => {
  it("reads b2b invoices from a portal file, summing items into paise", () => {
    const p = parseGstr2b(portal);
    expect(p.gstin).toBe("23AAAFA1234B1Z9");
    expect(p.period).toBe("2026-11");
    expect(p.generatedOn).toBe("2026-12-14");
    expect(p.invoices).toHaveLength(2);
    const [a, b] = p.invoices;
    expect(a).toMatchObject({
      ctin: "23ABCDE1234F1Z5",
      supplierName: "Ram Civil Works",
      invoiceNo: "RCW/112",
      invoiceDate: "2026-11-05",
      invoiceValuePaise: 11_800_000,
      taxablePaise: 10_000_050,
      cgstPaise: 900_005,
      sgstPaise: 900_004,
      igstPaise: 0,
      placeOfSupply: "23",
      reverseCharge: false,
      itcAvailable: true,
      supplierPeriod: "2026-11",
    });
    expect(gstr2bTax(a!)).toBe(1_800_009);
    expect(b).toMatchObject({ invoiceDate: "2026-11-06", invoiceValuePaise: 590_000, reverseCharge: true, itcAvailable: false });
    expect(p.skipped).toEqual([
      { section: "cdnr", count: 2 },
      { section: "impg", count: 1 },
    ]);
  });

  it("reads the API layout (data.data) and the GSTR-2A item layout (itms / itm_det, idt)", () => {
    const p = parseGstr2b({
      status: 1,
      data: { chksum: "x", data: { rtnprd: "042026", docdata: { b2b: [{ ctin: "27ABCDE1234F1Z5", inv: [{ inum: "9", idt: "01-04-2026", val: 1120, itms: [{ num: 1, itm_det: { txval: 1000, iamt: 120 } }] }] }] } } },
    });
    expect(p.period).toBe("2026-04");
    expect(p.invoices[0]).toMatchObject({ invoiceDate: "2026-04-01", taxablePaise: 100_000, igstPaise: 12_000 });
  });

  it("refuses files that are not GSTR-2B or are malformed", () => {
    expect(() => parseGstr2b({ foo: 1 })).toThrow(Gstr2bFormatError);
    expect(() => parseGstr2b({ data: { docdata: { b2b: [{ inv: [] }] } } })).toThrow(/ctin/);
    expect(() => parseGstr2b({ data: { docdata: { b2b: [{ ctin: "X", inv: [{ inum: "1", dt: "31-02-2026" }] }] } } })).toThrow(/real date/);
    expect(() => parseGstr2b({ data: { docdata: { b2b: [{ ctin: "X", inv: [{ inum: "1", dt: "01-02-2026", val: "abc" }] }] } } })).toThrow(/amount/);
  });

  it("converts dates and periods", () => {
    expect(ddmmyyyyToIso("1/2/2026")).toBe("2026-02-01");
    expect(mmyyyyToPeriod("132026")).toBeNull();
    expect(mmyyyyToPeriod("012027")).toBe("2027-01");
  });
});

/**
 * Pass 8, 1.3: the `cdnr` section (B2B credit and debit notes). Keys as the GSTR-2B API
 * documents them (GSP documentation of GSTN's GSTR-2B "get details" response, read 22 Dec
 * 2026): supplier `ctin`, `trdnm`, `supfildt`, `supprd`, `nt: [...]`; note `ntnum`, `typ`
 * ("C" credit, "D" debit), `suptyp`, `dt`, `val`, `pos`, `rev`, `itcavl`, `rsn`,
 * `diffprcnt`, `srctyp`, `irn`, `irngendate`, `items: [{ num, rt, txval, igst, cgst, sgst, cess }]`.
 * Not yet checked against a file downloaded from the portal: GSTR2B_CDNR_KEYS keeps each name
 * in one place, with the aliases other layouts use.
 */
const cdnrFixture = {
  data: {
    gstin: "23AAAFA1234B1Z9",
    rtnprd: "122026",
    gendt: "14-01-2027",
    docdata: {
      cdnr: [
        {
          ctin: "23ABCDE1234F1Z5",
          trdnm: "Ram Civil Works",
          supfildt: "11-01-2027",
          supprd: "122026",
          nt: [
            {
              ntnum: "CN/45",
              typ: "C",
              suptyp: "R",
              dt: "15-12-2026",
              val: 8968,
              pos: "23",
              rev: "N",
              itcavl: "Y",
              rsn: "",
              diffprcnt: 1,
              srctyp: "",
              irn: "",
              irngendate: "",
              items: [{ num: 1, rt: 18, txval: 7600, igst: 0, cgst: 684, sgst: 684, cess: 0 }],
            },
            { ntnum: "DN/9", typ: "D", suptyp: "R", dt: "16-12-2026", val: 118, pos: "23", rev: "N", itcavl: "Y", items: [{ num: 1, rt: 18, txval: 100, cgst: 9, sgst: 9 }] },
          ],
        },
      ],
    },
  },
};

describe("GSTR-2B credit notes (cdnr)", () => {
  it("reads cdnr credit notes", () => {
    const p = parseGstr2b(cdnrFixture);
    expect(p.creditNotes).toHaveLength(1);
    expect(p.creditNotes[0]).toMatchObject({
      ctin: "23ABCDE1234F1Z5",
      supplierName: "Ram Civil Works",
      invoiceNo: "CN/45",
      invoiceDate: "2026-12-15",
      invoiceValuePaise: 896_800,
      taxablePaise: 760_000,
      cgstPaise: 68_400,
      sgstPaise: 68_400,
      igstPaise: 0,
      invoiceType: "C",
    });
    expect(p.invoices).toEqual([]);
  });

  it("debit-type notes stay skipped", () => {
    const p = parseGstr2b(cdnrFixture);
    expect(p.skipped).toEqual([{ section: "cdnr", count: 1 }]);
  });

  it("reads the other spellings of the note keys", () => {
    const p = parseGstr2b({ data: { docdata: { cdnr: [{ ctin: "27ABCDE1234F1Z5", nt: [{ nt_num: "77", ntty: "c", nt_dt: "01-12-2026", val: 118, txval: 100, igst: 18 }] }] } } });
    expect(p.creditNotes[0]).toMatchObject({ invoiceNo: "77", invoiceDate: "2026-12-01", taxablePaise: 10_000, igstPaise: 1_800 });
    expect(GSTR2B_CDNR_KEYS.noteNo).toEqual(["ntnum", "nt_num"]);
  });

  it("a credit note needs a number and a date", () => {
    expect(() => parseGstr2b({ data: { docdata: { cdnr: [{ ctin: "X", nt: [{ typ: "C", dt: "01-12-2026" }] }] } } })).toThrow(/number/);
    expect(() => parseGstr2b({ data: { docdata: { cdnr: [{ ctin: "X", nt: [{ ntnum: "1", typ: "C" }] }] } } })).toThrow(Gstr2bFormatError);
  });
});
