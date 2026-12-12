import { describe, expect, it } from "vitest";
import { checkDocTransition, pendingAction, type TransitionContext } from "./permissions";
import {
  grnCreateSchema,
  aggregateQtyToMilli,
  aggregateQtySchema,
  positiveQtySchema,
  matchLine,
  milliToQty,
  poAmounts,
  qtyToMilli,
  qtyValuePaise,
  trimQty,
  vendorVerificationCreateSchema,
  withinOrder,
} from "./schemas/procurement";

const ctx = (over: Partial<TransitionContext> = {}): TransitionContext => ({
  status: "verified",
  isCreator: false,
  creatorRole: "accountant",
  ownerSelfApprove: false,
  amountPaise: 50_000_00,
  ownerApprovalThresholdPaise: 1_00_000_00,
  ...over,
});

describe("quantities", () => {
  it("converts to and from thousandths exactly", () => {
    expect(qtyToMilli("12.5")).toBe(12500n);
    expect(qtyToMilli("-0.125")).toBe(-125n);
    expect(milliToQty(12500n)).toBe("12.500");
    expect(milliToQty(-125n)).toBe("-0.125");
    expect(trimQty("10.000")).toBe("10");
    expect(trimQty("2.500")).toBe("2.5");
    expect(() => qtyToMilli("1.2345")).toThrow();
  });

  it("parses cumulative quantities beyond a stored row without widening actual quantity input", () => {
    expect(aggregateQtyToMilli("120000000000.579")).toBe(120000000000579n);
    expect(aggregateQtyToMilli("0.000")).toBe(0n);
    expect(aggregateQtyToMilli("9".repeat(31))).toBe(BigInt("9".repeat(31)) * 1000n);
    expect(milliToQty(aggregateQtyToMilli("120000000000.58"))).toBe("120000000000.580");
    expect(aggregateQtySchema.parse(" 120000000000.579 ")).toBe("120000000000.579");
    for (const bad of ["-1", "0.0001", "1e3", "NaN", "", "9".repeat(32)]) {
      expect(aggregateQtySchema.safeParse(bad).success).toBe(false);
      expect(() => aggregateQtyToMilli(bad)).toThrow();
    }
    expect(positiveQtySchema.safeParse("120000000000.579").success).toBe(false);
    expect(() => qtyToMilli("120000000000.579")).toThrow();
  });

  it("values a quantity at a rate, rounding half away from zero", () => {
    expect(qtyValuePaise(2500n, 38000)).toBe(95000); // 2.5 × ₹380
    expect(qtyValuePaise(1n, 50)).toBe(0); // 0.05 paise → 0
    expect(qtyValuePaise(10n, 50)).toBe(1); // 0.5 paise → 1
    expect(qtyValuePaise(-10n, 50)).toBe(-1);
  });
});

describe("purchase order workflow", () => {
  it("lets a manager approve within the limit, not above it", () => {
    expect(checkDocTransition("purchase_order", "manager", "approve", ctx())).toEqual({ ok: true, to: "posted" });
    const above = checkDocTransition("purchase_order", "manager", "approve", ctx({ amountPaise: 1_00_000_01 }));
    expect(above).toMatchObject({ ok: false, code: "OWNER_APPROVAL_REQUIRED", status: 403 });
    expect(checkDocTransition("purchase_order", "owner", "approve", ctx({ amountPaise: 9_99_99_999_00 })).ok).toBe(true);
  });

  it("treats a null limit as owner-only and stops self-approval", () => {
    expect(checkDocTransition("purchase_order", "manager", "approve", ctx({ ownerApprovalThresholdPaise: null }))).toMatchObject({ code: "OWNER_APPROVAL_REQUIRED" });
    expect(checkDocTransition("purchase_order", "manager", "approve", ctx({ isCreator: true, creatorRole: "manager" }))).toMatchObject({ code: "SELF_APPROVE" });
    expect(checkDocTransition("purchase_order", "accountant", "approve", ctx())).toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps the usual submit/verify rules and lets an owner or manager cancel an issued order", () => {
    expect(checkDocTransition("purchase_order", "manager", "verify", ctx({ status: "submitted" })).ok).toBe(true);
    expect(checkDocTransition("purchase_order", "accountant", "verify", ctx({ status: "submitted" })).ok).toBe(false);
    expect(checkDocTransition("purchase_order", "manager", "cancel", ctx({ status: "posted" })).ok).toBe(true);
    expect(checkDocTransition("purchase_order", "accountant", "cancel", ctx({ status: "posted" })).ok).toBe(false);
    expect(checkDocTransition("purchase_order", "manager", "reject", ctx({ status: "verified" })).ok).toBe(true);
  });
});

