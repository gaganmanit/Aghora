import { describe, expect, it } from "vitest";
import { readRupees, readTrade, readTradeRateList, readTradeUnit, STARTER_TRADE_RATES, TRADE_RATE_IMPORT_HEADER, tradeLineKey, worksDeepestCut, worksGstMismatches, worksMargin } from "./trades";

/** Pass 11, 2b: the trade rate list's reading rules. */
describe("reading a trade rate list", () => {
  it("a label or a key reads as the trade", () => {
    expect(readTrade("Flooring and tiling")).toBe("flooring_tiling");
    expect(readTrade("flooring_tiling")).toBe("flooring_tiling");
    expect(readTrade("  PAINTING ")).toBe("painting");
    expect(readTrade("Carpentry")).toBeNull();
    expect(readTradeUnit("sq ft")).toBe("sqft");
    expect(readTradeUnit("cum")).toBe("cum");
    expect(readTradeUnit("lump sum")).toBe("lump_sum");
    expect(readTradeUnit("litre")).toBeNull();
  });

  it("₹28.50 reads as 2850 paise", () => {
    expect(readRupees("28.50")).toBe(2850);
    expect(readRupees("₹1,200")).toBe(120_000);
    expect(readRupees("28.5")).toBe(2850);
    expect(readRupees("28.505")).toBeUndefined();
    expect(readRupees("abc")).toBeUndefined();
  });

  it("a blank rate is null", () => {
    expect(readRupees("")).toBeNull();
    const { rows } = readTradeRateList(`${TRADE_RATE_IMPORT_HEADER.join(",")}\nPainting,Wall putty 2 coats,sq ft,,,,\n`);
    expect(rows[0]!.line).toMatchObject({ trade: "painting", unit: "sqft", costRatePaise: null, sellRatePaise: null, sac: null, gstBps: null });
  });

  it("each mistake is on its own row, and the same line twice is a mistake on the second", () => {
    const csv = [
      TRADE_RATE_IMPORT_HEADER.join(","),
      "painting,Plastic emulsion 2 coats,sqft,18,28,9954,18",
      "Carpentry,Doors,nos,,,,",
      "painting,Enamel on grills,litre,,,,",
      "painting,Enamel on doors,sqft,abc,,,",
      "painting,Enamel on windows,sqft,,,,eighteen",
      "Painting,  plastic EMULSION 2 coats ,sq ft,20,30,,",
    ].join("\n");
    const { rows } = readTradeRateList(csv);
    expect(rows.map((r) => r.row)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows[0]!.line).toMatchObject({ costRatePaise: 1800, sellRatePaise: 2800, sac: "9954", gstBps: 1800 });
    expect(rows[1]!.error).toMatch(/Trade "Carpentry"/);
    expect(rows[2]!.error).toMatch(/Unit "litre"/);
    expect(rows[3]!.error).toMatch(/rate in rupees/);
    expect(rows[4]!.error).toMatch(/GST as a percentage/);
    expect(rows[5]!.error).toBe("Row 1 of this list is the same line. Keep one of them.");
  });

  it("the starter list has no line twice and no prices", () => {
    expect(new Set(STARTER_TRADE_RATES.map(tradeLineKey)).size).toBe(STARTER_TRADE_RATES.length);
    expect(STARTER_TRADE_RATES.length).toBeGreaterThanOrEqual(40);
    expect(STARTER_TRADE_RATES.every((l) => !("sellRatePaise" in l) && !("costRatePaise" in l))).toBe(true);
  });
});

describe("works amounts", () => {
  it("works amounts round each line to the paisa and the total to the rupee", async () => {
    const { worksAmounts } = await import("./trades");
    const a = worksAmounts([{ qty: "1200", ratePaise: 2800 }], 1800);
    expect(a).toMatchObject({ linePaise: [3_360_000], taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, gstPaise: 604_800, roundOffPaise: 0, totalPaise: 3_964_800 });
    // 12.345 cu m at ₹5,550.55: 6,852,153.975 paise rounds to 6,852,154 on the line.
    const b = worksAmounts([{ qty: "12.345", ratePaise: 555_055 }, { qty: "3", ratePaise: 333 }], 1800);
    expect(b.linePaise).toEqual([6_852_154, 999]);
    expect(b.taxablePaise).toBe(6_853_153);
    expect(b.totalPaise % 100).toBe(0);
    expect(b.totalPaise - (b.taxablePaise + b.gstPaise)).toBe(b.roundOffPaise);
  });
});

