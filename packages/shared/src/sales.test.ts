import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  ageReceivables,
  areaValuePaise,
  checkDocTransition,
  DEFAULT_PAYMENT_STAGES,
  defaultRecommendedTier,
  discountBps,
  gstOn,
  openItemsFifo,
  paymentStagesSchema,
  quotationCreateSchema,
  splitByStages,
  stagesTotalBps,
  sumAreas,
  tierAmounts,
  trancheState,
  type TransitionContext,
} from "./index";

describe("quotation maths", () => {
  it("prices a tier: area × rate + extras, 18% GST split in halves, rounded to the rupee", () => {
    // 1,850.5 sq ft at ₹1,550 = ₹28,68,275; extras 1 × ₹1,25,000; GST 18%.
    const a = tierAmounts({ builtUpSqft: "1850.5", ratePaise: 155_000, extras: [{ qty: "1", ratePaise: 12_500_000 }], gstBps: 1800 });
    expect(a.constructionPaise).toBe(286_827_500);
    expect(a.extrasPaise).toBe(12_500_000);
    expect(a.taxablePaise).toBe(299_327_500);
    expect(a.cgstPaise).toBe(26_939_475);
    expect(a.sgstPaise).toBe(26_939_475);
    expect(a.totalPaise % 100).toBe(0);
    expect(a.totalPaise - a.roundOffPaise).toBe(a.taxablePaise + a.gstPaise);
  });

  it("works out area and value exactly from decimal strings", () => {
    expect(sumAreas(["1200", "850.25", "0.125"])).toBe("2050.375");
    expect(areaValuePaise("0.001", 145_000)).toBe(145); // ₹1.45 for a thousandth of a sq ft
    expect(gstOn(1001, 1800)).toEqual({ cgstPaise: 90, sgstPaise: 90, igstPaise: 0, gstPaise: 180 });
  });

  it("measures the discount off the list rate in basis points", () => {
    expect(discountBps(145_000, 145_000)).toBe(0);
    expect(discountBps(145_000, 150_000)).toBe(0);
    expect(discountBps(155_000, 150_000)).toBe(323);
    expect(discountBps(170_000, 161_500)).toBe(500);
  });

  it("splits a total over stages so the parts always add back to the whole", () => {
    expect(splitByStages(1_000_000_00, DEFAULT_PAYMENT_STAGES)).toEqual([
      10_000_000, 5_000_000, 15_000_000, 15_000_000, 15_000_000, 10_000_000, 10_000_000, 10_000_000, 10_000_000,
    ]);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e13 }), fc.array(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 12 }), (total, shares) => {
        const parts = splitByStages(total, shares.map((bps) => ({ bps })));
        expect(parts.reduce((s, p) => s + p, 0)).toBe(total);
      }),
    );
  });

  it("the default schedule totals 100% and a schedule off 100% is refused", () => {
    expect(stagesTotalBps(DEFAULT_PAYMENT_STAGES)).toBe(10000);
    const bad = paymentStagesSchema.safeParse([{ name: "Advance", bps: 1000 }, { name: "Slab", bps: 8000 }]);
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe("Stages must total 100% (now 90%)");
  });

  it("a quotation prices each offered tier once and is valid from its date", () => {
    const base = {
      leadId: "0193a0b4-0000-7000-8000-000000000001",
      quoteDate: "2026-12-12",
      validUntil: "2026-12-01",
      floors: [{ name: "Ground", areaSqft: "1200" }],
      tiers: [
        { tier: "essential", ratePaise: 145_000 },
        { tier: "smart", ratePaise: 155_000 },
        { tier: "smart", ratePaise: 170_000 },
      ],
      stages: DEFAULT_PAYMENT_STAGES,
    };
    const r = quotationCreateSchema.safeParse(base);
    expect(r.success).toBe(false);
    const msgs = r.error!.issues.map((i) => i.message);
    expect(msgs).toContain("Each tier once");
  });

  const quote = (tiers: Array<{ tier: string; ratePaise: number }>, recommendedTier?: string) => ({
    leadId: "0193a0b4-0000-7000-8000-000000000001",
    quoteDate: "2026-12-12",
    validUntil: "2027-01-11",
    floors: [{ name: "Ground", areaSqft: "1200" }],
    tiers,
    ...(recommendedTier ? { recommendedTier } : {}),
    stages: DEFAULT_PAYMENT_STAGES,
  });

  it("a quotation may offer one, two or all three tiers", () => {
    const one = quotationCreateSchema.safeParse(quote([{ tier: "premium", ratePaise: 170_000 }], "premium"));
    expect(one.success).toBe(true);
    const two = quotationCreateSchema.safeParse(quote([{ tier: "smart", ratePaise: 155_000 }, { tier: "premium", ratePaise: 170_000 }], "smart"));
    expect(two.success).toBe(true);
    const none = quotationCreateSchema.safeParse(quote([]));
    expect(none.success).toBe(false);
    expect(none.error!.issues.map((i) => i.message)).toContain("Offer at least one tier");
  });

  it("the recommended tier must be one the quotation offers", () => {
    const r = quotationCreateSchema.safeParse(quote([{ tier: "premium", ratePaise: 170_000 }], "smart"));
    expect(r.success).toBe(false);
    expect(r.error!.issues).toContainEqual(expect.objectContaining({ path: ["recommendedTier"], message: "Recommend one of the tiers you offer" }));
  });

  it("without a recommendation, Smart is recommended when offered, else the dearest offered tier", () => {
    expect(defaultRecommendedTier(["essential", "smart", "premium"])).toBe("smart");
    expect(defaultRecommendedTier(["essential", "premium"])).toBe("premium");
    expect(defaultRecommendedTier(["essential"])).toBe("essential");
  });
});

