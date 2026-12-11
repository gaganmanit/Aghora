import { can, type Role } from '@aghora/shared';

export interface NavItem {
  label: string;
  path: string;
  allowed: (role: Role) => boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { label: 'Approvals', path: '/approvals', allowed: (r) => r === 'owner' || r === 'manager' || r === 'accountant' },
  { label: 'Vouchers', path: '/vouchers', allowed: (r) => can(r, 'vouchers.create') || can(r, 'reports.view') },
  { label: 'Bills', path: '/bills', allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Invoices', path: '/invoices', allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Labour', path: '/labour', allowed: (r) => can(r, 'attendance.mark') || can(r, 'wages.create') },
  { label: 'Reports', path: '/reports', allowed: (r) => can(r, 'reports.view') },
  { label: 'Masters', path: '/masters', allowed: (r) => can(r, 'masters.write') },
  { label: 'Users', path: '/users', allowed: (r) => can(r, 'users.manage') },
  { label: 'Settings', path: '/settings', allowed: (r) => can(r, 'settings.write') },
];

export const visibleNav = (role: Role): NavItem[] => NAV_ITEMS.filter((i) => i.allowed(role));
