import { describe, expect, it } from "vitest";
import { gstinCheckCharacter, gstinCheckCharacterOk, panOfGstin } from "./gstin";

/** Pass 9, 1.8. Fictional PAN ABCDE1234F, registered in Madhya Pradesh (23). */
const body = "23ABCDE1234F1Z";

describe("GSTIN", () => {
  it("PAN is characters 3 to 12", () => {
    expect(panOfGstin(`${body}8`)).toBe("ABCDE1234F");
    expect(panOfGstin(" 23abcde1234f1z8 ")).toBe("ABCDE1234F");
  });

  it("a changed last character fails the check", () => {
    const check = gstinCheckCharacter(body);
    expect(check).toBe("8");
    expect(gstinCheckCharacterOk(`${body}${check}`)).toBe(true);
    for (const other of ["5", "A", "Z", "0"]) expect(gstinCheckCharacterOk(`${body}${other}`)).toBe(false);
    // A changed PAN letter also fails.
    expect(gstinCheckCharacterOk(`23ABCDF1234F1Z${check}`)).toBe(false);
  });
});
