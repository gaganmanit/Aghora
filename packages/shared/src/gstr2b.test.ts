import { describe, expect, it } from "vitest";
import { ddmmyyyyToIso, Gstr2bFormatError, gstr2bTax, mmyyyyToPeriod, parseGstr2b } from "./gstr2b";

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
