import { describe, expect, it } from 'vitest';
import { visibleNav } from './nav';

const labels = (role: Parameters<typeof visibleNav>[0]) => visibleNav(role).map((i) => i.label);

describe('visibleNav', () => {
  it('shows supervisors only Labour', () => expect(labels('supervisor')).toEqual(['Labour']));
  it('shows the owner everything', () => expect(labels('owner')).toHaveLength(9));
  it('hides Users and Settings from accountants', () => {
    expect(labels('accountant')).toEqual(['Approvals', 'Vouchers', 'Bills', 'Invoices', 'Labour', 'Reports', 'Masters']);
  });
  it('gives managers approvals, reports and labour but no vouchers entry-only items beyond reports access', () => {
    expect(labels('manager')).toEqual(['Approvals', 'Vouchers', 'Bills', 'Invoices', 'Labour', 'Reports', 'Masters']);
  });
});
