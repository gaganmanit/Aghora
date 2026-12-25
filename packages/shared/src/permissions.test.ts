import { describe, expect, it } from "vitest";
import { ACTIONS, can, canTransition, checkDocTransition, checkTransition, DOC_CREATE_PERMISSION, DOC_STATUSES, pendingAction, PERMISSIONS, ROLES, type Action, type Permission, type Role } from "./permissions";

const EXPECTED: Record<Permission, Role[]> = {
  "masters.write": ["owner", "manager", "accountant"],
  "users.manage": ["owner"],
  "vouchers.create": ["owner", "accountant"],
  "bills.create": ["owner", "accountant"],
  "attendance.mark": ["owner", "manager", "supervisor"],
  "wages.create": ["owner", "manager", "accountant"],
  "reports.view": ["owner", "manager", "accountant"],
  "settings.write": ["owner"],
  "periods.lock": ["owner", "accountant"],
  "purchase.manage": ["owner", "manager", "accountant"],
  "vendors.verify": ["owner", "manager"],
  "indents.create": ["owner", "manager", "supervisor"],
  "grn.create": ["owner", "manager", "supervisor"],
  "stock.issue": ["owner", "manager", "supervisor"],
  "contracts.manage": ["owner", "manager", "accountant"],
  "mb.record": ["owner", "manager", "supervisor"],
  "ra_bills.create": ["owner", "manager", "accountant"],
  "dpr.create": ["owner", "manager", "supervisor"],
  "norms.manage": ["owner", "manager"],
  "tasks.manage": ["owner", "manager", "supervisor"],
  "stock.audit": ["owner", "manager", "supervisor"],
  "stock.transfer": ["owner", "manager", "supervisor"],
  "wastage.log": ["owner", "manager", "supervisor"],
  "recoveries.settle": ["owner", "accountant"],
  "assets.manage": ["owner", "manager", "accountant"],
  "assets.verify": ["owner", "manager", "supervisor"],
  "quality.inspect": ["owner", "manager", "supervisor"],
  "quality.manage": ["owner", "manager"],
  "snags.manage": ["owner", "manager", "supervisor"],
  "handover.manage": ["owner", "manager"],
  "warranty.manage": ["owner", "manager", "accountant"],
  "crm.manage": ["owner", "manager", "accountant"],
  "quotes.create": ["owner", "manager", "accountant"],
  "rates.manage": ["owner"],
  "units.manage": ["owner", "manager"],
  "bookings.manage": ["owner", "manager", "accountant"],
  "bookings.approve": ["owner", "manager"],
  "partners.manage": ["owner", "manager", "accountant"],
  "jv.manage": ["owner", "manager"],
  "gst.manage": ["owner", "accountant"],
  "bank.reconcile": ["owner", "accountant"],
  "dms.upload": ["owner", "manager", "accountant", "supervisor"],
  "dms.manage": ["owner", "manager", "accountant"],
  "escalations.manage": ["owner"],
  "budgets.manage": ["owner"],
  "site_cash.record": ["owner", "manager", "supervisor"],
};

describe("can", () => {
  it("lists exactly the R1 permissions", () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const [permission, allowed] of Object.entries(EXPECTED) as [Permission, Role[]][]) {
    it(`${permission}: ${allowed.join(", ")}`, () => {
      for (const role of ROLES) {
        expect(can(role, permission), `${role} ${permission}`).toBe(allowed.includes(role));
      }
    });
  }

  it("denies unknown roles and permissions", () => {
    expect(can("guest" as Role, "reports.view")).toBe(false);
    expect(can("owner", "nope" as Permission)).toBe(false);
  });
});