describe("indent workflow", () => {
  const ic = (over: Partial<TransitionContext> = {}) => ctx({ status: "submitted", creatorRole: "supervisor", ...over });
  it("goes straight from submitted to approved by a manager or the owner", () => {
    expect(checkDocTransition("indent", "manager", "approve", ic())).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("indent", "owner", "approve", ic())).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("indent", "supervisor", "approve", ic()).ok).toBe(false);
    expect(checkDocTransition("indent", "manager", "verify", ic()).ok).toBe(false);
    expect(checkDocTransition("indent", "manager", "approve", ic({ isCreator: true })).ok).toBe(false);
    expect(checkDocTransition("indent", "supervisor", "submit", ic({ status: "draft", isCreator: true })).ok).toBe(true);
  });
  it("names the next step for the inbox", () => {
    expect(pendingAction("indent", "submitted")).toBe("approve");
    expect(pendingAction("purchase_order", "verified")).toBe("approve");
    expect(pendingAction("grn", "draft")).toBeUndefined();
  });
});

describe("GRN and match rules", () => {
  it("refuses rejected above received and asks why", () => {
    const base = { purchaseOrderId: "0190b6a8-6c7c-7b6e-9a2f-6a1d9f0e0001", grnDate: "2026-12-10" };
    const poLineId = "0190b6a8-6c7c-7b6e-9a2f-6a1d9f0e0002";
    expect(grnCreateSchema.safeParse({ ...base, lines: [{ poLineId, receivedQty: "5", rejectedQty: "6", rejectReason: "x" }] }).success).toBe(false);
    expect(grnCreateSchema.safeParse({ ...base, lines: [{ poLineId, receivedQty: "5", rejectedQty: "1" }] }).success).toBe(false);
    expect(grnCreateSchema.safeParse({ ...base, lines: [{ poLineId, receivedQty: "0" }] }).success).toBe(false);
    expect(grnCreateSchema.safeParse({ ...base, lines: [{ poLineId, receivedQty: "5", rejectedQty: "1", rejectReason: "Wet bags" }] }).success).toBe(true);
  });

  it("allows receipt up to ordered plus tolerance", () => {
    expect(withinOrder(100_000n, 0n, 105_000n, 5)).toBe(true);
    expect(withinOrder(100_000n, 0n, 105_001n, 5)).toBe(false);
    expect(withinOrder(100_000n, 60_000n, 40_001n, 0)).toBe(false);
  });

  it("compares the total of multiple bill lines at the exact tolerance boundary", () => {
    const line = {
      receivedQty: "99900000000.000", billedQty: "100899000000.000",
      poRatePaise: 1, billRatePaise: 1, poGstBps: 1800, billGstBps: 1800, tolerancePct: 1,
    };
    expect(matchLine(line)).toEqual({ status: "matched", qtyOk: true, rateOk: true });
    expect(matchLine({ ...line, billedQty: "100899000000.001" })).toEqual({ status: "qty_mismatch", qtyOk: false, rateOk: true });
    expect(matchLine({ ...line, billedQty: "120000000000.579", billRatePaise: 2 })).toEqual({ status: "qty_mismatch", qtyOk: false, rateOk: false });
    expect(() => matchLine({ ...line, billedQty: "100899000000.0001" })).toThrow(RangeError);
    expect(() => matchLine({ ...line, receivedQty: "120000000000" })).toThrow(RangeError);
  });

  it("matches qty and rate within tolerance", () => {
    const base = { receivedQty: "100", billedQty: "100", poRatePaise: 38000, billRatePaise: 38000, poGstBps: 2800, billGstBps: 2800, tolerancePct: 1 };
    expect(matchLine(base).status).toBe("matched");
    expect(matchLine({ ...base, billedQty: "101" }).status).toBe("matched");
    expect(matchLine({ ...base, billedQty: "101.001" }).status).toBe("qty_mismatch");
    expect(matchLine({ ...base, billRatePaise: 38380 }).status).toBe("matched");
    expect(matchLine({ ...base, billRatePaise: 38381 }).status).toBe("rate_mismatch");
    expect(matchLine({ ...base, billGstBps: 1800 }).status).toBe("rate_mismatch");
    expect(matchLine({ ...base, billedQty: "120", billRatePaise: 40000 })).toEqual({ status: "qty_mismatch", qtyOk: false, rateOk: false });
  });

  it("splits PO GST by place of supply", () => {
    const lines = [{ qty: "200", ratePaise: 38000, gstBps: 2800 }];
    expect(poAmounts(lines, { interState: false }).totals).toMatchObject({ taxablePaise: 7_600_000, cgstPaise: 1_064_000, sgstPaise: 1_064_000, igstPaise: 0, totalPaise: 9_728_000 });
    expect(poAmounts(lines, { interState: true }).totals).toMatchObject({ igstPaise: 2_128_000, cgstPaise: 0 });
  });

  it("needs a note to reject a vendor and lat/lng together", () => {
    expect(vendorVerificationCreateSchema.safeParse({ outcome: "rejected" }).success).toBe(false);
    expect(vendorVerificationCreateSchema.safeParse({ outcome: "verified", lat: 23.2 }).success).toBe(false);
    expect(vendorVerificationCreateSchema.safeParse({ outcome: "verified", lat: 23.2, lng: 77.4 }).success).toBe(true);
  });
});
