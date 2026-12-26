import { describe, expect, it } from "vitest";
import { monthSchema } from "./schemas/accounting";
import { periodSchema } from "./schemas/compliance";

describe("Months for GST returns, cash comparisons and accounting locks", () => {
  it.each(["0000-01", "0099-12", "2026-2", "2026-13", "2026-00", "2026-12-01"])("rejects %s before any ledger work", month => {
    expect([monthSchema, periodSchema].map(s => s.safeParse(month).success)).toEqual([false, false]);
  });
  it.each(["1999-12", "2000-01", "2024-02", "9999-12"])("allows %s in both workflows", month => {
    expect([monthSchema, periodSchema].map(s => s.parse(month))).toEqual([month, month]);
  });
});
