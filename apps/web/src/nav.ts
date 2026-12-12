import { can, type Role } from '@aghora/shared';
import type { LucideIcon } from 'lucide-react';
import {
  BadgePercent,
  Boxes,
  Building2,
  Calculator,
  ChartColumn,
  ChartNoAxesCombined,
  ClipboardCheck,
  ClipboardList,
  ClipboardPen,
  ClipboardSignature,
  Database,
  Drill,
  FileSignature,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Handshake,
  HardHat,
  KeyRound,
  LandPlot,
  Landmark,
  LayoutDashboard,
  ListChecks,
  NotebookPen,
  Package,
  PackageCheck,
  ReceiptIndianRupee,
  ReceiptText,
  Ruler,
  Settings,
  ShoppingCart,
  Siren,
  Store,
  Tags,
  Target,
  Users,
  WalletCards,
  Warehouse,
} from 'lucide-react';

export type NavGroup = 'Overview' | 'Sales' | 'Accounting' | 'Purchase' | 'Contracts' | 'Site' | 'Quality' | 'Setup';

const office = (r: Role) => r === 'owner' || r === 'manager' || r === 'accountant';

export interface NavItem {
  label: string;
  path: string;
  allowed: (role: Role) => boolean;
  group: NavGroup;
  icon: LucideIcon;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { label: 'Approvals', path: '/approvals', group: 'Overview', icon: ClipboardCheck, allowed: (r) => r === 'owner' || r === 'manager' || r === 'accountant' },
  { label: 'Analytics', path: '/analytics', group: 'Overview', icon: ChartNoAxesCombined, allowed: (r) => can(r, 'reports.view') },
  { label: 'Documents', path: '/documents', group: 'Overview', icon: FolderOpen, allowed: () => true },
  { label: 'Escalations', path: '/escalations', group: 'Overview', icon: Siren, allowed: office },
  { label: 'Vouchers', path: '/vouchers', group: 'Accounting', icon: ReceiptText, allowed: (r) => can(r, 'vouchers.create') || can(r, 'reports.view') },
  { label: 'Bills', path: '/bills', group: 'Accounting', icon: ReceiptIndianRupee, allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Invoices', path: '/invoices', group: 'Accounting', icon: FileText, allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Indents', path: '/indents', group: 'Purchase', icon: ClipboardList, allowed: (r) => can(r, 'indents.create') || office(r) },
  { label: 'Purchase orders', path: '/purchase-orders', group: 'Purchase', icon: ShoppingCart, allowed: (r) => can(r, 'purchase.manage') },
  { label: 'Deliveries', path: '/deliveries', group: 'Purchase', icon: PackageCheck, allowed: (r) => can(r, 'grn.create') || office(r) },
  { label: 'Site stock', path: '/stock', group: 'Purchase', icon: Boxes, allowed: () => true },
  { label: 'Vendors', path: '/vendors', group: 'Purchase', icon: Store, allowed: office },
  { label: 'Items', path: '/items', group: 'Purchase', icon: Package, allowed: office },
  { label: 'Contractors', path: '/contractors', group: 'Contracts', icon: Handshake, allowed: office },
  { label: 'Work orders', path: '/work-orders', group: 'Contracts', icon: FileSignature, allowed: (r) => office(r) || can(r, 'mb.record') },
  { label: 'Measurements', path: '/measurements', group: 'Contracts', icon: Ruler, allowed: (r) => office(r) || can(r, 'mb.record') },
  { label: 'RA bills', path: '/ra-bills', group: 'Contracts', icon: Calculator, allowed: office },
  { label: 'Labour', path: '/labour', group: 'Site', icon: HardHat, allowed: (r) => can(r, 'attendance.mark') || can(r, 'wages.create') },
  { label: 'Daily reports', path: '/dpr', group: 'Site', icon: NotebookPen, allowed: (r) => office(r) || can(r, 'dpr.create') },
  { label: 'Stock control', path: '/stock-control', group: 'Site', icon: Warehouse, allowed: () => true },
  { label: 'Site assets', path: '/assets', group: 'Site', icon: Drill, allowed: () => true },
  { label: 'Inspections', path: '/quality', group: 'Quality', icon: ClipboardPen, allowed: () => true },
  { label: 'Snags', path: '/snags', group: 'Quality', icon: ListChecks, allowed: () => true },
  { label: 'Handover & DLP', path: '/handover', group: 'Quality', icon: KeyRound, allowed: () => true },
  { label: 'GST', path: '/gst', group: 'Accounting', icon: BadgePercent, allowed: (r) => can(r, 'reports.view') },
  { label: 'Bank reconciliation', path: '/bank-reco', group: 'Accounting', icon: Landmark, allowed: (r) => can(r, 'reports.view') },
  { label: 'Reports', path: '/reports', group: 'Accounting', icon: ChartColumn, allowed: (r) => can(r, 'reports.view') },
  { label: 'Masters', path: '/masters', group: 'Setup', icon: Database, allowed: (r) => can(r, 'masters.write') },
  { label: 'Users', path: '/users', group: 'Setup', icon: Users, allowed: (r) => can(r, 'users.manage') },
  { label: 'Settings', path: '/settings', group: 'Setup', icon: Settings, allowed: (r) => can(r, 'settings.write') },
  // Sales: CRM, quotations, bookings and JV land (office roles; supervisors never see sales).
  { label: 'Leads', path: '/leads', group: 'Sales', icon: Target, allowed: office },
  { label: 'Quotations', path: '/quotations', group: 'Sales', icon: FileSpreadsheet, allowed: office },
  { label: 'Bookings', path: '/bookings', group: 'Sales', icon: ClipboardSignature, allowed: office },
  { label: 'Units', path: '/units', group: 'Sales', icon: Building2, allowed: office },
  { label: 'Receivables', path: '/receivables', group: 'Sales', icon: WalletCards, allowed: office },
  { label: 'Channel partners', path: '/channel-partners', group: 'Sales', icon: Handshake, allowed: office },
  { label: 'JV land', path: '/jv', group: 'Sales', icon: LandPlot, allowed: office },
  { label: 'Rate card', path: '/rate-card', group: 'Setup', icon: Tags, allowed: office },
];

