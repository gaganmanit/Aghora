import { describe, expect, it } from "vitest";
import { measuredQty } from "./schemas/contracts";
import { TRADE_UNITS } from "./trades";
import { JOB_LINE_SOURCES, MEASURE_TYPE_OF_UNIT } from "./works";

/** Pass 12, 1.1: a job line is measured by its unit's measure type. */
describe("the job's lines", () => {
  it("each trade unit has a measure type", () => {
    for (const unit of TRADE_UNITS) expect(MEASURE_TYPE_OF_UNIT[unit], unit).toBeTruthy();
    expect(MEASURE_TYPE_OF_UNIT).toMatchObject({ sqft: "area", sqm: "area", cum: "volume", cft: "volume", rft: "length", rmt: "length", nos: "count", point: "count", kg: "direct", mt: "direct", lump_sum: "direct" });
    expect(JOB_LINE_SOURCES).toEqual(["quoted", "extra"]);
  });

  it("10 ft by 10 ft of wall is 100 sq ft", () => {
    expect(measuredQty(MEASURE_TYPE_OF_UNIT.sqft, { nos: "1", length: "10", height: "10" })).toBe("100.000");
  });
});
