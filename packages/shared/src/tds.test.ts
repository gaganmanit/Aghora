import { describe, expect, it } from "vitest";
import { tdsAmount, tdsSectionLabel } from "./tds";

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