describe("checkTransition / canTransition", () => {
  const base = { isCreator: false, creatorRole: "accountant" as Role, ownerSelfApprove: false };

  it("submit: only the creator, only from draft", () => {
    expect(checkTransition("accountant", "submit", { ...base, status: "draft", isCreator: true })).toEqual({ ok: true, to: "submitted" });
    expect(checkTransition("owner", "submit", { ...base, status: "draft" })).toMatchObject({ ok: false, code: "FORBIDDEN", status: 403 });
    expect(checkTransition("accountant", "submit", { ...base, status: "submitted", isCreator: true })).toMatchObject({
      ok: false,
      code: "INVALID_TRANSITION",
      status: 409,
    });
  });

  it("verify: manager or owner, never the creator (SELF_VERIFY)", () => {
    const s = { ...base, status: "submitted" as const };
    expect(checkTransition("manager", "verify", s)).toEqual({ ok: true, to: "verified" });
    expect(checkTransition("owner", "verify", s)).toEqual({ ok: true, to: "verified" });
    expect(checkTransition("accountant", "verify", { ...s, isCreator: true })).toMatchObject({ ok: false, code: "SELF_VERIFY", status: 403 });
    expect(checkTransition("accountant", "verify", s)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkTransition("supervisor", "verify", s)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkTransition("manager", "verify", { ...s, isCreator: true, creatorRole: "manager" })).toMatchObject({ code: "SELF_VERIFY" });
  });

  it("verify: a manager's document is verified by the owner only", () => {
    const s = { ...base, status: "submitted" as const, creatorRole: "manager" as Role };
    expect(checkTransition("manager", "verify", s)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkTransition("owner", "verify", s)).toEqual({ ok: true, to: "verified" });
  });

  it("verify: the owner's own document needs a manager, or owner self-approval", () => {
    const s = { ...base, status: "submitted" as const, creatorRole: "owner" as Role };
    expect(checkTransition("manager", "verify", s)).toEqual({ ok: true, to: "verified" });
    expect(checkTransition("owner", "verify", { ...s, isCreator: true })).toMatchObject({ code: "SELF_VERIFY" });
    expect(checkTransition("owner", "verify", { ...s, isCreator: true, ownerSelfApprove: true })).toEqual({ ok: true, to: "verified" });
  });

  it("approve: owner only, from verified, posts; own document only with self-approval", () => {
    const s = { ...base, status: "verified" as const };
    expect(checkTransition("owner", "approve", s)).toEqual({ ok: true, to: "posted" });
    for (const role of ["manager", "accountant", "supervisor"] as Role[]) {
      expect(checkTransition(role, "approve", s)).toMatchObject({ ok: false, code: "FORBIDDEN", status: 403 });
    }
    expect(checkTransition("owner", "approve", { ...s, isCreator: true, creatorRole: "owner" })).toMatchObject({
      ok: false,
      code: "SELF_APPROVE",
      status: 403,
    });
    expect(checkTransition("owner", "approve", { ...s, isCreator: true, creatorRole: "owner", ownerSelfApprove: true })).toEqual({
      ok: true,
      to: "posted",
    });
    expect(checkTransition("owner", "approve", { ...s, status: "submitted" })).toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("reject: back to draft, by whoever could take the pending step", () => {
    expect(checkTransition("manager", "reject", { ...base, status: "submitted" })).toEqual({ ok: true, to: "draft" });
    expect(checkTransition("owner", "reject", { ...base, status: "verified" })).toEqual({ ok: true, to: "draft" });
    expect(checkTransition("manager", "reject", { ...base, status: "verified" })).toMatchObject({ code: "FORBIDDEN" });
    expect(checkTransition("accountant", "reject", { ...base, status: "submitted", isCreator: true })).toMatchObject({ code: "SELF_VERIFY" });
    expect(checkTransition("owner", "reject", { ...base, status: "draft" })).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("owner", "reject", { ...base, status: "posted" })).toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("cancel: owner only, posted only", () => {
    expect(checkTransition("owner", "cancel", { ...base, status: "posted" })).toEqual({ ok: true, to: "cancelled" });
    expect(checkTransition("owner", "cancel", { ...base, status: "posted", isCreator: true, creatorRole: "owner" })).toEqual({
      ok: true,
      to: "cancelled",
    });
    expect(checkTransition("manager", "cancel", { ...base, status: "posted" })).toMatchObject({ code: "FORBIDDEN" });
    expect(checkTransition("owner", "cancel", { ...base, status: "verified" })).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("owner", "cancel", { ...base, status: "cancelled" })).toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("discard: draft only, by the creator or the owner", () => {
    expect(checkTransition("accountant", "discard", { ...base, status: "draft", isCreator: true })).toEqual({ ok: true, to: "cancelled" });
    expect(checkTransition("owner", "discard", { ...base, status: "draft" })).toEqual({ ok: true, to: "cancelled" });
    expect(checkTransition("manager", "discard", { ...base, status: "draft" })).toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(checkTransition("accountant", "discard", { ...base, status: "draft" })).toMatchObject({ code: "FORBIDDEN" });
    for (const status of ["submitted", "verified", "posted", "cancelled"] as const) {
      expect(checkTransition("owner", "discard", { ...base, status, isCreator: true })).toMatchObject({ code: "INVALID_TRANSITION" });
    }
  });

  it("canTransition is the boolean form; unknown actions are refused", () => {
    expect(canTransition("manager", "verify", { ...base, status: "submitted" })).toBe(true);
    expect(canTransition("manager", "approve", { ...base, status: "verified" })).toBe(false);
    expect(canTransition("owner", "delete" as Action, { ...base, status: "draft" })).toBe(false);
    expect(ACTIONS).toEqual(["submit", "verify", "approve", "reject", "cancel", "discard"]);
    expect(DOC_STATUSES).toEqual(["draft", "submitted", "verified", "posted", "cancelled"]);
  });
});

describe("site cash (Pass 8, 3.7): a manager checks, the owner or accountant approves", () => {
  const base = { isCreator: false, creatorRole: "supervisor" as Role, ownerSelfApprove: false };
  it("the supervisor sends; a manager checks; the accountant approves", () => {
    expect(checkDocTransition("site_cash", "supervisor", "submit", { ...base, status: "draft", isCreator: true })).toEqual({ ok: true, to: "submitted" });
    expect(checkDocTransition("site_cash", "supervisor", "verify", { ...base, status: "submitted" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkDocTransition("site_cash", "accountant", "verify", { ...base, status: "submitted" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkDocTransition("site_cash", "manager", "verify", { ...base, status: "submitted" })).toEqual({ ok: true, to: "verified" });
    expect(checkDocTransition("site_cash", "manager", "approve", { ...base, status: "verified" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(checkDocTransition("site_cash", "accountant", "approve", { ...base, status: "verified" })).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("site_cash", "owner", "approve", { ...base, status: "verified" })).toEqual({ ok: true, to: "posted" });
    expect(checkDocTransition("site_cash", "accountant", "reject", { ...base, status: "verified" })).toEqual({ ok: true, to: "draft" });
  });
  it("nobody checks or approves their own entry", () => {
    expect(checkDocTransition("site_cash", "manager", "verify", { ...base, creatorRole: "manager", status: "submitted", isCreator: true })).toMatchObject({ ok: false, code: "SELF_VERIFY" });
    expect(checkDocTransition("site_cash", "owner", "approve", { ...base, creatorRole: "owner", status: "verified", isCreator: true })).toMatchObject({ ok: false, code: "SELF_APPROVE" });
    expect(checkDocTransition("site_cash", "accountant", "approve", { ...base, status: "submitted" })).toMatchObject({ ok: false, code: "INVALID_TRANSITION" });
  });
});

describe("Pass 12, 1.4: the client's measurement book", () => {
  it("a job measurement follows the measurement book's rules", () => {
    for (const role of ROLES) {
      for (const action of ACTIONS) {
        for (const status of DOC_STATUSES) {
          for (const isCreator of [true, false]) {
            for (const ownerSelfApprove of [true, false]) {
              for (const creatorRole of ROLES) {
                const c = { status, isCreator, creatorRole, ownerSelfApprove };
                expect(checkDocTransition("job_measurement", role, action, c), `${role} ${action} ${status}`).toEqual(checkDocTransition("measurement", role, action, c));
              }
            }
          }
        }
      }
    }
    expect(DOC_CREATE_PERMISSION.job_measurement).toBe("mb.record");
    expect(pendingAction("job_measurement", "submitted")).toBe("approve");
    expect(pendingAction("job_measurement", "draft")).toBeUndefined();
  });
});
