import { describe, expect, it } from "vitest";
import { ADVANCE_TAX_NO_ESTIMATE, ADVANCE_TAX_NOT_NEEDED, advanceTaxDue, COMPLIANCE_KIND_LABEL, complianceFilingSchema, dueDates, ownDateSchema } from "./compliance";

// Pass 10, 4.7 (research D1): advance tax instalments and the firm's own dates on the due list.
describe("advance tax", () => {
  it("March has advance tax on the 15th", () => {
    expect(dueDates("2027-03")).toContainEqual({ kind: "advance_tax", period: "2026-Q4", dueOn: "2027-03-15" });
    expect(dueDates("2026-06")).toContainEqual({ kind: "advance_tax", period: "2026-Q1", dueOn: "2026-06-15" });
    expect(dueDates("2026-09")).toContainEqual({ kind: "advance_tax", period: "2026-Q2", dueOn: "2026-09-15" });
    expect(dueDates("2026-12")).toContainEqual({ kind: "advance_tax", period: "2026-Q3", dueOn: "2026-12-15" });
    expect(dueDates("2026-11").some((d) => d.kind === "advance_tax")).toBe(false);
    expect(COMPLIANCE_KIND_LABEL.advance_tax).toBe("Advance tax. CA to confirm for the firm.");
  });

  it("the cumulative share of the CA's estimate", () => {
    expect(advanceTaxDue("2026-Q3", null)).toEqual({ amountPaise: null, note: ADVANCE_TAX_NO_ESTIMATE });
    expect(advanceTaxDue("2026-Q3", { fy: "25-26", paise: 20_000_000 })).toEqual({ amountPaise: null, note: ADVANCE_TAX_NO_ESTIMATE });
    expect(advanceTaxDue("2026-Q1", { fy: "26-27", paise: 20_000_000 })).toEqual({ amountPaise: 3_000_000 });
    expect(advanceTaxDue("2026-Q2", { fy: "26-27", paise: 20_000_000 })).toEqual({ amountPaise: 9_000_000 });
    expect(advanceTaxDue("2026-Q3", { fy: "26-27", paise: 20_000_000 })).toEqual({ amountPaise: 15_000_000 });
    expect(advanceTaxDue("2026-Q4", { fy: "26-27", paise: 20_000_000 })).toEqual({ amountPaise: 20_000_000 });
    expect(advanceTaxDue("2026-Q3", { fy: "26-27", paise: 999_999 })).toEqual({ amountPaise: null, note: ADVANCE_TAX_NOT_NEEDED });
    expect(ADVANCE_TAX_NO_ESTIMATE).toBe("Enter the CA's estimate in Settings");
    expect(ADVANCE_TAX_NOT_NEEDED).toBe("Not needed below ₹10,000");
  });

  it("the challan is marked with the filings route", () => {
    expect(complianceFilingSchema.safeParse({ kind: "advance_tax", period: "2026-Q3", filedOn: "2026-12-14", reference: "CIN000123" }).success).toBe(true);
  });

  it("an own date needs a title", () => {
    expect(ownDateSchema.safeParse({ title: "Tax audit", dueOn: "2027-09-30" }).success).toBe(true);
    expect(ownDateSchema.safeParse({ title: "x", dueOn: "2027-09-30" }).success).toBe(false);
  });
});
