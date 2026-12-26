import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { computeDocTotals, computeLine } from "./gst";

describe("computeLine", () => {
  it("intra-state splits CGST/SGST", () => {
    expect(computeLine({ qty: "10", ratePaise: 35000, gstBps: 1800, interState: false })).toEqual({
      taxablePaise: 350000, cgstPaise: 31500, sgstPaise: 31500, igstPaise: 0,
    });
  });
  it("inter-state uses IGST", () => {
    expect(computeLine({ qty: "10", ratePaise: 35000, gstBps: 1800, interState: true })).toEqual({
      taxablePaise: 350000, cgstPaise: 0, sgstPaise: 0, igstPaise: 63000,
    });
  });
  it("handles fractional qty with round-half-up", () => {
    // 0.125 * 100 = 12.5 -> 13
    expect(computeLine({ qty: "0.125", ratePaise: 100, gstBps: 0, interState: false }).taxablePaise).toBe(13);
    expect(computeLine({ qty: "2.5", ratePaise: 333, gstBps: 0, interState: false }).taxablePaise).toBe(833); // 832.5
    expect(computeLine({ qty: "0.001", ratePaise: 499, gstBps: 0, interState: false }).taxablePaise).toBe(0);
  });
  it("tax half-up on each head", () => {
    // taxable 25, 5% -> igst 1.25 -> 1 ; cgst/sgst each 25*250/10000 = 0.625 -> 1
    const intra = computeLine({ qty: "1", ratePaise: 25, gstBps: 500, interState: false });
    expect(intra.cgstPaise).toBe(1);
    expect(intra.sgstPaise).toBe(1);
    expect(computeLine({ qty: "1", ratePaise: 25, gstBps: 500, interState: true }).igstPaise).toBe(1);
  });
  it("rejects bad input", () => {
    const ok = { qty: "1", ratePaise: 100, gstBps: 500, interState: false };
    expect(() => computeLine({ ...ok, qty: "1.2345" })).toThrow(RangeError);
    expect(() => computeLine({ ...ok, qty: "abc" })).toThrow(RangeError);
    expect(() => computeLine({ ...ok, qty: "-1" })).toThrow(RangeError);
    expect(() => computeLine({ ...ok, ratePaise: -1 })).toThrow(RangeError);
    expect(() => computeLine({ ...ok, ratePaise: 1.5 })).toThrow(RangeError);
    expect(() => computeLine({ ...ok, gstBps: -5 })).toThrow(RangeError);
  });
  it("property: intra tax within 1 paisa of exact, CGST == SGST; inter igst within 0.5", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.constantFrom(0, 500, 1200, 1800, 2800),
        (qty1000, ratePaise, gstBps) => {
          const qty = `${Math.floor(qty1000 / 1000)}.${String(qty1000 % 1000).padStart(3, "0")}`;
          const intra = computeLine({ qty, ratePaise, gstBps, interState: false });
          const exact = (intra.taxablePaise * gstBps) / 10000;
          expect(intra.cgstPaise).toBe(intra.sgstPaise);
          expect(Math.abs(intra.cgstPaise + intra.sgstPaise - exact)).toBeLessThanOrEqual(1);
          const inter = computeLine({ qty, ratePaise, gstBps, interState: true });
          expect(inter.taxablePaise).toBe(intra.taxablePaise);
          expect(Math.abs(inter.igstPaise - exact)).toBeLessThanOrEqual(0.5);
          expect(inter.cgstPaise + inter.sgstPaise).toBe(0);
        },
      ),
    );
  });
});

describe("computeDocTotals", () => {
  const line = (taxable: number, intra = true) =>
    computeLine({ qty: "1", ratePaise: taxable, gstBps: 1800, interState: !intra });

  it("rounds to rupee for taxable 123456 @18% intra", () => {
    const t = computeDocTotals([line(123456)], { roundToRupee: true });
    // taxable 123456, cgst=sgst=11111.04 -> 11111 each
    expect(t.taxablePaise).toBe(123456);
    expect(t.cgstPaise).toBe(11111);
    expect(t.sgstPaise).toBe(11111);
    expect(t.totalPaise % 100).toBe(0);
    expect(Math.abs(t.roundOffPaise)).toBeLessThanOrEqual(50);
    expect(t.totalPaise - t.roundOffPaise).toBe(123456 + 22222);
    expect(t.totalPaise).toBe(145700);
    expect(t.roundOffPaise).toBe(22);
  });
  it("no rounding when disabled", () => {
    const t = computeDocTotals([line(123456)], { roundToRupee: false });
    expect(t.roundOffPaise).toBe(0);
    expect(t.totalPaise).toBe(145678);
  });
  it("half rupee rounds up; negative roundOff possible", () => {
    // raw 150 -> 200 (+50); raw 140 -> 100 (-40)
    const mk = (x: number) => computeDocTotals([{ taxablePaise: x, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }], { roundToRupee: true });
    expect(mk(150)).toMatchObject({ totalPaise: 200, roundOffPaise: 50 });
    expect(mk(140)).toMatchObject({ totalPaise: 100, roundOffPaise: -40 });
  });
  it("TDS on taxable only; payable = total - tds", () => {
    const t = computeDocTotals([line(100000), line(50000)], { tdsBps: 200, roundToRupee: true });
    expect(t.tdsPaise).toBe(3000);
    expect(t.payablePaise).toBe(t.totalPaise - 3000);
    expect(computeDocTotals([line(100000)], { roundToRupee: true }).tdsPaise).toBe(0);
  });
  it("empty lines", () => {
    expect(computeDocTotals([], { roundToRupee: true })).toEqual({
      taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, tdsPaise: 0, roundOffPaise: 0, totalPaise: 0, payablePaise: 0,
    });
  });
  it("property: invariants", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            qty1000: fc.integer({ min: 0, max: 50000 }),
            ratePaise: fc.integer({ min: 0, max: 1_000_000 }),
            gstBps: fc.constantFrom(0, 500, 1200, 1800, 2800),
            interState: fc.boolean(),
          }),
          { maxLength: 20 },
        ),
        fc.boolean(),
        fc.option(fc.integer({ min: 0, max: 2000 }), { nil: undefined }),
        (rows, roundToRupee, tdsBps) => {
          const lines = rows.map((r) =>
            computeLine({ qty: (r.qty1000 / 1000).toFixed(3), ratePaise: r.ratePaise, gstBps: r.gstBps, interState: r.interState }),
          );
          const t = computeDocTotals(lines, { tdsBps, roundToRupee });
          expect(t.totalPaise - t.roundOffPaise).toBe(t.taxablePaise + t.cgstPaise + t.sgstPaise + t.igstPaise);
          expect(Math.abs(t.roundOffPaise)).toBeLessThanOrEqual(roundToRupee ? 50 : 0);
          if (roundToRupee) expect(t.totalPaise % 100).toBe(0);
          expect(t.payablePaise).toBe(t.totalPaise - t.tdsPaise);
        },
      ),
    );
  });
});
