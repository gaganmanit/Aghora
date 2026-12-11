import { describe, expect, it } from "vitest";
import { docNumber, fyOf, fyRange } from "./fy";

describe("fy", () => {
  it("fyOf boundaries", () => {
    expect(fyOf("2027-03-31")).toBe("26-27");
    expect(fyOf("2027-04-01")).toBe("27-28");
    expect(fyOf("2026-12-11")).toBe("26-27");
    expect(fyOf("2099-12-31")).toBe("99-00");
    expect(fyOf("2100-01-01")).toBe("99-00");
  });
  it("fyOf rejects invalid dates", () => {
    for (const bad of ["2027-13-01", "2027-02-30", "27-04-01", "x"]) {
      expect(() => fyOf(bad)).toThrow(RangeError);
    }
  });
  it("fyRange", () => {
    expect(fyRange("26-27")).toEqual({ from: "2026-04-01", to: "2027-03-31" });
    expect(fyRange("99-00")).toEqual({ from: "2099-04-01", to: "2100-03-31" });
    expect(() => fyRange("26-28")).toThrow(RangeError);
    expect(() => fyRange("2026")).toThrow(RangeError);
  });
  it("fyOf and fyRange agree", () => {
    const r = fyRange("26-27");
    expect(fyOf(r.from)).toBe("26-27");
    expect(fyOf(r.to)).toBe("26-27");
  });
  it("docNumber", () => {
    expect(docNumber("PV", "26-27", 1)).toBe("PV/26-27/00001");
    expect(docNumber("PV", "26-27", 123456)).toBe("PV/26-27/123456");
    expect(() => docNumber("PV", "26-27", 0)).toThrow(RangeError);
    expect(() => docNumber("PV", "26-27", 1.5)).toThrow(RangeError);
  });
  it("docNumber rejects results longer than 16 chars (GST invoice rule)", () => {
    expect(docNumber("ABCD", "26-27", 99999)).toBe("ABCD/26-27/99999"); // exactly 16
    expect(() => docNumber("ABCDE", "26-27", 1)).toThrow(RangeError);
    expect(() => docNumber("ABCD", "26-27", 100000)).toThrow(RangeError);
  });
});
