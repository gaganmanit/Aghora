import { describe, expect, it } from "vitest";
import { quotationPatchSchema, quotationPricing, sameQuotationPricing } from "./index";

const specs = [{ label: "Flooring", value: "Tile allowance ₹70" }];
const tiers = [
  { tier: "smart", label: "Smart", tagline: null, ratePaise: 155_000, specs },
  { tier: "premium", label: "Premium", tagline: null, ratePaise: 170_000, specs },
  { tier: "essential", label: "Essential", tagline: null, ratePaise: 145_000, specs },
] as const;
const pricingBasis = { gstBps: 1800, tiers: tiers.map(({ ratePaise, ...tier }) => ({ ...tier, listRatePaise: ratePaise })) };

describe("quotation pricing review", () => {
  it("permits the observed pricing and timestamp with an edit but never in place of one", () => {
    const observed = { pricingBasis, expectedUpdatedAt: "2026-12-12T06:00:00.000Z" };
    expect(quotationPatchSchema.safeParse({ notes: "Discuss tile upgrade", ...observed }).success).toBe(true);
    expect(quotationPatchSchema.safeParse(observed).success).toBe(false);
    expect(quotationPatchSchema.safeParse({ notes: "x", pricingBasis: { ...pricingBasis, tiers: Array(3).fill(pricingBasis.tiers[0]) } }).success).toBe(false);
  });
  it("compares list prices across ordering and ignores the customer's negotiated price", () => {
    const draft = pricingBasis.tiers.map((t) => ({ ...t, ratePaise: 140_000 })).reverse();
    const reviewed = quotationPricing(1800, draft);
    expect(reviewed.tiers.map((t) => t.listRatePaise)).toEqual([145_000, 155_000, 170_000]);
    expect(sameQuotationPricing(reviewed, quotationPricing(1800, tiers))).toBe(true);
  });
  it("detects changed tax, list rate and allowance even when the quoted rate is unchanged", () => {
    const basis = quotationPricing(1800, tiers);
    expect(sameQuotationPricing(basis, quotationPricing(1200, tiers))).toBe(false);
    expect(sameQuotationPricing(basis, quotationPricing(1800, tiers.map((t) => ({ ...t, ratePaise: 175_000 }))))).toBe(false);
    const changed = tiers.map((t) => ({ ...t, specs: [{ label: "Flooring", value: "Tile allowance ₹75" }] }));
    expect(sameQuotationPricing(basis, quotationPricing(1800, changed))).toBe(false);
  });
});
