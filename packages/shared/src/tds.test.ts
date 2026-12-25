import { describe, expect, it } from "vitest";
import { TDS_LIMIT_BELOW_NOTE, TDS_LIMIT_PAST_YEAR_NOTE, tdsAmount, tdsLimitNote, tdsSectionLabel } from "./tds";

describe("tdsAmount", () => {
  it("rounds half up", () => {
    expect(tdsAmount(100000, 100)).toBe(1000);
    expect(tdsAmount(150, 100)).toBe(2); // 1.5 -> 2
    expect(tdsAmount(149, 100)).toBe(1); // 1.49 -> 1
    expect(tdsAmount(0, 100)).toBe(0);
    expect(tdsAmount(12345, 0)).toBe(0);
  });
  it("rejects negatives and non-integers", () => {
    expect(() => tdsAmount(-1, 100)).toThrow(RangeError);
    expect(() => tdsAmount(100, -1)).toThrow(RangeError);
    expect(() => tdsAmount(1.5, 100)).toThrow(RangeError);
  });
});

describe("tdsSectionLabel (Pass 9, 1.3)", () => {
  it("label carries the 393 note", () => {
    expect(tdsSectionLabel("194C")).toBe("194C (CA to confirm: Income-tax Act 2025 section 393 mapping)");
  });
  it("a setting key shows its readable name, then the note", () => {
    expect(tdsSectionLabel("194C-IND")).toBe(
      "194C contractor (individual or HUF) (CA to confirm: Income-tax Act 2025 section 393 mapping)",
    );
  });
});

describe("tdsLimitNote (Pass 12, 4.5): a warning only, CA to confirm", () => {
  const limits = { singleLimitPaise: 3_000_000, yearLimitPaise: 10_000_000 };
  it("a ₹20,000 bill, first of the year: TDS may not be due", () => {
    expect(tdsLimitNote({ section: "194C-IND", billGrossPaise: 2_000_000, yearGrossPaise: 0, ...limits })).toBe(TDS_LIMIT_BELOW_NOTE);
  });
  it("the bill that takes the year past ₹1,00,000: TDS applies", () => {
    expect(tdsLimitNote({ section: "194C-OTH", billGrossPaise: 2_500_000, yearGrossPaise: 8_000_000, ...limits })).toBe(TDS_LIMIT_PAST_YEAR_NOTE);
  });
  it("a bill above the single limit, or a year already past: no note", () => {
    expect(tdsLimitNote({ section: "194C-IND", billGrossPaise: 3_000_001, yearGrossPaise: 0, ...limits })).toBeNull();
    expect(tdsLimitNote({ section: "194C-IND", billGrossPaise: 100_000, yearGrossPaise: 10_500_000, ...limits })).toBeNull();
  });
  it("no limits set: no note", () => {
    expect(tdsLimitNote({ section: "194C-IND", billGrossPaise: 2_000_000, yearGrossPaise: 0, singleLimitPaise: null, yearLimitPaise: 10_000_000 })).toBeNull();
    expect(tdsLimitNote({ section: "194C-IND", billGrossPaise: 2_000_000, yearGrossPaise: 0, singleLimitPaise: 3_000_000, yearLimitPaise: null })).toBeNull();
  });
  it("a section other than 194C: no note", () => {
    expect(tdsLimitNote({ section: "194J", billGrossPaise: 2_000_000, yearGrossPaise: 0, ...limits })).toBeNull();
    expect(tdsLimitNote({ section: null, billGrossPaise: 2_000_000, yearGrossPaise: 0, ...limits })).toBeNull();
  });
});
