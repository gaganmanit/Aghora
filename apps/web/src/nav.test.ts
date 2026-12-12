import { describe, expect, it } from 'vitest';
import { visibleNav } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

describe('visibleNav', () => {
  it('shows supervisors their site screens: indents, deliveries, stock and labour', () =>
    expect(labels('supervisor')).toEqual(['Indents', 'Deliveries', 'Site stock', 'Labour']));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(23));
  it('hides Users and Settings from accountants', () => {
    expect(labels('accountant')).toEqual([
      'Approvals', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors', 'Items', 'Labour', 'Reports', 'Masters',
      'Leads', 'Quotations', 'Bookings', 'Units', 'Receivables', 'Channel partners', 'JV land', 'Rate card',
    ]);
  });
  it('gives managers approvals, purchase, reports and labour', () => {
    expect(labels('manager')).toEqual([
      'Approvals', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors', 'Items', 'Labour', 'Reports', 'Masters',
      'Leads', 'Quotations', 'Bookings', 'Units', 'Receivables', 'Channel partners', 'JV land', 'Rate card',
    ]);
  });
});
