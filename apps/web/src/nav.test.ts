import { describe, expect, it } from 'vitest';
import { visibleNav } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

describe('visibleNav', () => {
  it('shows supervisors their site screens: indents, deliveries, stock, measurements, labour and daily reports', () =>
    expect(labels('supervisor')).toEqual(['Indents', 'Deliveries', 'Site stock', 'Work orders', 'Measurements', 'Labour', 'Daily reports']));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(20));
  it('hides Users and Settings from accountants', () => {
    expect(labels('accountant')).toEqual([
      'Approvals', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors', 'Items',
      'Contractors', 'Work orders', 'Measurements', 'RA bills', 'Labour', 'Daily reports', 'Reports', 'Masters',
    ]);
  });
  it('gives managers approvals, purchase, reports and labour', () => {
    expect(labels('manager')).toEqual([
      'Approvals', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors', 'Items',
      'Contractors', 'Work orders', 'Measurements', 'RA bills', 'Labour', 'Daily reports', 'Reports', 'Masters',
    ]);
  });
});
