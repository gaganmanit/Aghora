import { beforeEach, describe, expect, it } from 'vitest';
import { DASHBOARD_ITEM, NAV_GROUPS, NAV_ITEMS, NAV_OPEN_KEY, groupItems, groupedNav, isGroupOpen, mobileNav, navItemFor, readOpenGroups, visibleNav, writeOpenGroup, type NavGroup } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

const OFFICE = [
  'Approvals', 'Analytics', 'Documents',
  'Leads', 'Quotations', 'Agreements', 'Bookings', 'Works jobs', 'Units', 'Receivables', 'Cheques', 'Channel partners', 'JV land',
  'Vouchers', 'Bills', 'Invoices', 'Reports',
  'GST', 'Bank reconciliation', 'Escalations',
  'Indents', 'Purchase orders', 'Deliveries', 'Vendors', 'Items',
  'Site stock', 'Stock control', 'Site assets',
  'Contractors', 'Work orders', 'Measurements', 'RA bills',
  'Daily reports', 'Labour', 'Site cash', 'Jobs',
  'Inspections', 'Snags', 'Handover & DLP',
  'Masters', 'Rate card', 'Opening balances', 'Trade rates',
];

describe('visibleNav', () => {
  it('shows supervisors their site screens', () =>
    expect(labels('supervisor')).toEqual([
      'Documents', 'Indents', 'Deliveries', 'Site stock', 'Stock control', 'Site assets', 'Work orders', 'Measurements', 'Daily reports', 'Labour', 'Site cash', 'Jobs', 'Inspections', 'Snags', 'Handover & DLP',
    ]));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(OFFICE.length + 3));
  // Pass 11, 4.9: the audit log is for the owner and the accountant.
  it('hides Users and Settings from accountants', () => expect(labels('accountant')).toEqual([...OFFICE, 'Audit log']));
  it('gives managers the office sections', () => expect(labels('manager')).toEqual(OFFICE));
});

describe('navigation structure', () => {
  it('lists every path, label and icon once', () => {
    const items = [DASHBOARD_ITEM, ...NAV_ITEMS];
    expect(new Set(items.map((i) => i.path)).size).toBe(items.length);
    expect(new Set(items.map((i) => i.label)).size).toBe(items.length);
    expect(new Set(items.map((i) => i.icon)).size).toBe(items.length);
  });
  it('keeps each section together in sidebar order', () => {
    const order = NAV_ITEMS.map((i) => NAV_GROUPS.indexOf(i.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(groupedNav('owner').map((g) => g.group)).toEqual(NAV_GROUPS);
  });
  it('puts everything outside the phone tabs under More, grouped', () => {
    for (const role of ['owner', 'manager', 'accountant', 'supervisor'] as const) {
      const { tabs, more } = mobileNav(role);
      expect(tabs).toHaveLength(4);
      expect([...tabs, ...more].map((i) => i.path).sort()).toEqual([DASHBOARD_ITEM, ...visibleNav(role)].map((i) => i.path).sort());
      expect(groupItems(more).flatMap((g) => g.items)).toHaveLength(more.length);
    }
  });
});

describe('phone tabs', () => {
  // Pass 9, 3.6: the supervisor's fourth tab is Site cash; Deliveries moves under More.
  it('supervisor tabs', () => expect(mobileNav('supervisor').tabs.map((i) => i.path)).toEqual(['/', '/labour', '/dpr', '/site-cash']));
  // Pass 10, 4.9 (research U1): Reports takes Vouchers' place for the owner only.
  it('owner tabs', () => expect(mobileNav('owner').tabs.map((i) => i.path)).toEqual(['/', '/approvals', '/reports', '/labour']));
  it('manager tabs unchanged', () => {
    expect(mobileNav('manager').tabs.map((i) => i.path)).toEqual(['/', '/approvals', '/vouchers', '/labour']);
    expect(mobileNav('accountant').tabs.map((i) => i.path)).toEqual(['/', '/vouchers', '/bills', '/invoices']);
  });
});

// Pass 11, 4.11 (research U2): the sidebar's groups fold.
describe('folding groups', () => {
  beforeEach(() => localStorage.clear());
  it('groups start folded except Overview and the current one', () => {
    const open = (g: NavGroup) => isGroupOpen(g, navItemFor('/vouchers/123')?.group, readOpenGroups());
    expect(NAV_GROUPS.filter(open)).toEqual(['Overview', 'Accounting']);
    expect(NAV_GROUPS.filter((g) => isGroupOpen(g, navItemFor('/')?.group, readOpenGroups()))).toEqual(['Overview']);
  });
  it('an opened group is remembered', () => {
    writeOpenGroup('Purchase', true);
    writeOpenGroup('Overview', false);
    expect(JSON.parse(localStorage.getItem(NAV_OPEN_KEY)!)).toEqual({ Purchase: true, Overview: false });
    const stored = readOpenGroups();
    expect(NAV_GROUPS.filter((g) => isGroupOpen(g, 'Site', stored))).toEqual(['Purchase', 'Site']);
    // A broken value is ignored.
    localStorage.setItem(NAV_OPEN_KEY, 'not json');
    expect(readOpenGroups()).toEqual({});
  });
});
