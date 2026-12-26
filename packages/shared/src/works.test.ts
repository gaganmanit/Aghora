import { describe, expect, it } from "vitest";
import { measuredQty } from "./schemas/contracts";
import { TRADE_UNITS } from "./trades";
import { JOB_LINE_SOURCES, MEASURE_TYPE_OF_UNIT, taxSummary, worksFinalAccountSaveSchema, worksFinalFigures } from "./works";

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

describe("the final account by trade (Pass 12, 2.4)", () => {
  it("920 of 1,000 at ₹12, billed 1,000, gives a credit of 80 units", () => {
    expect(worksFinalFigures({ lines: [{ finalQty: "920", ratePaise: 1_200 }], extrasPaise: 0, creditsPaise: 0, gstBps: 1800, billedTaxablePaise: 1_200_000, receivedPaise: 0 })).toEqual({
      linesValuePaise: 1_104_000, extrasPaise: 0, creditsPaise: 0, beforeGstPaise: 1_104_000, gstBps: 1800, gstPaise: 198_720, roundOffPaise: 0, totalPaise: 1_302_720,
      billedTaxablePaise: 1_200_000, toBillPaise: -96_000, receivedPaise: 0, balancePaise: 1_302_720,
    });
  });

  it("extras and credits move the value before GST", () => {
    const f = worksFinalFigures({ lines: [{ finalQty: "1000", ratePaise: 1_200 }], extrasPaise: 50_000, creditsPaise: 20_000, gstBps: 1800, billedTaxablePaise: 0, receivedPaise: 1_000_000 });
    expect(f).toMatchObject({ beforeGstPaise: 1_230_000, toBillPaise: 1_230_000, totalPaise: 1_451_400, balancePaise: 451_400 });
  });

  it("review I-3: the total is what the invoices come to, rounded to the rupee, and the round-off is shown", () => {
    // 333 sq ft at ₹12.50 is ₹4,162.50; GST ₹749.26; the invoice is ₹4,912.00.
    const f = worksFinalFigures({ lines: [{ finalQty: "333", ratePaise: 1_250 }], extrasPaise: 0, creditsPaise: 0, gstBps: 1800, billedTaxablePaise: 416_250, receivedPaise: 491_200, billedTotalPaise: 491_200, toBillTotalPaise: 0 });
    expect(f).toMatchObject({ beforeGstPaise: 416_250, gstPaise: 74_926, roundOffPaise: 24, totalPaise: 491_200, toBillPaise: 0, balancePaise: 0 });
  });

  it("re-review N-2: a line's value, when given, is what its bills carry, not its quantity at the rate once", () => {
    // 200.002 sq ft at ₹12.50 is ₹2,500.03 at once, but two bills of 100.001 sq ft carry ₹1,250.01 each.
    const f = worksFinalFigures({ lines: [{ finalQty: "200.002", ratePaise: 1_250, amountPaise: 250_002 }], extrasPaise: 0, creditsPaise: 0, gstBps: 1800, billedTaxablePaise: 250_002, receivedPaise: 0 });
    expect(f).toMatchObject({ linesValuePaise: 250_002, beforeGstPaise: 250_002, toBillPaise: 0 });
    expect(worksFinalFigures({ lines: [{ finalQty: "200.002", ratePaise: 1_250 }], extrasPaise: 0, creditsPaise: 0, gstBps: 1800, billedTaxablePaise: 0, receivedPaise: 0 }).linesValuePaise).toBe(250_003);
  });

  it("the save takes each line once, with a quantity of up to 3 decimals", () => {
    const id = "6f1c1d1e-1111-4a4a-8b8b-000000000001";
    expect(worksFinalAccountSaveSchema.safeParse({ lines: [{ jobLineId: id, finalQty: "920.5" }] }).success).toBe(true);
    expect(worksFinalAccountSaveSchema.safeParse({ lines: [{ jobLineId: id, finalQty: "920.5" }, { jobLineId: id, finalQty: "1" }] }).success).toBe(false);
    expect(worksFinalAccountSaveSchema.safeParse({ lines: [{ jobLineId: id, finalQty: "-1" }] }).success).toBe(false);
  });
});

describe('extraLineText (Pass 12, 3.1)', () => {
  it('a reduction reads "Less" once, even when its description already says so', async () => {
    const { extraLineText } = await import('./works');
    const base = { unit: 'sqft' as const, qty: '-50.000', ratePaise: 2_800, amountPaise: -140_000 };
    expect(extraLineText({ ...base, description: 'Interior paint' })).toBe('Less Interior paint: 50 sq ft at ₹28 = −₹1,400');
    expect(extraLineText({ ...base, description: 'Less painting in the store room' })).toBe('Less painting in the store room: 50 sq ft at ₹28 = −₹1,400');
    expect(extraLineText({ ...base, description: 'less painting' })).toBe('less painting: 50 sq ft at ₹28 = −₹1,400');
  });
});
