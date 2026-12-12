import { describe, expect, it } from "vitest";
import { checkDocTransition, pendingAction, SITE_APPROVAL_DOCS, type TransitionContext } from "./permissions";
import {
  assetCreateSchema,
  beyondTolerance,
  capitalises,
  partCost,
  stockTransferCreateSchema,
  verificationDueOn,
  wastageCreateSchema,
} from "./schemas/inventory";
import { addMonths, coverEndsOn, inspectionOutcome, normalizeMilestone, snagCreateSchema, warrantyCreateSchema } from "./schemas/quality";

const ctx = (over: Partial<TransitionContext> = {}): TransitionContext => ({
  status: "submitted",
  isCreator: false,
  creatorRole: "supervisor",
  ownerSelfApprove: false,
  ...over,
});
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

describe("site approval documents", () => {
  for (const docType of SITE_APPROVAL_DOCS) {
    it(`${docType}: an owner or manager (not the maker) approves or rejects; supervisors and accountants cannot`, () => {
      expect(checkDocTransition(docType, "manager", "approve", ctx())).toEqual({ ok: true, to: "posted" });
      expect(checkDocTransition(docType, "owner", "reject", ctx())).toEqual({ ok: true, to: "draft" });
      expect(checkDocTransition(docType, "supervisor", "approve", ctx())).toMatchObject({ ok: false, code: "FORBIDDEN" });
      expect(checkDocTransition(docType, "accountant", "approve", ctx())).toMatchObject({ ok: false, code: "FORBIDDEN" });
      expect(checkDocTransition(docType, "manager", "approve", ctx({ isCreator: true, creatorRole: "manager" }))).toMatchObject({ ok: false, code: "SELF_APPROVE" });
      expect(checkDocTransition(docType, "owner", "approve", ctx({ isCreator: true, creatorRole: "owner", ownerSelfApprove: true })).ok).toBe(true);
      expect(checkDocTransition(docType, "supervisor", "submit", ctx({ status: "draft", isCreator: true })).ok).toBe(true);
      expect(checkDocTransition(docType, "manager", "submit", ctx({ status: "draft" }))).toMatchObject({ ok: false, code: "FORBIDDEN" });
      expect(checkDocTransition(docType, "manager", "verify", ctx())).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
      expect(pendingAction(docType, "submitted")).toBe("approve");
      expect(pendingAction(docType, "verified")).toBeUndefined();
    });
  }

  it("only the owner cancels a posted one, and a rectification never", () => {
    expect(checkDocTransition("wastage", "owner", "cancel", ctx({ status: "posted" }))).toEqual({ ok: true, to: "cancelled" });
    expect(checkDocTransition("wastage", "manager", "cancel", ctx({ status: "posted" }))).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkDocTransition("rectification", "owner", "cancel", ctx({ status: "posted" }))).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });

  it("registers have no workflow steps; check-ins only discard drafts", () => {
    for (const t of ["snag", "dlp_ticket", "warranty"] as const) {
      expect(checkDocTransition(t, "owner", "discard", ctx({ status: "draft", isCreator: true })).ok).toBe(false);
      expect(pendingAction(t, "submitted")).toBeUndefined();
    }
    expect(checkDocTransition("asset_verification", "supervisor", "discard", ctx({ status: "draft", isCreator: true })).ok).toBe(true);
    expect(checkDocTransition("asset_verification", "owner", "approve", ctx())).toMatchObject({ ok: false });
  });
});

describe("stock audit tolerance", () => {
  it("flags counts off the book by more than the percent, and anything found where the book is empty", () => {
    expect(beyondTolerance(100_000n, 98_000n, 2)).toBe(false);
    expect(beyondTolerance(100_000n, 97_999n, 2)).toBe(true);
    expect(beyondTolerance(100_000n, 102_001n, 2)).toBe(true);
    expect(beyondTolerance(0n, 1n, 50)).toBe(true);
    expect(beyondTolerance(0n, 0n, 0)).toBe(false);
    expect(beyondTolerance(5_000n, 5_000n, 0)).toBe(false);
  });
});

