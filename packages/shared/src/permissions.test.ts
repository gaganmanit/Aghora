import { describe, expect, it } from "vitest";
import { can, PERMISSIONS, ROLES, type Permission, type Role } from "./permissions";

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
