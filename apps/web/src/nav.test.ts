import { describe, expect, it } from 'vitest';
import { visibleNav } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

describe('visibleNav', () => {
  it('shows supervisors their site screens: indents, deliveries, stock and labour', () =>
    expect(labels('supervisor')).toEqual(['Documents', 'Indents', 'Deliveries', 'Site stock', 'Labour']));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(20));
  it('hides Users and Settings from accountants', () => {
    expect(labels('accountant')).toEqual([
      'Approvals', 'Analytics', 'Documents', 'Escalations', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors',
      'Items', 'Labour', 'GST', 'Bank reconciliation', 'Reports', 'Masters',
    ]);
  });
  it('gives managers approvals, purchase, reports and labour', () => {
    expect(labels('manager')).toEqual([
      'Approvals', 'Analytics', 'Documents', 'Escalations', 'Vouchers', 'Bills', 'Invoices', 'Indents', 'Purchase orders', 'Deliveries', 'Site stock', 'Vendors',
      'Items', 'Labour', 'GST', 'Bank reconciliation', 'Reports', 'Masters',
    ]);
  });
});
