import { can, type Role } from '@aghora/shared';
import type { LucideIcon } from 'lucide-react';
import {
  BadgePercent,
  Banknote,
  Boxes,
  BrickWall,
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
  ScrollText,
  FileText,
  FolderOpen,
  History,
  HandCoins,
  Handshake,
  Hammer,
  HardHat,
  KeyRound,
  LandPlot,
  Landmark,
  LayoutDashboard,
  ListChecks,
  NotebookPen,
  Package,
  PackageCheck,
  PaintRoller,
  ReceiptIndianRupee,
  ReceiptText,
  Ruler,
  Scale,
  Settings,
  ShoppingCart,
  Siren,
  Store,
  Tags,
  Target,
  Users,
  Wallet,
  WalletCards,
  Warehouse,
} from 'lucide-react';

export type NavGroup = 'Overview' | 'Sales' | 'Accounting' | 'Compliance' | 'Purchase' | 'Stores' | 'Contracts' | 'Site' | 'Quality' | 'Setup';

const office = (r: Role) => r === 'owner' || r === 'manager' || r === 'accountant';

export interface NavItem {
  label: string;
  path: string;
  allowed: (role: Role) => boolean;
  group: NavGroup;
  icon: LucideIcon;
}

export const NAV_ITEMS: readonly NavItem[] = [
  // Overview: cross-module screens.
  { label: 'Approvals', path: '/approvals', group: 'Overview', icon: ClipboardCheck, allowed: (r) => r === 'owner' || r === 'manager' || r === 'accountant' },
  { label: 'Analytics', path: '/analytics', group: 'Overview', icon: ChartNoAxesCombined, allowed: (r) => can(r, 'reports.view') },
  { label: 'Documents', path: '/documents', group: 'Overview', icon: FolderOpen, allowed: () => true },
  // Sales: CRM, quotations, bookings and JV land (office roles; supervisors never see sales).
  { label: 'Leads', path: '/leads', group: 'Sales', icon: Target, allowed: office },
  { label: 'Quotations', path: '/quotations', group: 'Sales', icon: FileSpreadsheet, allowed: office },
  { label: 'Agreements', path: '/agreements', group: 'Sales', icon: ScrollText, allowed: office },
  { label: 'Bookings', path: '/bookings', group: 'Sales', icon: ClipboardSignature, allowed: office },
  // Pass 12, 4.10: the trade works jobs by status (4.8).
  { label: 'Works jobs', path: '/works-jobs', group: 'Sales', icon: BrickWall, allowed: office },
  { label: 'Units', path: '/units', group: 'Sales', icon: Building2, allowed: office },
  { label: 'Receivables', path: '/receivables', group: 'Sales', icon: WalletCards, allowed: office },
  // Pass 13, 2.5: client cheques from in hand to cleared or returned.
  { label: 'Cheques', path: '/cheques', group: 'Sales', icon: Banknote, allowed: office },
  { label: 'Channel partners', path: '/channel-partners', group: 'Sales', icon: HandCoins, allowed: office },
  { label: 'JV land', path: '/jv', group: 'Sales', icon: LandPlot, allowed: office },
  // Accounting: the books.
  { label: 'Vouchers', path: '/vouchers', group: 'Accounting', icon: ReceiptText, allowed: (r) => can(r, 'vouchers.create') || can(r, 'reports.view') },
  { label: 'Bills', path: '/bills', group: 'Accounting', icon: ReceiptIndianRupee, allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Invoices', path: '/invoices', group: 'Accounting', icon: FileText, allowed: (r) => can(r, 'bills.create') || can(r, 'reports.view') },
  { label: 'Reports', path: '/reports', group: 'Accounting', icon: ChartColumn, allowed: (r) => can(r, 'reports.view') },
  // Compliance: statutory and control work.
  { label: 'GST', path: '/gst', group: 'Compliance', icon: BadgePercent, allowed: (r) => can(r, 'reports.view') },
  { label: 'Bank reconciliation', path: '/bank-reco', group: 'Compliance', icon: Landmark, allowed: (r) => can(r, 'reports.view') },
  { label: 'Escalations', path: '/escalations', group: 'Compliance', icon: Siren, allowed: office },
  // Purchase: buying.
  { label: 'Indents', path: '/indents', group: 'Purchase', icon: ClipboardList, allowed: (r) => can(r, 'indents.create') || office(r) },
  { label: 'Purchase orders', path: '/purchase-orders', group: 'Purchase', icon: ShoppingCart, allowed: (r) => can(r, 'purchase.manage') },
  { label: 'Deliveries', path: '/deliveries', group: 'Purchase', icon: PackageCheck, allowed: (r) => can(r, 'grn.create') || office(r) },
  { label: 'Vendors', path: '/vendors', group: 'Purchase', icon: Store, allowed: office },
  { label: 'Items', path: '/items', group: 'Purchase', icon: Package, allowed: office },
  // Stores: what is on site.
  { label: 'Site stock', path: '/stock', group: 'Stores', icon: Boxes, allowed: () => true },
  { label: 'Stock control', path: '/stock-control', group: 'Stores', icon: Warehouse, allowed: () => true },
  { label: 'Site assets', path: '/assets', group: 'Stores', icon: Drill, allowed: () => true },
  // Contracts: contractor work and billing.
  { label: 'Contractors', path: '/contractors', group: 'Contracts', icon: Handshake, allowed: office },
  { label: 'Work orders', path: '/work-orders', group: 'Contracts', icon: FileSignature, allowed: (r) => office(r) || can(r, 'mb.record') },
  { label: 'Measurements', path: '/measurements', group: 'Contracts', icon: Ruler, allowed: (r) => office(r) || can(r, 'mb.record') },
  { label: 'RA bills', path: '/ra-bills', group: 'Contracts', icon: Calculator, allowed: office },
  // Site: the day on site.
  { label: 'Daily reports', path: '/dpr', group: 'Site', icon: NotebookPen, allowed: (r) => office(r) || can(r, 'dpr.create') },
  { label: 'Labour', path: '/labour', group: 'Site', icon: HardHat, allowed: (r) => can(r, 'attendance.mark') || can(r, 'wages.create') },
  // Pass 8, 3.7: spends and kharchi from the site imprest.
  { label: 'Site cash', path: '/site-cash', group: 'Site', icon: Wallet, allowed: (r) => office(r) || can(r, 'site_cash.record') },
  // Pass 12, 1.6: trade works jobs, what each includes, with no money (every role; under More on a phone).
  { label: 'Jobs', path: '/jobs', group: 'Site', icon: PaintRoller, allowed: () => true },
  // Quality: inspections through handover.
  { label: 'Inspections', path: '/quality', group: 'Quality', icon: ClipboardPen, allowed: () => true },
  { label: 'Snags', path: '/snags', group: 'Quality', icon: ListChecks, allowed: () => true },
  { label: 'Handover & DLP', path: '/handover', group: 'Quality', icon: KeyRound, allowed: () => true },
  // Setup.
  { label: 'Masters', path: '/masters', group: 'Setup', icon: Database, allowed: (r) => can(r, 'masters.write') },
  { label: 'Rate card', path: '/rate-card', group: 'Setup', icon: Tags, allowed: office },
  { label: 'Users', path: '/users', group: 'Setup', icon: Users, allowed: (r) => can(r, 'users.manage') },
  { label: 'Settings', path: '/settings', group: 'Setup', icon: Settings, allowed: (r) => can(r, 'settings.write') },
  // Pass 11, 1.1: balances on the day the books start (the owner and the accountant edit; the manager reads).
  { label: 'Opening balances', path: '/opening-balances', group: 'Setup', icon: Scale, allowed: office },
  // Pass 11, 2b.1: our cost and selling rate per trade, for trade-wise quotations.
  { label: 'Trade rates', path: '/trade-rates', group: 'Setup', icon: Hammer, allowed: office },
  // Pass 11, 4.9: who changed what (the owner and the accountant only).
  { label: 'Audit log', path: '/audit', group: 'Setup', icon: History, allowed: (r) => r === 'owner' || r === 'accountant' },
];

export const visibleNav = (role: Role): NavItem[] => NAV_ITEMS.filter((i) => i.allowed(role));

/** Home for everyone; not part of NAV_ITEMS (it has no role guard). */
export const DASHBOARD_ITEM: NavItem = { label: 'Dashboard', path: '/', group: 'Overview', icon: LayoutDashboard, allowed: () => true };

export const NAV_GROUPS: readonly NavGroup[] = ['Overview', 'Sales', 'Accounting', 'Compliance', 'Purchase', 'Stores', 'Contracts', 'Site', 'Quality', 'Setup'];

/** Items split by section, in sidebar order; empty sections dropped. */
export function groupItems(items: readonly NavItem[]): { group: NavGroup; items: NavItem[] }[] {
  return NAV_GROUPS.map((group) => ({ group, items: items.filter((i) => i.group === group) })).filter((g) => g.items.length > 0);
}

/** Dashboard plus the role's sections, grouped in sidebar order. */
export function groupedNav(role: Role): { group: NavGroup; items: NavItem[] }[] {
  return groupItems([DASHBOARD_ITEM, ...visibleNav(role)]);
}

/** The phone tab bar's first slots per role (the rest go under "More"). */
const MOBILE_PRIORITY: Record<Role, string[]> = {
  // Pass 10, 4.9 (research U1): the owner approves from Approvals and reads money in Reports.
  owner: ['/', '/approvals', '/reports', '/labour'],
  manager: ['/', '/approvals', '/vouchers', '/labour'],
  accountant: ['/', '/vouchers', '/bills', '/invoices'],
  // Pass 9, 3.6: Site cash on a tab; Deliveries is under More and New.
  supervisor: ['/', '/labour', '/dpr', '/site-cash'],
};

export function mobileNav(role: Role): { tabs: NavItem[]; more: NavItem[] } {
  const all = [DASHBOARD_ITEM, ...visibleNav(role)];
  const tabs = MOBILE_PRIORITY[role].map((p) => all.find((i) => i.path === p)).filter((i): i is NavItem => !!i).slice(0, 4);
  return { tabs, more: all.filter((i) => !tabs.includes(i)) };
}

/** The nav item a path belongs to ("/vouchers/123" → Vouchers). */
export function navItemFor(pathname: string): NavItem | undefined {
  if (pathname === '/') return DASHBOARD_ITEM;
  if (/^\/quotations\/[^/]+\/agreement\/?$/.test(pathname)) return NAV_ITEMS.find(i => i.path === '/agreements');
  return NAV_ITEMS.find((i) => pathname === i.path || pathname.startsWith(`${i.path}/`));
}

/**
 * Pass 11, 4.11 (research U2): the sidebar's groups fold. Overview and the current page's group start
 * open; the user's own opening and closing is kept in this browser. The current page's group is always
 * open, so its link shows. The phone's tabs and More are unchanged.
 */
export const NAV_OPEN_KEY = 'aghora.nav.open';
export type OpenGroups = Partial<Record<NavGroup, boolean>>;

export function readOpenGroups(): OpenGroups {
  try {
    const raw = localStorage.getItem(NAV_OPEN_KEY);
    const v: unknown = raw ? JSON.parse(raw) : {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([k, b]) => (NAV_GROUPS as readonly string[]).includes(k) && typeof b === 'boolean')) as OpenGroups;
  } catch {
    return {};
  }
}

export function writeOpenGroup(group: NavGroup, open: boolean): OpenGroups {
  const next = { ...readOpenGroups(), [group]: open };
  try {
    localStorage.setItem(NAV_OPEN_KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full store: the choice lasts until the page reloads.
  }
  return next;
}

export function isGroupOpen(group: NavGroup, current: NavGroup | undefined, stored: OpenGroups): boolean {
  if (group === current) return true;
  return stored[group] ?? group === 'Overview';
}
