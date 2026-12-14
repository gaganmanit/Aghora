import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { distanceMetres, wageAmount } from "./labour";
import { attendanceMarkSchema, attendanceRangeSchema, wageSheetCreateSchema } from "./schemas/labour";

const PARTY = "8f9a3c2e-1b4d-4e5f-9a6b-7c8d9e0f1a2b";
const PARTY2 = "1f9a3c2e-1b4d-4e5f-9a6b-7c8d9e0f1a2b";

describe("wageAmount", () => {
  it("brief example: ₹700/day, 5P + 2H + 4 OT hours at 8 h/day ×1 = ₹4,550.00", () => {
    expect(wageAmount({ present: 5, half: 2, otHours: "4", dailyRatePaise: 70_000, hoursPerDay: 8, otMultiplier: "1" })).toEqual({
      days: "6.0",
      otPaise: 35_000,
      amountPaise: 455_000,
    });
  });

  it("half days show as .5 and odd rates keep the half paisa until the final rounding", () => {
    // 1 half day of 701 paise = 350.5, rounded half up once at the end = 351.
    expect(wageAmount({ present: 0, half: 1, otHours: "0", dailyRatePaise: 701, hoursPerDay: 8, otMultiplier: "1" })).toEqual({
      days: "0.5",
      otPaise: 0,
      amountPaise: 351,
    });
    // 350.5 (half day) + 87.625 (1 OT hour) = 438.125 → 438; separately rounded parts would give 351 + 88 = 439.
    expect(wageAmount({ present: 0, half: 1, otHours: "1", dailyRatePaise: 701, hoursPerDay: 8, otMultiplier: "1" })).toEqual({
      days: "0.5",
      otPaise: 88,
      amountPaise: 438,
    });
  });

  it("decimal OT hours, multipliers and hours per day", () => {
    // 2.5 h × 80000 / 8 × 1.5 = 37500
    expect(wageAmount({ present: 1, half: 0, otHours: "2.5", dailyRatePaise: 80_000, hoursPerDay: 8, otMultiplier: "1.5" })).toEqual({
      days: "1.0",
      otPaise: 37_500,
      amountPaise: 117_500,
    });
    // 1 h × 75000 / 7.5 × 2 = 20000
    expect(wageAmount({ present: 0, half: 0, otHours: "1.0", dailyRatePaise: 75_000, hoursPerDay: 7.5, otMultiplier: 2 })).toEqual({
      days: "0.0",
      otPaise: 20_000,
      amountPaise: 20_000,
    });
  });

  it("equals round(days × rate + OT) computed exactly (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 31 }),
        fc.integer({ min: 0, max: 31 }),
        fc.integer({ min: 0, max: 2000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 10, max: 30 }),
        (present, half, otTenths, rate, hpd, multTenths) => {
          const otHours = `${Math.floor(otTenths / 10)}.${otTenths % 10}`;
          const mult = `${Math.floor(multTenths / 10)}.${multTenths % 10}`;
          const r = wageAmount({ present, half, otHours, dailyRatePaise: rate, hoursPerDay: hpd, otMultiplier: mult });
          // exact value × (2 × hpd × 100): days part = (2P + H) × rate × hpd × 100; OT = otTenths × rate × multTenths × 2
          const num = BigInt(2 * present + half) * BigInt(rate) * BigInt(hpd) * 100n + BigInt(otTenths) * BigInt(rate) * BigInt(multTenths) * 2n;
          const den = BigInt(hpd) * 200n;
          expect(r.amountPaise).toBe(Number((2n * num + den) / (2n * den)));
          expect(r.days).toBe(((2 * present + half) / 2).toFixed(1));
        },
      ),
    );
  });

  it("rejects negative or fractional counts and malformed decimals", () => {
    const ok = { present: 1, half: 0, otHours: "0", dailyRatePaise: 100, hoursPerDay: 8, otMultiplier: "1" };
    expect(() => wageAmount({ ...ok, present: -1 })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, half: 1.5 })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, dailyRatePaise: -1 })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, otHours: "-1" })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, otHours: "1e3" })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, hoursPerDay: 0 })).toThrow(RangeError);
    expect(() => wageAmount({ ...ok, otMultiplier: "x" })).toThrow(RangeError);
  });
});