describe('optional lines (Pass 13, 2.1)', () => {
  it('₹40,000 with a ₹6,000 option totals ₹40,000 + GST, and the option is shown apart', async () => {
    const { worksAmounts } = await import('./trades');
    const a = worksAmounts([{ qty: '100', ratePaise: 40_000 }, { qty: '100', ratePaise: 6_000, optional: true }], 1800);
    expect(a).toMatchObject({ linePaise: [4_000_000, 600_000], optionalPaise: 600_000, taxablePaise: 4_000_000, gstPaise: 720_000, totalPaise: 4_720_000 });
  });
  it('the margin leaves out an option not taken', () => {
    const m = worksMargin([
      { qty: '100', amountPaise: 4_000_000, costRatePaise: 30_000 },
      { qty: '100', amountPaise: 600_000, costRatePaise: 1_000, optional: true },
    ]);
    expect(m).toMatchObject({ salePaise: 4_000_000, costPaise: 3_000_000, linesWithoutCost: 0 });
  });
});

describe('worksMargin (Pass 11, 2b.4)', () => {
  it('sums the lines with a cost and counts the rest', () => {
    const m = worksMargin([
      { qty: '1200', amountPaise: 3_360_000, costRatePaise: 1_800 },
      { qty: '1', amountPaise: 500_000, costRatePaise: null },
    ]);
    expect(m).toEqual({ salePaise: 3_360_000, costPaise: 2_160_000, marginPaise: 1_200_000, marginBps: 3571, linesWithoutCost: 1 });
  });
  it('a line below cost gives a negative margin; no cost at all gives none', () => {
    expect(worksMargin([{ qty: '10', amountPaise: 10_000, costRatePaise: 1_200 }]).marginBps).toBe(-2000);
    expect(worksMargin([{ qty: '10', amountPaise: 10_000, costRatePaise: null }])).toMatchObject({ marginBps: null, linesWithoutCost: 1 });
  });
});

describe('worksByTrade (Pass 11, 2b.7)', () => {
  it('groups lines by trade in list order with a subtotal each', async () => {
    const { worksByTrade } = await import('./trades');
    const groups = worksByTrade([
      { trade: 'painting' as const, amountPaise: 100 },
      { trade: 'brickwork' as const, amountPaise: 50 },
      { trade: 'painting' as const, amountPaise: 25 },
    ]);
    expect(groups.map((g) => [g.trade, g.lines.length, g.subtotalPaise])).toEqual([['brickwork', 1, 50], ['painting', 2, 125]]);
  });
});

describe("Pass 11 review M-3 and M-17", () => {
  it("the deepest cut is per line, not hidden by a line above the list", () => {
    expect(worksDeepestCut([{ listRatePaise: 2_800, ratePaise: 2_100 }, { listRatePaise: 3_500, ratePaise: 4_200 }, { listRatePaise: null, ratePaise: 1 }])).toEqual({ bps: 2500, lineNo: 1 });
    expect(worksDeepestCut([{ listRatePaise: 2_800, ratePaise: 3_000 }])).toEqual({ bps: 0, lineNo: null });
  });
  it("names each line whose list GST differs from the quotation's", () => {
    expect(worksGstMismatches([{ gstBps: 1800 }, { gstBps: null }, { gstBps: 1200 }], 1800)).toEqual(["Line 3: the list says 12%, this quotation charges 18%."]);
  });
});

describe('workedCost (Pass 13, 2.2)', () => {
  it('1.05 tile at ₹42 + 0.25 adhesive at ₹14 + labour ₹18 = ₹65.60', async () => {
    const { workedCost } = await import('./trades');
    expect(workedCost([{ qtyPerUnit: '1.05', ratePaise: 4_200 }, { qtyPerUnit: '0.25', ratePaise: 1_400 }], 1_800, null)).toEqual({ rowPaise: [4_410, 350], materialPaise: 4_760, labourPaise: 1_800, sundriesPaise: 0, workedPaise: 6_560 });
  });
  it('an item never bought makes it incomplete, never lower', async () => {
    const { workedCost } = await import('./trades');
    expect(workedCost([{ qtyPerUnit: '1.05', ratePaise: 4_200 }, { qtyPerUnit: '0.1', ratePaise: null }], 1_800, 500).workedPaise).toBeNull();
  });
  it('more than 5% above the typed cost is marked', async () => {
    const { costMayBeOld } = await import('./trades');
    expect(costMayBeOld(6_200, 6_560)).toBe(true);
    expect(costMayBeOld(6_300, 6_560)).toBe(false);
    expect(costMayBeOld(null, 6_560)).toBe(false);
    expect(costMayBeOld(6_200, null)).toBe(false);
  });
});
