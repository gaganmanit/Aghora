import { describe, expect, it } from "vitest";
import { amountInWords } from "./words";

describe("amountInWords (Indian system)", () => {
  it("zero", () => {
    expect(amountInWords(0)).toBe("Rupees Zero Only");
  });

  it("paise only", () => {
    expect(amountInWords(1)).toBe("Rupees Zero and One Paise Only");
    expect(amountInWords(99)).toBe("Rupees Zero and Ninety Nine Paise Only");
  });

  it("small rupee amounts", () => {
    expect(amountInWords(100)).toBe("Rupees One Only");
    expect(amountInWords(9_900)).toBe("Rupees Ninety Nine Only");
    expect(amountInWords(10_000)).toBe("Rupees One Hundred Only");
    expect(amountInWords(1_150)).toBe("Rupees Eleven and Fifty Paise Only");
    expect(amountInWords(21_900)).toBe("Rupees Two Hundred Nineteen Only");
  });

  it("thousands and lakhs", () => {
    expect(amountInWords(100_000)).toBe("Rupees One Thousand Only");
    expect(amountInWords(10_000_000)).toBe("Rupees One Lakh Only"); // 1,00,000
    expect(amountInWords(118_000_000)).toBe("Rupees Eleven Lakh Eighty Thousand Only"); // 11,80,000
    expect(amountInWords(118_000_050)).toBe("Rupees Eleven Lakh Eighty Thousand and Fifty Paise Only");
  });

  it("crores", () => {
    expect(amountInWords(1_234_567_890)).toBe(
      "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Paise Only",
    ); // 1,23,45,678.90
    expect(amountInWords(1_000_000_000)).toBe("Rupees One Crore Only");
    expect(amountInWords(99_99_99_999_00)).toBe(
      "Rupees Ninety Nine Crore Ninety Nine Lakh Ninety Nine Thousand Nine Hundred Ninety Nine Only",
    );
  });

  it("a hundred crore and more counts crores in lakhs and thousands", () => {
    expect(amountInWords(100_000_000_000)).toBe("Rupees One Hundred Crore Only");
    expect(amountInWords(123_456_789_011_200)).toBe(
      "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Crore Seventy Eight Lakh Ninety Thousand One Hundred Twelve Only",
    );
  });

  it("rejects negative or fractional paise", () => {
    expect(() => amountInWords(-100)).toThrow(RangeError);
    expect(() => amountInWords(1.5)).toThrow(RangeError);
  });
});