describe("distanceMetres", () => {
  it("is zero for the same point and about 111.2 km per degree of latitude", () => {
    expect(distanceMetres(23.2599, 77.4126, 23.2599, 77.4126)).toBe(0);
    expect(distanceMetres(0, 0, 1, 0)).toBeCloseTo(111_195, -1);
  });

  it("Bhopal to Indore is about 170 km in a straight line", () => {
    expect(distanceMetres(23.2599, 77.4126, 22.7196, 75.8577) / 1000).toBeCloseTo(170, -1);
  });
});

describe("attendanceMarkSchema", () => {
  it("normalises OT hours to one decimal and defaults them to 0", () => {
    const parsed = attendanceMarkSchema.parse({
      entries: [
        { partyId: PARTY, status: "P", otHours: 4 },
        { partyId: PARTY2, status: "H", otHours: "1.5" },
      ],
      lat: 23.2,
      lng: 77.4,
    });
    expect(parsed.entries.map((e) => e.otHours)).toEqual(["4.0", "1.5"]);
    expect(attendanceMarkSchema.parse({ entries: [{ partyId: PARTY, status: "A" }] }).entries[0]!.otHours).toBe("0.0");
  });

  it("accepts the editing operator identifier and rejects malformed identifiers", () => {
    const body = {entries:[{partyId:PARTY,status:"P"}],expectedOperatorId:PARTY2};
    expect(attendanceMarkSchema.parse(body).expectedOperatorId).toBe(PARTY2);
    expect(attendanceMarkSchema.safeParse({...body,expectedOperatorId:"someone"}).success).toBe(false);
  });

  it("accepts explicit attendance observations and rejects incomplete observations", () => {
    const entry = { partyId: PARTY, status: "P", expected: { status: "H", otHours: "2", taskId: null } };
    expect(attendanceMarkSchema.parse({ entries: [entry] }).entries[0]!.expected).toEqual({status:"H", otHours:"2.0", taskId:null});
    expect(attendanceMarkSchema.parse({ entries: [{...entry,expected:null}] }).entries[0]!.expected).toBe(null);
    for (const expected of [{status:"P"}, {status:"P",otHours:"0.0"}, {status:"P",otHours:"25",taskId:null}, {status:"X",otHours:"0.0",taskId:null}, {status:"P",otHours:"0.0",taskId:null, wage:100}]) {
      expect(attendanceMarkSchema.safeParse({entries:[{...entry, expected}]}).success).toBe(false);
    }
  });

  it("refuses OT on an absent day, duplicate labourers, lat without lng and bad OT hours", () => {
    const bad = [
      { entries: [{ partyId: PARTY, status: "A", otHours: 1 }] },
      { entries: [{ partyId: PARTY, status: "P" }, { partyId: PARTY, status: "H" }] },
      { entries: [{ partyId: PARTY, status: "P" }], lat: 23.2 },
      { entries: [{ partyId: PARTY, status: "P", otHours: "1.25" }] },
      { entries: [{ partyId: PARTY, status: "P", otHours: 25 }] },
      { entries: [{ partyId: PARTY, status: "P", otHours: -1 }] },
      { entries: [{ partyId: PARTY, status: "X" }] },
      { entries: [] },
    ];
    for (const body of bad) expect(attendanceMarkSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
  });
});

describe("range schemas", () => {
  it("need from ≤ to", () => {
    expect(attendanceRangeSchema.safeParse({ from: "2026-12-01", to: "2026-12-07" }).success).toBe(true);
    expect(attendanceRangeSchema.safeParse({ from: "2026-12-08", to: "2026-12-07" }).success).toBe(false);
    expect(attendanceRangeSchema.safeParse({ from: "2026-01-01", to: "2026-12-07" }).success).toBe(false); // > 92 days
    expect(wageSheetCreateSchema.safeParse({ projectId: PARTY, from: "2026-12-01", to: "2026-12-07" }).success).toBe(true);
    expect(wageSheetCreateSchema.safeParse({ projectId: PARTY, from: "2026-12-08", to: "2026-12-07" }).success).toBe(false);
  });
});
