export const ROLES = ["owner", "manager", "accountant", "supervisor"] as const;
export type Role = (typeof ROLES)[number];

/** Which roles hold each permission. */
export const PERMISSIONS = {
  "masters.write": ["owner", "manager", "accountant"],
  "users.manage": ["owner"],
  "vouchers.create": ["owner", "accountant"],
  "bills.create": ["owner", "accountant"],
  "attendance.mark": ["owner", "manager", "supervisor"],
  "wages.create": ["owner", "manager", "accountant"],
  "reports.view": ["owner", "manager", "accountant"],
  "settings.write": ["owner"],
  "periods.lock": ["owner", "accountant"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  if (!Object.hasOwn(PERMISSIONS, permission)) return false;
  const roles: readonly string[] = PERMISSIONS[permission];
  return roles.includes(role);
}
