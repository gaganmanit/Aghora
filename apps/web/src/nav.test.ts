import { describe, expect, it } from 'vitest';
import { visibleNav } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

const OFFICE = [
  'Approvals', 'Analytics', 'Documents', 'Escalations', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors', 'Items',
  'Contractors', 'Work orders', 'Measurements', 'RA bills', 'Labour', 'Daily reports', 'Stock control', 'Site assets',
  'Inspections', 'Snags', 'Handover & DLP', 'GST', 'Bank reconciliation', 'Reports', 'Masters',
  'Leads', 'Quotations', 'Bookings', 'Units', 'Receivables', 'Channel partners', 'JV land', 'Rate card',
];

describe('visibleNav', () => {
  it('shows supervisors their site screens', () =>
    expect(labels('supervisor')).toEqual([
      'Documents', 'Indents', 'Deliveries', 'Site stock', 'Work orders', 'Measurements', 'Labour', 'Daily reports', 'Stock control', 'Site assets', 'Inspections', 'Snags', 'Handover & DLP',
    ]));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(OFFICE.length + 2));
  it('hides Users and Settings from accountants', () => expect(labels('accountant')).toEqual(OFFICE));
  it('gives managers the office sections', () => expect(labels('manager')).toEqual(OFFICE));
});
