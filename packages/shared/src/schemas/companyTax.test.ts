import { describe, expect, it } from "vitest";
import { z } from "zod";
import { companyPanMismatch, SETTING_SCHEMAS } from "../index";

/** Pass 11, 1.3: the firm's PAN and TAN as settings. */
const valid = (key: "company.pan" | "company.tan", value: unknown) => z.object({ value: SETTING_SCHEMAS[key] }).safeParse({ value }).success;
// A fictional GSTIN: state 23, PAN AAAFA1234B.
const GSTIN = "23AAAFA1234B1Z9";

describe("company PAN and TAN", () => {
  it("an invalid TAN is refused", () => {
    expect(valid("company.tan", "ABC1234567")).toBe(false);
    expect(valid("company.tan", "BPLA1234C")).toBe(false);
  });

  it("a TAN is accepted", () => {
    expect(valid("company.tan", "BPLA12345C")).toBe(true);
    expect(valid("company.tan", " bpla12345c ")).toBe(true);
    expect(valid("company.tan", null)).toBe(true);
    expect(valid("company.pan", "AAAFA1234B")).toBe(true);
    expect(valid("company.pan", "AAAFA1234")).toBe(false);
  });

  it("a PAN that is not the GSTIN's is refused", () => {
    expect(companyPanMismatch("AAAFB1234B", GSTIN)).toBe("The PAN in this GSTIN is AAAFA1234B. Correct the PAN or the GSTIN.");
    expect(companyPanMismatch("AAAFA1234B", GSTIN)).toBeNull();
    expect(companyPanMismatch(null, GSTIN)).toBeNull();
    expect(companyPanMismatch("AAAFB1234B", null)).toBeNull();
  });
});
