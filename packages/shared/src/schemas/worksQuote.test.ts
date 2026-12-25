import { describe, expect, it } from "vitest";
import { DEFAULT_PAYMENT_STAGES } from "../sales";
import { quotationCreateSchema, quotationPatchSchema } from "./sales";

/** Pass 11, 2b.3: a quotation is turnkey (three tiers, as before) or works (priced lines). */
const base = { leadId: "0193a0b4-0000-7000-8000-000000000001", quoteDate: "2026-12-25", validUntil: "2027-01-24", stages: DEFAULT_PAYMENT_STAGES };
const tiers = [
  { tier: "essential", ratePaise: 145_000 },
  { tier: "smart", ratePaise: 155_000 },
  { tier: "premium", ratePaise: 170_000 },
];
const painting = { trade: "painting", description: "Plastic emulsion, 2 coats on putty", unit: "sqft", qty: "1200", ratePaise: 2800 };
const messages = (r: { success: boolean; error?: { issues: Array<{ message: string }> } }) => (r.success ? [] : r.error!.issues.map((i) => i.message));

describe("the kind of a quotation", () => {
  it("an old body without a kind is a turnkey quotation, as today", () => {
    const r = quotationCreateSchema.safeParse({ ...base, floors: [{ name: "Ground floor", areaSqft: "1000" }], tiers });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ kind: "turnkey", lines: [] });
  });

  it("a turnkey quotation still needs a floor and all three tiers, and takes no lines", () => {
    expect(messages(quotationCreateSchema.safeParse({ ...base, tiers }))).toContain("Add the built-up area of at least one floor");
    expect(messages(quotationCreateSchema.safeParse({ ...base, floors: [{ name: "Ground floor", areaSqft: "1000" }], tiers: tiers.slice(0, 2) }))).toContain("Price all three tiers");
    expect(messages(quotationCreateSchema.safeParse({ ...base, floors: [{ name: "Ground floor", areaSqft: "1000" }], tiers, lines: [painting] }))).toContain(
      "A whole-house quotation has no trade lines; add them as extras",
    );
  });

  it("a works quotation needs a line, and no floors or tiers", () => {
    expect(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [painting] }).success).toBe(true);
    expect(messages(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [] }))).toEqual(["Add at least one line of work"]);
    expect(messages(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [painting], floors: [{ name: "Ground floor", areaSqft: "1000" }] }))).toEqual([
      "A trade works quotation has no floors or tiers",
    ]);
    expect(messages(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [painting], tiers }))).toEqual(["A trade works quotation has no floors or tiers"]);
  });

  it("up to 100 lines, each above zero", () => {
    expect(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: Array.from({ length: 100 }, () => painting) }).success).toBe(true);
    expect(messages(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: Array.from({ length: 101 }, () => painting) }))).toContain("Up to 100 lines on one quotation");
    expect(messages(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [{ ...painting, ratePaise: 0 }] }))).toContain("Enter the rate");
    expect(quotationCreateSchema.safeParse({ ...base, kind: "works", lines: [{ ...painting, unit: "litre" }] }).success).toBe(false);
  });

  it("a draft keeps its kind: the patch takes no kind", () => {
    expect(quotationPatchSchema.safeParse({ kind: "works", notes: "x" }).success).toBe(false);
    expect(quotationPatchSchema.safeParse({ lines: [painting] }).success).toBe(true);
  });
});
