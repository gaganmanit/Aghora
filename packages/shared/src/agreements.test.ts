import { describe, expect, it } from "vitest";
import {
  agreementAmounts,
  agreementDraftSchema,
  agreementLinePaise,
  agreementSaveSchema,
  defaultAgreement,
  type AgreementItem,
} from "./agreements";
import { splitByStages, tierAmounts, DEFAULT_PAYMENT_STAGES } from "./sales";

const tiles: AgreementItem = {
  kind: "upgrade",
  description: "Marble flooring",
  unit: "sq ft",
  qty: "200",
  ratePaise: 15000,
  allowancePaise: 8000,
};

describe("Construction agreement", () => {
  it("charges only the incremental price and applies credits before GST", () => {
    const a = agreementAmounts(385000000, 1800, [
      tiles,
      { ...tiles, kind: "product", qty: "3", ratePaise: 50000, allowancePaise: 0 },
      { ...tiles, kind: "service", qty: "1", ratePaise: 200000, allowancePaise: 0 },
      { ...tiles, kind: "credit", qty: "1", ratePaise: 100000, allowancePaise: 0 },
    ]);
    expect(a.adjustmentPaise).toBe(1650000);
    expect(a.taxablePaise).toBe(386650000);
    expect(a.totalPaise).toBe(456247000);
    expect(splitByStages(a.taxablePaise, DEFAULT_PAYMENT_STAGES).reduce((a, b) => a + b)).toBe(a.taxablePaise);
  });
  it("preserves quotation rounding, even at fractional units", () => {
    const base = tierAmounts({ builtUpSqft: "101.111", ratePaise: 123456, gstBps: 1800, extras: [] });
    expect(agreementAmounts(base.taxablePaise, 1800, [])).toMatchObject({
      totalPaise: base.totalPaise,
      roundOffPaise: base.roundOffPaise,
      gstPaise: base.gstPaise,
    });
    expect(agreementLinePaise({ ...tiles, qty: "0.125", ratePaise: 8004 })).toBe(1);
  });
  it("rejects zero or excess totals, negative upgrades, accidental double credits and invalid input", () => {
    const draft = defaultAgreement("premium");
    const credit = { ...tiles, kind: "credit" as const, allowancePaise: 0 };
    expect(() => agreementAmounts(1, 1800, [credit])).toThrow(RangeError);
    expect(() => agreementAmounts(10_000_000_000_000, 1800, [tiles])).toThrow(RangeError);
    for (const item of [
      { ...tiles, qty: "0" },
      { ...tiles, qty: "2.2001" },
      { ...tiles, qty: "90000000", ratePaise: 1e12 },
      { ...tiles, kind: "credit" },
      { ...tiles, ratePaise: 7500 },
      { ...tiles, description: " " },
    ]) {
      expect(agreementDraftSchema.safeParse({ ...draft, items: [item] }).success).toBe(false);
    }
    expect(
      agreementDraftSchema.safeParse({ ...draft, details: { ...draft.details, startDate: "2026-12-12", completionDate: "2026-12-11" } })
        .success,
    ).toBe(false);
    expect(agreementSaveSchema.safeParse({ revision: 0, basis: "a".repeat(64), draft, amount: 1 }).success).toBe(false);
  });
  it("keeps the base template separate from negotiated revisions", () => {
    const first = defaultAgreement("premium");
    first.segments[0]!.text = "New work";
    const draft = defaultAgreement("smart");
    expect(draft.segments[0]!.text).not.toBe("New work");
    expect(agreementDraftSchema.parse(draft)).toEqual(draft);
    expect(agreementDraftSchema.safeParse({ ...draft, segments: [{ title: "", text: "Work" }] }).success).toBe(false);
  });
});