describe("asset rules", () => {
  it("capitalises machinery always and tools at or above the threshold per piece", () => {
    expect(capitalises("machinery", 100, 1, 5_000_00)).toBe(true);
    expect(capitalises("tool", 4_999_00 * 3, 3, 5_000_00)).toBe(false);
    expect(capitalises("tool", 5_000_00 * 3, 3, 5_000_00)).toBe(true);
  });
  it("splits a batch's cost by pieces and gives the last piece the remainder", () => {
    expect(partCost(1000, 3, 1)).toBe(333);
    expect(partCost(1000, 3, 3)).toBe(1000);
    expect(partCost(1000, 3, 5)).toBe(1000);
  });
  it("is due for a check-in the interval after the last one, or after it was acquired", () => {
    expect(verificationDueOn(null, "2026-10-01", 90)).toBe("2026-12-30");
    expect(verificationDueOn("2026-12-01", "2026-01-01", 30)).toBe("2026-12-31");
  });
  it("needs a custodian of the chosen kind, an item from stock and a cost when entered directly", () => {
    const base = { name: "Mixer", category: "machinery", qty: 1, acquiredOn: "2026-12-01", projectId: U1, custodianType: "user", custodianUserId: U2 };
    expect(assetCreateSchema.safeParse({ ...base, source: "direct", costPaise: 100 }).success).toBe(true);
    expect(assetCreateSchema.safeParse({ ...base, source: "direct" }).success).toBe(false);
    expect(assetCreateSchema.safeParse({ ...base, source: "site_stock" }).success).toBe(false);
    expect(assetCreateSchema.safeParse({ ...base, source: "direct", costPaise: 1, custodianType: "contractor" }).success).toBe(false);
    expect(assetCreateSchema.parse({ ...base, source: "direct", costPaise: 1, tag: " mx-01 " }).tag).toBe("MX-01");
    expect(assetCreateSchema.parse({ ...base, source: "direct", costPaise: 1, tag: "  " }).tag).toBeNull();
  });
});

describe("transfer and wastage input", () => {
  it("refuses a transfer to the same site or an item twice", () => {
    const t = { fromProjectId: U1, toProjectId: U2, transferDate: "2026-12-01", lines: [{ itemId: U1, qty: "5" }] };
    expect(stockTransferCreateSchema.safeParse(t).success).toBe(true);
    expect(stockTransferCreateSchema.safeParse({ ...t, toProjectId: U1 }).success).toBe(false);
    expect(stockTransferCreateSchema.safeParse({ ...t, lines: [t.lines[0], t.lines[0]] }).success).toBe(false);
  });
  it("needs a known reason and a note", () => {
    const w = { projectId: U1, wastageDate: "2026-12-01", itemId: U2, qty: "2", reason: "transit_damage", note: "Bags torn" };
    expect(wastageCreateSchema.safeParse(w).success).toBe(true);
    expect(wastageCreateSchema.safeParse({ ...w, reason: "other" }).success).toBe(false);
    expect(wastageCreateSchema.safeParse({ ...w, note: " " }).success).toBe(false);
  });
});

describe("quality rules", () => {
  it("is incomplete until every item is checked, and fails on any fail", () => {
    expect(inspectionOutcome([])).toBe("incomplete");
    expect(inspectionOutcome(["pass", null])).toBe("incomplete");
    expect(inspectionOutcome(["pass", "na"])).toBe("pass");
    expect(inspectionOutcome(["pass", "fail", "na"])).toBe("fail");
  });
  it("matches milestones without regard to case or spacing", () => {
    expect(normalizeMilestone("  Plinth   Level ")).toBe("plinth level");
  });
  it("adds months clamped to the month end and ends cover the day before", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2027-11-15", 3)).toBe("2028-02-15");
    expect(coverEndsOn("2026-12-12", 12)).toBe("2027-12-11");
    expect(coverEndsOn("2026-03-01", 1)).toBe("2026-03-31");
  });
  it("needs the assignee of the chosen kind and a vendor or supplier name", () => {
    const s = { projectId: U1, unit: "Flat 302", location: "Kitchen", description: "Tile hollow", category: "tiling", severity: "minor", assigneeType: "contractor", assigneeContractorId: U2 };
    expect(snagCreateSchema.safeParse(s).success).toBe(true);
    expect(snagCreateSchema.safeParse({ ...s, assigneeContractorId: undefined }).success).toBe(false);
    const w = { projectId: U1, item: "Lift", category: "lift", startDate: "2026-12-01", periodMonths: 24 };
    expect(warrantyCreateSchema.safeParse(w).success).toBe(false);
    expect(warrantyCreateSchema.safeParse({ ...w, vendorName: "Kone" }).success).toBe(true);
  });
});
