import { describe, expect, it } from "vitest";
import { upiPayUri } from "./upi";

describe("upiPayUri (Pass 13, 2.3)", () => {
  it("₹53,100 with ₹10,000 received gives am=43100.00", () => {
    const uri = upiPayUri({
      pa: "aghora@okhdfc",
      pn: "Aghora Buildcon",
      amountPaise: 5_310_000 - 1_000_000,
      tn: "SI/26-27/0042",
    });
    expect(uri).toBe("upi://pay?pa=aghora%40okhdfc&pn=Aghora%20Buildcon&am=43100.00&cu=INR&tn=SI%2F26-27%2F0042");
  });
  it("names with & and spaces are encoded", () => {
    const uri = upiPayUri({
      pa: "firm@upi",
      pn: "Verma & Sons (fictional)",
      amountPaise: 12_345,
      tn: "Bill 7 & 8",
    })!;
    expect(uri).toContain("pn=Verma%20%26%20Sons%20(fictional)");
    expect(uri).toContain("am=123.45");
    expect(uri).toContain("tn=Bill%207%20%26%208");
    expect(new URL(uri.replace("upi://pay", "https://x/pay")).searchParams.get("pn")).toBe("Verma & Sons (fictional)");
  });
  it("the note is cut to 50 characters", () => {
    const uri = upiPayUri({
      pa: "firm@upi",
      pn: "Firm",
      amountPaise: 100,
      tn: "x".repeat(80),
    })!;
    expect(uri.endsWith(`tn=${"x".repeat(50)}`)).toBe(true);
  });
  it("no UPI ID gives no URI", () => {
    expect(upiPayUri({ pa: null, pn: "Firm", amountPaise: 100, tn: "SI/1" })).toBeNull();
    expect(upiPayUri({ pa: "  ", pn: "Firm", amountPaise: 100, tn: "SI/1" })).toBeNull();
  });
  it("nothing left to pay gives no URI", () => {
    expect(upiPayUri({ pa: "firm@upi", pn: "Firm", amountPaise: 0, tn: "SI/1" })).toBeNull();
  });
});
