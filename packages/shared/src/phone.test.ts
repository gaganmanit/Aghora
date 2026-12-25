import { describe, expect, it } from "vitest";
import { normaliseIndianMobile } from "./phone";

/** Pass 11, 4.1: a phone saved with +91 and one typed as ten digits are the same person. */
describe("normaliseIndianMobile", () => {
  it("09800000000 and 919800000000 give 9800000000", () => {
    expect(normaliseIndianMobile("09800000000")).toBe("9800000000");
    expect(normaliseIndianMobile("919800000000")).toBe("9800000000");
    expect(normaliseIndianMobile("+919800000000")).toBe("9800000000");
    expect(normaliseIndianMobile("+91 98000-00000")).toBe("9800000000");
    expect(normaliseIndianMobile(" (98000) 00000 ")).toBe("9800000000");
    expect(normaliseIndianMobile("9800000000")).toBe("9800000000");
  });

  it("a foreign number keeps its code", () => {
    expect(normaliseIndianMobile("+447700900123")).toBe("+447700900123");
    expect(normaliseIndianMobile("+44 7700 900123")).toBe("+447700900123");
  });

  it("ten digits not starting 6 to 9 are kept as typed", () => {
    expect(normaliseIndianMobile("+911234567890")).toBe("+911234567890");
    expect(normaliseIndianMobile("01234567890")).toBe("01234567890");
  });
});