export const visibleNav = (role: Role): NavItem[] => NAV_ITEMS.filter((i) => i.allowed(role));

/** Home for everyone; not part of NAV_ITEMS (it has no role guard). */
export const DASHBOARD_ITEM: NavItem = { label: 'Dashboard', path: '/', group: 'Overview', icon: LayoutDashboard, allowed: () => true };

export const NAV_GROUPS: readonly NavGroup[] = ['Overview', 'Sales', 'Accounting', 'Purchase', 'Contracts', 'Site', 'Quality', 'Setup'];

/** Dashboard plus the role's sections, grouped in sidebar order. */
export function groupedNav(role: Role): { group: NavGroup; items: NavItem[] }[] {
  const items = [DASHBOARD_ITEM, ...visibleNav(role)];
  return NAV_GROUPS.map((group) => ({ group, items: items.filter((i) => i.group === group) })).filter((g) => g.items.length > 0);
}

/** The phone tab bar's first slots per role (the rest go under "More"). */
const MOBILE_PRIORITY: Record<Role, string[]> = {
  owner: ['/', '/approvals', '/vouchers', '/labour'],
  manager: ['/', '/approvals', '/vouchers', '/labour'],
  accountant: ['/', '/vouchers', '/bills', '/invoices'],
  supervisor: ['/', '/labour', '/dpr', '/deliveries'],
};

export function mobileNav(role: Role): { tabs: NavItem[]; more: NavItem[] } {
  const all = [DASHBOARD_ITEM, ...visibleNav(role)];
  const tabs = MOBILE_PRIORITY[role].map((p) => all.find((i) => i.path === p)).filter((i): i is NavItem => !!i).slice(0, 4);
  return { tabs, more: all.filter((i) => !tabs.includes(i)) };
}

/** The nav item a path belongs to ("/vouchers/123" → Vouchers). */
export function navItemFor(pathname: string): NavItem | undefined {
  if (pathname === '/') return DASHBOARD_ITEM;
  return NAV_ITEMS.find((i) => pathname === i.path || pathname.startsWith(`${i.path}/`));
}
