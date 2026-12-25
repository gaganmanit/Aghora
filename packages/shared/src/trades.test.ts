import { describe, expect, it } from "vitest";
import { readRupees, readTrade, readTradeRateList, readTradeUnit, STARTER_TRADE_RATES, TRADE_RATE_IMPORT_HEADER, tradeLineKey } from "./trades";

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
