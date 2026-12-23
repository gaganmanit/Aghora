import { describe, expect, it } from "vitest";
import { cubeDueDates, cubeSamplesExpected, cubeStatus } from "./schemas/quality";

// Pass 8, 4.3 (research QA1): IS 456 clause 15 sampling and the 28-day acceptance check.
describe("concrete cubes", () => {
  it("samples expected", () => {
    expect(cubeSamplesExpected(12)).toBe(2);
    expect(cubeSamplesExpected(120)).toBe(6);
    expect([1, 5, 5.01, 15, 15.5, 30, 31, 50, 51, 100, 101].map(cubeSamplesExpected)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6]);
  });

  it("status from the results and the grade", () => {
    expect(cubeStatus({ grade: "M20", result7Mpa: null, result28Mpa: null })).toBe("awaiting_7");
    expect(cubeStatus({ grade: "M20", result7Mpa: "14.2", result28Mpa: null })).toBe("awaiting_28");
    expect(cubeStatus({ grade: "M20", result7Mpa: "14.2", result28Mpa: "20.0" })).toBe("pass");
    expect(cubeStatus({ grade: "M20", result7Mpa: null, result28Mpa: "18.5" })).toBe("below_grade");
  });

  it("7 and 28 days after casting", () => {
    expect(cubeDueDates("2026-12-01")).toEqual({ due7: "2026-12-08", due28: "2026-12-29" });
  });
});
