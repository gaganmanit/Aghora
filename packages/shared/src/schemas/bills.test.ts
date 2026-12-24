import { describe, expect, it } from "vitest";
import {
  lateBillYearNote,
  normalizeBillNo,
  purchaseBillAmounts,
  purchaseBillCreateSchema,
  salesInvoiceAmounts,
  salesInvoiceLineSchema,
} from "./bills";

describe("normalizeBillNo", () => {
  it("ignores case, spaces and punctuation", () => {
    expect(normalizeBillNo("inv-12")).toBe("INV12");
    expect(normalizeBillNo("INV 12")).toBe(normalizeBillNo("Inv/12."));
    expect(normalizeBillNo("--")).toBe("");
  });
});

describe("purchaseBillAmounts", () => {
  it("10 bags at ₹350 + 18% in-state with 2% TDS: payable ₹4,060", () => {
    const { lines, totals } = purchaseBillAmounts([{ qty: "10", ratePaise: 35_000, gstBps: 1800 }], {
      interState: false,
      tdsBps: 200,
    });
    expect(lines).toEqual([{ taxablePaise: 350_000, cgstPaise: 31_500, sgstPaise: 31_500, igstPaise: 0 }]);
    expect(totals).toMatchObject({ totalPaise: 413_000, roundOffPaise: 0, tdsPaise: 7_000, payablePaise: 406_000 });
  });
});

describe("salesInvoiceAmounts", () => {
  it("₹10,00,000 at 18% inter-state is IGST ₹1,80,000", () => {
    const { totals } = salesInvoiceAmounts([{ taxablePaise: 100_000_000, gstBps: 1800 }], { interState: true });
    expect(totals).toMatchObject({ igstPaise: 18_000_000, totalPaise: 118_000_000, tdsPaise: 0 });
  });
});

describe("schemas", () => {
  const line = { description: "Cement", accountId: "00000000-0000-4000-8000-000000000001", qty: 2.5, unit: "bag", ratePaise: 100, gstBps: 1800 };
  const bill = {
    partyId: "00000000-0000-4000-8000-000000000002",
    billNo: "A-1",
    billDate: "2026-12-11",
    placeOfSupply: "23",
    lines: [line],
  };

  it("accepts a numeric qty, defaults itcEligible and the SAC", () => {
    const parsed = purchaseBillCreateSchema.parse(bill);
    expect(parsed.lines[0]).toMatchObject({ qty: "2.5", itcEligible: true });
    expect(salesInvoiceLineSchema.parse({ description: "RA bill", taxablePaise: 1, gstBps: 1800 }).sac).toBe("9954");
  });

  it("rejects zero or over-precise quantities, and lines worth more than ₹1,000 crore", () => {
    expect(purchaseBillCreateSchema.safeParse({ ...bill, lines: [{ ...line, qty: "0" }] }).success).toBe(false);
    expect(purchaseBillCreateSchema.safeParse({ ...bill, lines: [{ ...line, qty: "1.2345" }] }).success).toBe(false);
    const huge = { ...line, qty: "100000", ratePaise: 1_000_000_000_000 };
    expect(purchaseBillCreateSchema.safeParse({ ...bill, lines: [huge] }).success).toBe(false);
  });
});

describe("review M-6: a late bill that crosses the financial year", () => {
  it("names both years when they differ", () => {
    expect(lateBillYearNote("2026-03-28", "2026-04-03")).toBe("This bill is dated in 25-26 and posts in 26-27. CA to confirm.");
    expect(lateBillYearNote("2026-12-28", "2027-01-03")).toBeNull();
    expect(lateBillYearNote("2026-03-28", null)).toBeNull();
    expect(lateBillYearNote("2026-03-28", "2026-03-28")).toBeNull();
    expect(lateBillYearNote("", "2026-04-01")).toBeNull();
  });
});
