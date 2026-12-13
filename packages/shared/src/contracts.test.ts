import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { checkDocTransition, pendingAction, type TransitionContext } from "./permissions";
import {
  defaultAdvanceRecovery,
  mbLineSchema,
  measuredQty,
  dimensionUnit,
  raBillAmounts,
  tdsSectionForPan,
  woCreateSchema,
} from "./schemas/contracts";
import { alignDay, dprWorkSchema, type AlignmentNorm } from "./schemas/site";
import { qtyToMilli } from "./schemas/procurement";

describe("measuredQty", () => {
  it("multiplies nos and the dimensions each measure type needs", () => {
    expect(measuredQty("area", { nos: "2", length: "12.5", breadth: "3.25" })).toBe("81.250");
    expect(measuredQty("volume", { nos: "1", length: "4", breadth: "0.23", height: "3.1" })).toBe("2.852");
    expect(measuredQty("length", { nos: "4", length: "10.5" })).toBe("42.000");
    expect(measuredQty("count", { nos: "12" })).toBe("12.000");
    expect(measuredQty("direct", { qty: "125.5" })).toBe("125.500");
  });

  it("counts deductions (openings) negative", () => {
    expect(measuredQty("area", { nos: "2", length: "1.2", breadth: "2.1", deduction: true })).toBe("-5.040");
  });

  it("rounds half up once, at the end", () => {
    // 1.111 × 1.111 = 1.234321 → 1.234; 1.115 × 1.1 = 1.2265 → 1.227
    expect(measuredQty("area", { length: "1.111", breadth: "1.111" })).toBe("1.234");
    expect(measuredQty("area", { length: "1.115", breadth: "1.1" })).toBe("1.227");
  });

  it("names a missing dimension", () => {
    expect(() => measuredQty("area", { length: "3" })).toThrow(/breadth/);
    // A wall is length × height; three dimensions for an area is ambiguous.
    expect(measuredQty("area", { nos: "4", length: "12", height: "3" })).toBe("144.000");
    expect(() => measuredQty("area", { length: "3", breadth: "1", height: "2" })).toThrow(/two dimensions/);
    expect(() => measuredQty("direct", {})).toThrow(/quantity/);
  });

  it("matches floating-point area within rounding for any inputs", () => {
    const dim = fc.integer({ min: 1, max: 99_999 }).map((n) => (n / 1000).toFixed(3));
    fc.assert(
      fc.property(dim, dim, fc.integer({ min: 1, max: 20 }), (l, b, n) => {
        const got = Number(qtyToMilli(measuredQty("area", { nos: String(n), length: l, breadth: b })));
        const want = n * Number(l) * Number(b) * 1000;
        return Math.abs(got - want) <= 0.5 + 1e-6;
      }),
    );
  });

  it("defaults nos to 1 in the line schema", () => {
    const l = mbLineSchema.parse({ woItemId: "00000000-0000-4000-8000-000000000001", length: 3, breadth: "2" });
    expect(l.nos).toBe("1");
    expect(l.deduction).toBe(false);
  });
});