describe("receivables aging", () => {
  it("clears the oldest invoices first and ages what is left", () => {
    const moves = [
      { date: "2026-08-01", debitPaise: 100_000, creditPaise: 0 },
      { date: "2026-10-01", debitPaise: 50_000, creditPaise: 0 },
      { date: "2026-11-20", debitPaise: 70_000, creditPaise: 0 },
      { date: "2026-11-25", debitPaise: 0, creditPaise: 120_000 },
    ];
    expect(openItemsFifo(moves).open).toEqual([
      { date: "2026-10-01", amountPaise: 30_000 },
      { date: "2026-11-20", amountPaise: 70_000 },
    ]);
    const aged = ageReceivables(moves, "2026-12-12");
    expect(aged).toMatchObject({ d0_30: 70_000, d31_60: 0, d61_90: 30_000, d90_plus: 0, totalPaise: 100_000, unappliedPaise: 0, oldestDate: "2026-10-01" });
  });

  it("an overpayment is left unapplied", () => {
    expect(ageReceivables([{ date: "2026-12-01", debitPaise: 10, creditPaise: 0 }, { date: "2026-12-02", debitPaise: 0, creditPaise: 25 }], "2026-12-12")).toMatchObject({ totalPaise: 0, unappliedPaise: 15 });
  });
});

describe("JV tranche state", () => {
  const t = (dueDate: string | null, amountPaise: number, paidPaise: number) => trancheState({ dueDate, amountPaise, paidPaise }, "2026-12-12");
  it("is paid, overdue, part paid, due within 30 days or scheduled", () => {
    expect(t("2026-11-01", 100, 100)).toBe("paid");
    expect(t("2026-12-11", 100, 40)).toBe("overdue");
    expect(t("2027-03-01", 100, 40)).toBe("part_paid");
    expect(t("2027-01-10", 100, 0)).toBe("due");
    expect(t("2027-03-01", 100, 0)).toBe("scheduled");
    expect(t(null, 100, 0)).toBe("scheduled");
  });
});

describe("quotation approval rules", () => {
  const ctx = (o: Partial<TransitionContext> = {}): TransitionContext => ({ status: "submitted", isCreator: false, creatorRole: "accountant", ownerSelfApprove: false, ...o });
  it("a manager approves within the discount limit; deeper discounts need the owner", () => {
    expect(checkDocTransition("quotation", "manager", "approve", ctx({ discountBps: 300, discountLimitBps: 300 })).ok).toBe(true);
    expect(checkDocTransition("quotation", "manager", "approve", ctx({ discountBps: 301, discountLimitBps: 300 }))).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect(checkDocTransition("quotation", "manager", "approve", ctx({ discountBps: 50, discountLimitBps: null }))).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED" });
    expect(checkDocTransition("quotation", "owner", "approve", ctx({ discountBps: 2000, discountLimitBps: 300 })).ok).toBe(true);
    expect(checkDocTransition("quotation", "manager", "reject", ctx({ discountBps: 2000, discountLimitBps: 300 })).ok).toBe(true);
  });
  it("nobody approves their own quotation, except the owner with self-approval; accountants never approve", () => {
    expect(checkDocTransition("quotation", "manager", "approve", ctx({ isCreator: true, creatorRole: "manager" }))).toMatchObject({ ok: false, code: "SELF_APPROVE" });
    expect(checkDocTransition("quotation", "owner", "approve", ctx({ isCreator: true, creatorRole: "owner", ownerSelfApprove: true })).ok).toBe(true);
    expect(checkDocTransition("quotation", "accountant", "approve", ctx())).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkDocTransition("quotation", "manager", "approve", ctx({ status: "draft" }))).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });
  it("channel partner KYC records only discard their drafts through the workflow", () => {
    expect(checkDocTransition("channel_partner", "accountant", "discard", ctx({ status: "draft", isCreator: true })).ok).toBe(true);
    expect(checkDocTransition("channel_partner", "owner", "approve", ctx({ status: "submitted" })).ok).toBe(false);
  });
});

describe("JV approval sign-off rules", () => {
  const ctx = (status: TransitionContext["status"]): TransitionContext => ({ status, isCreator: true, creatorRole: "manager", ownerSelfApprove: false });
  it("an owner or manager submits; a manager verifies; the owner approves; nobody discards", () => {
    expect(checkDocTransition("jv_approval", "manager", "submit", ctx("draft")).ok).toBe(true);
    expect(checkDocTransition("jv_approval", "accountant", "submit", ctx("draft")).ok).toBe(false);
    expect(checkDocTransition("jv_approval", "manager", "verify", ctx("submitted")).ok).toBe(true);
    expect(checkDocTransition("jv_approval", "manager", "approve", ctx("verified")).ok).toBe(false);
    expect(checkDocTransition("jv_approval", "owner", "approve", ctx("verified")).ok).toBe(true);
    expect(checkDocTransition("jv_approval", "owner", "discard", ctx("draft")).ok).toBe(false);
  });
});
