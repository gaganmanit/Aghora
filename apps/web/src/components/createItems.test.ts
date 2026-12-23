import { describe, expect, it } from 'vitest';
import { createItems } from './Layout';

/** Pass 9, 3.6: what the New menu offers each role. */
const entries = (role: Parameters<typeof createItems>[0]) =>
  createItems(role).flatMap((i) => ('label' in i && 'to' in i ? [{ label: i.label, to: i.to }] : []));

describe('New menu', () => {
  it('supervisor can issue and record cash from New', () => {
    const items = entries('supervisor');
    expect(items).toEqual(
      expect.arrayContaining([
        { label: 'Issue material', to: '/stock/issue' },
        { label: 'Cash spend', to: '/site-cash/new' },
        { label: 'Delivery without an order', to: '/deliveries/without-order' },
      ]),
    );
    expect(items.map((i) => i.label)).not.toContain('Payment voucher');
  });

  it('the accountant gets none of the site entries', () => {
    const labels = entries('accountant').map((i) => i.label);
    for (const l of ['Issue material', 'Cash spend', 'Delivery without an order']) expect(labels).not.toContain(l);
  });

  it('the owner and the manager get all three', () => {
    for (const role of ['owner', 'manager'] as const) {
      expect(entries(role).map((i) => i.label)).toEqual(expect.arrayContaining(['Issue material', 'Cash spend', 'Delivery without an order']));
    }
  });
});
