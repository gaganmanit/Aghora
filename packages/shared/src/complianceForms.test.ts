import { describe, expect, it } from "vitest";
import { COMPLIANCE_KIND_LABEL, COMPLIANCE_KIND_SHORT, complianceFilingSchema, dueDates, TDS_CERTIFICATE_FORM_NOTE, TDS_STATEMENT_FORM_NOTE } from "./compliance";

// Pass 10, 4.6 (research A5): TDS certificates to give each quarter, and both form names until the
// CA confirms the Income-tax Act 2025 numbers.
describe("TDS certificates and form names", () => {
  it("December adds the certificate date", () => {
    expect(dueDates("2026-12")).toContainEqual({ kind: "tds_certificate", period: "2026-Q3", dueOn: "2027-02-15" });
    expect(dueDates("2027-03")).toContainEqual({ kind: "tds_certificate", period: "2026-Q4", dueOn: "2027-06-15" });
    expect(dueDates("2026-06")).toContainEqual({ kind: "tds_certificate", period: "2026-Q1", dueOn: "2026-08-15" });
    expect(dueDates("2026-09")).toContainEqual({ kind: "tds_certificate", period: "2026-Q2", dueOn: "2026-11-15" });
    expect(dueDates("2026-11").some((d) => d.kind === "tds_certificate")).toBe(false);
  });

  it("both form names are shown", () => {
    for (const part of ["26Q", "140", "CA to confirm"]) expect(COMPLIANCE_KIND_LABEL.tds_return).toContain(part);
    for (const part of ["16A", "131", "CA to confirm"]) expect(TDS_CERTIFICATE_FORM_NOTE).toContain(part);
    expect(TDS_STATEMENT_FORM_NOTE).toBe("Form 26Q (may now be Form 140 under the Income-tax Act 2025). CA to confirm.");
    expect(TDS_CERTIFICATE_FORM_NOTE).toBe("Form 16A (may now be Form 131 under the Income-tax Act 2025). CA to confirm.");
    expect(COMPLIANCE_KIND_LABEL.tds_return).toBe("TDS statement: " + TDS_STATEMENT_FORM_NOTE);
    expect(COMPLIANCE_KIND_SHORT.tds_return).toBe("TDS statement (26Q / 140)");
  });

  it("certificates are marked one by one, never as a filing", () => {
    const r = complianceFilingSchema.safeParse({ kind: "tds_certificate", period: "2026-Q3", filedOn: "2027-02-10", reference: "ALL-GIVEN" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.message).toBe("Mark each certificate as given");
  });
});
