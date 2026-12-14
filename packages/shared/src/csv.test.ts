import { describe, expect, it } from "vitest";
import { csvCell } from "./csv";

describe("csvCell", () => {
  it("guards formula text and keeps numbers, quoting and empty cells", () => {
    expect(["=1+2", "+91 98", "@SUM(A1)", "  -1+2", "\tx", "-2500.00", "12.50", -5, 0, null, 'a, "b"', "Plain"].map(csvCell)).toEqual([
      "'=1+2", "'+91 98", "'@SUM(A1)", "'  -1+2", "'\tx", "-2500.00", "12.50", "-5", "0", "", '"a, ""b"""', "Plain",
    ]);
  });
});
