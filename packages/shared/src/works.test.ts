import { describe, expect, it } from "vitest";
import { measuredQty } from "./schemas/contracts";
import { TRADE_UNITS } from "./trades";
import { JOB_LINE_SOURCES, MEASURE_TYPE_OF_UNIT, taxSummary } from "./works";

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

describe("taxSummary (Pass 12, 2.3)", () => {
  it("taxSummary groups by SAC and rate", () => {
    const l = (sac: string, gstBps: number, taxablePaise: number) => ({ sac, gstBps, taxablePaise, cgstPaise: (taxablePaise * gstBps) / 20_000, sgstPaise: (taxablePaise * gstBps) / 20_000, igstPaise: 0 });
    expect(taxSummary([l("9987", 1800, 250_000), l("9954", 1800, 480_000), l("9954", 1200, 100_000), l("9954", 1800, 120_000)])).toEqual([
      { sac: "9954", gstBps: 1200, taxablePaise: 100_000, cgstPaise: 6_000, sgstPaise: 6_000, igstPaise: 0, totalPaise: 112_000 },
      { sac: "9954", gstBps: 1800, taxablePaise: 600_000, cgstPaise: 54_000, sgstPaise: 54_000, igstPaise: 0, totalPaise: 708_000 },
      { sac: "9987", gstBps: 1800, taxablePaise: 250_000, cgstPaise: 22_500, sgstPaise: 22_500, igstPaise: 0, totalPaise: 295_000 },
    ]);
    expect(taxSummary([])).toEqual([]);
  });
});
