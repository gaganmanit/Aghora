import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { formatINR, rupeesToPaise } from "./money";

describe("rupeesToPaise", () => {
  it("parses Indian-grouped and plain amounts", () => {
    expect(rupeesToPaise("1,23,456.78")).toBe(12345678);
    expect(rupeesToPaise("100")).toBe(10000);
    expect(rupeesToPaise("0.5")).toBe(50);
    expect(rupeesToPaise("0.05")).toBe(5);
    expect(rupeesToPaise(" 12.30 ")).toBe(1230);
    expect(rupeesToPaise("-1,234.00")).toBe(-123400);
  });
  it("negative zero parses to 0, not -0", () => {
    expect(Object.is(rupeesToPaise("-0"), 0)).toBe(true);
    expect(Object.is(rupeesToPaise("-0.00"), 0)).toBe(true);
  });
  it("rejects bad input", () => {
    for (const bad of ["", "abc", "1.234", "1..2", "--1", "1.", ".5x"]) {
      expect(() => rupeesToPaise(bad)).toThrow(RangeError);
    }
  });
});

describe("formatINR", () => {
  it("formats with Indian grouping and 2 decimals", () => {
    expect(formatINR(12345678)).toBe("₹1,23,456.78");
    expect(formatINR(0)).toBe("₹0.00");
    expect(formatINR(5)).toBe("₹0.05");
    expect(formatINR(99900)).toBe("₹999.00");
    expect(formatINR(100000)).toBe("₹1,000.00");
    expect(formatINR(1000000000)).toBe("₹1,00,00,000.00");
    expect(formatINR(-123400)).toBe("-₹1,234.00");
  });
  it("rejects non-integers", () => {
    expect(() => formatINR(1.5)).toThrow(RangeError);
  });
  it("round-trips with rupeesToPaise", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1e12, max: 1e12 }), (p) => {
        expect(rupeesToPaise(formatINR(p).replace("₹", ""))).toBe(p);
      }),
    );
  });
});