describe("raBillAmounts", () => {
  const lines = [
    { qty: "1200", ratePaise: 2_500, gstBps: 1800 }, // plaster 1200 sqft @ ₹25
    { qty: "85.5", ratePaise: 6_000, gstBps: 1800 }, // brickwork 85.5 cft @ ₹60
  ];

  it("works out gross, GST, retention, TDS, recoveries and the net payable", () => {
    const { totals } = raBillAmounts(lines, {
      interState: false,
      gstRegistered: true,
      retentionBps: 500,
      tdsBps: 100,
      advanceRecoveryPaise: 5_000_00,
      deductionsPaise: 1_200_00,
    });
    expect(totals.grossPaise).toBe(30_000_00 + 5_130_00);
    expect(totals.cgstPaise).toBe(3_161_70);
    expect(totals.sgstPaise).toBe(3_161_70);
    expect(totals.totalPaise).toBe(41_453_00);
    expect(totals.roundOffPaise).toBe(-40);
    expect(totals.retentionPaise).toBe(1_756_50);
    expect(totals.tdsPaise).toBe(351_30);
    expect(totals.netPayablePaise).toBe(41_453_00 - 1_756_50 - 351_30 - 5_000_00 - 1_200_00);
  });

  it("charges no GST for an unregistered contractor, IGST for an out-of-state one", () => {
    expect(raBillAmounts(lines, { interState: false, gstRegistered: false, retentionBps: 0, tdsBps: 0, advanceRecoveryPaise: 0, deductionsPaise: 0 }).totals.cgstPaise).toBe(0);
    const inter = raBillAmounts(lines, { interState: true, gstRegistered: true, retentionBps: 0, tdsBps: 0, advanceRecoveryPaise: 0, deductionsPaise: 0 }).totals;
    expect(inter.igstPaise).toBe(6_323_40);
    expect(inter.cgstPaise).toBe(0);
  });

  it("always balances: total = net + retention + TDS + advance + deductions", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ qty: fc.integer({ min: 1, max: 9_999_999 }).map((n) => (n / 1000).toFixed(3)), ratePaise: fc.integer({ min: 1, max: 5_000_000 }), gstBps: fc.constantFrom(0, 500, 1200, 1800) }), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 1000 }),
        fc.constantFrom(0, 100, 200),
        (ls, ret, tds) => {
          const t = raBillAmounts(ls, { interState: false, gstRegistered: true, retentionBps: ret, tdsBps: tds, advanceRecoveryPaise: 0, deductionsPaise: 0 }).totals;
          return t.totalPaise === t.netPayablePaise + t.retentionPaise + t.tdsPaise && t.totalPaise === t.grossPaise + t.cgstPaise + t.sgstPaise + t.igstPaise + t.roundOffPaise;
        },
      ),
    );
  });
});

describe("advance recovery and TDS defaults", () => {
  it("recovers the share of gross, never more than outstanding", () => {
    expect(defaultAdvanceRecovery(1_00_000_00, 1000, 50_000_00)).toBe(10_000_00);
    expect(defaultAdvanceRecovery(1_00_000_00, 1000, 4_000_00)).toBe(4_000_00);
    expect(defaultAdvanceRecovery(1_00_000_00, 1000, 0)).toBe(0);
    expect(defaultAdvanceRecovery(1_00_000_00, 0, 50_000_00)).toBe(0);
  });

  it("picks 194C-IND for individuals and HUFs from the PAN", () => {
    expect(tdsSectionForPan("ABCPE1234F")).toBe("194C-IND");
    expect(tdsSectionForPan("ABCHE1234F")).toBe("194C-IND");
    expect(tdsSectionForPan("ABCFE1234F")).toBe("194C-OTH");
    expect(tdsSectionForPan(null)).toBeNull();
  });
});

describe("work order schema", () => {
  const base = {
    contractorId: "00000000-0000-4000-8000-000000000001",
    projectId: "00000000-0000-4000-8000-000000000002",
    rateCardId: "00000000-0000-4000-8000-000000000003",
    contractModel: "sqft_rate",
    title: "Plaster works",
    woDate: "2026-12-01",
    retentionBps: 500,
    items: [{ rateItemId: "00000000-0000-4000-8000-000000000004", qty: "1000" }],
  };
  it("needs a recovery share when an advance is agreed, and an end on or after the start", () => {
    expect(woCreateSchema.safeParse({ ...base, advancePaise: 50_000_00 }).success).toBe(false);
    expect(woCreateSchema.safeParse({ ...base, advancePaise: 50_000_00, advanceRecoveryBps: 1000 }).success).toBe(true);
    expect(woCreateSchema.safeParse({ ...base, startDate: "2026-12-10", endDate: "2026-12-01" }).success).toBe(false);
  });
});

