import { describe, expect, it } from "vitest";
import { COMPLIANCE_KIND_LABEL, complianceFilingSchema, dueDates, fyQuarterOf } from "./compliance";

// Pass 9, 4.5 (research D1): the quarterly TDS statement (26Q) and the QRMP GST option on the due list.
const QRMP = { frequency: "quarterly" as const, qrmpDays: { gstr1: 13, gstr3b: 22 } };

describe("quarterly due dates", () => {
  it("December adds the Q3 TDS statement", () => {
    expect(dueDates("2026-12")).toContainEqual({ kind: "tds_return", period: "2026-Q3", dueOn: "2027-01-31" });
    expect(dueDates("2026-11").some((d) => d.kind === "tds_return")).toBe(false);
  });

  it("March gives 31 May", () => {
    expect(dueDates("2027-03")).toContainEqual({ kind: "tds_return", period: "2026-Q4", dueOn: "2027-05-31" });
    expect(dueDates("2026-06")).toContainEqual({ kind: "tds_return", period: "2026-Q1", dueOn: "2026-07-31" });
    expect(dueDates("2026-09")).toContainEqual({ kind: "tds_return", period: "2026-Q2", dueOn: "2026-10-31" });
  });

  it("monthly filing stays as before", () => {
    expect(dueDates("2026-10")).toEqual([
      { kind: "tds_deposit", period: "2026-10", dueOn: "2026-11-07" },
      { kind: "gstr1", period: "2026-10", dueOn: "2026-11-11" },
      { kind: "gstr3b", period: "2026-10", dueOn: "2026-11-20" },
    ]);
  });

  it("QRMP with days entered", () => {
    expect(dueDates("2026-10", QRMP)).toEqual([
      { kind: "tds_deposit", period: "2026-10", dueOn: "2026-11-07" },
      { kind: "iff", period: "2026-10", dueOn: "2026-11-13" },
    ]);
    const december = dueDates("2026-12", QRMP);
    expect(december).toContainEqual({ kind: "gstr1", period: "2026-Q3", dueOn: "2027-01-13" });
    expect(december).toContainEqual({ kind: "gstr3b", period: "2026-Q3", dueOn: "2027-01-22" });
    expect(december.some((d) => d.kind === "iff")).toBe(false);
    expect(december.some((d) => d.period === "2026-12" && d.kind !== "tds_deposit")).toBe(false);
  });

  it("QRMP without days asks for them", () => {
    const december = dueDates("2026-12", { frequency: "quarterly", qrmpDays: { gstr1: null, gstr3b: null } });
    expect(december).toContainEqual({ kind: "gstr1", period: "2026-Q3", dueOn: null, note: "Enter the quarterly days in Settings" });
    expect(december).toContainEqual({ kind: "gstr3b", period: "2026-Q3", dueOn: null, note: "Enter the quarterly days in Settings" });
  });

  it("the quarter is the financial year's", () => {
    expect(fyQuarterOf("2026-04")).toBe("2026-Q1");
    expect(fyQuarterOf("2026-12")).toBe("2026-Q3");
    expect(fyQuarterOf("2027-02")).toBe("2026-Q4");
  });

  it("the new kinds have labels and filings take a quarter", () => {
    expect(COMPLIANCE_KIND_LABEL.tds_return).toBe("TDS statement: Form 26Q (may now be Form 140 under the Income-tax Act 2025). CA to confirm.");
    expect(COMPLIANCE_KIND_LABEL.iff).toBe("Invoice furnishing (IFF)");
    expect(complianceFilingSchema.safeParse({ kind: "tds_return", period: "2026-Q3", filedOn: "2027-01-20", reference: "TOKEN123456" }).success).toBe(true);
    expect(complianceFilingSchema.safeParse({ kind: "tds_return", period: "2026-Q5", filedOn: "2027-01-20", reference: "TOKEN123456" }).success).toBe(false);
  });
});