describe("measurement and DPR workflow", () => {
  const ctx = (over: Partial<TransitionContext> = {}): TransitionContext => ({ status: "submitted", isCreator: false, creatorRole: "supervisor", ownerSelfApprove: false, ...over });

  it("a manager or the owner who did not record it verifies (approve) a measurement; never the recorder", () => {
    expect(checkDocTransition("measurement", "manager", "approve", ctx())).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("measurement", "owner", "approve", ctx())).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("measurement", "accountant", "approve", ctx()).ok).toBe(false);
    expect(checkDocTransition("measurement", "supervisor", "approve", ctx()).ok).toBe(false);
    expect(checkDocTransition("measurement", "manager", "approve", ctx({ isCreator: true, creatorRole: "manager" })).ok).toBe(false);
    expect(checkDocTransition("measurement", "supervisor", "submit", ctx({ status: "draft", isCreator: true })).ok).toBe(true);
    expect(pendingAction("measurement", "submitted")).toBe("approve");
    expect(pendingAction("dpr", "submitted")).toBe("approve");
  });

  it("the attendance day record takes no workflow step", () => {
    for (const a of ["submit", "approve", "discard", "cancel"] as const) {
      expect(checkDocTransition("attendance_day", "owner", a, ctx({ status: "draft", isCreator: true })).ok).toBe(false);
    }
    expect(pendingAction("attendance_day", "draft")).toBeUndefined();
  });

  it("RA bills and work orders use the full maker-checker chain", () => {
    expect(checkDocTransition("ra_bill", "manager", "verify", ctx({ creatorRole: "accountant" })).ok).toBe(true);
    expect(checkDocTransition("ra_bill", "manager", "approve", ctx({ status: "verified", creatorRole: "accountant" })).ok).toBe(false);
    expect(checkDocTransition("work_order", "owner", "approve", ctx({ status: "verified", creatorRole: "accountant" })).ok).toBe(true);
  });
});

describe("alignDay", () => {
  const cement: AlignmentNorm = { id: "n1", name: "Plaster 12 mm 1:6", activityUom: "sqft", itemId: "cem", qtyPerUnit: "0.025", tolerancePct: 10 };
  const sand: AlignmentNorm = { id: "n2", name: "Plaster sand", activityUom: "sqft", itemId: "snd", qtyPerUnit: "0.1", tolerancePct: 15 };
  const norms = new Map([[cement.id, cement], [sand.id, sand]]);

  it("flags over-use beyond tolerance, passes use within it", () => {
    const rows = alignDay(
      [{ contractorId: "c1", qty: "800", normId: "n1" }, { contractorId: "c1", qty: "800", normId: "n2" }],
      [{ contractorId: "c1", itemId: "cem", qty: "25" }, { contractorId: "c1", itemId: "snd", qty: "85" }],
      norms,
    );
    const c = rows.find((r) => r.itemId === "cem")!;
    expect(c.expectedQty).toBe("20.000");
    expect(c.actualQty).toBe("25.000");
    expect(c.varianceBps).toBe(2500);
    expect(c.flag).toBe("over");
    const s = rows.find((r) => r.itemId === "snd")!;
    expect(s.varianceBps).toBe(625);
    expect(s.flag).toBe("ok");
  });

  it("flags under-use and material expected but never issued, per contractor", () => {
    const rows = alignDay(
      [{ contractorId: "c1", qty: "1000", normId: "n1" }, { contractorId: "c2", qty: "400", normId: "n1" }],
      [{ contractorId: "c1", itemId: "cem", qty: "15" }],
      norms,
    );
    expect(rows.find((r) => r.contractorId === "c1")!.flag).toBe("under");
    expect(rows.find((r) => r.contractorId === "c2")!.flag).toBe("no_issue");
  });

  it("needs quantity and unit together on a work row", () => {
    expect(dprWorkSchema.safeParse({ activity: "Plaster", qty: "10" }).success).toBe(false);
    expect(dprWorkSchema.safeParse({ activity: "Plaster", normId: "00000000-0000-4000-8000-000000000001" }).success).toBe(false);
    expect(dprWorkSchema.safeParse({ activity: "Plaster", qty: "10", uom: "sqft" }).success).toBe(true);
  });
});

describe("dimensionUnit", () => {
  it("measures in feet for imperial rate units and in metres for metric ones", () => {
    for (const u of ["sqft", "Sq ft", "sq.ft", "sft", "cft", "rft", "ft", "running feet"]) expect(dimensionUnit(u), u).toBe("ft");
    for (const u of ["sqm", "sq m", "Sq.m", "m2", "m²", "cum", "cu m", "m3", "rmt", "rm", "m", "mtr", "metre"]) expect(dimensionUnit(u), u).toBe("m");
  });
  it("has no unit for counts, weights, lump sums or anything it cannot read", () => {
    for (const u of ["nos", "kg", "job", "brass", "", "LS"]) expect(dimensionUnit(u), u).toBeNull();
  });
});
