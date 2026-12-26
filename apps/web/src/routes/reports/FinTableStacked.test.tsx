import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectEachMessageOnce } from '../../test-utils';
import { FinTable } from './panels';

/** Pass 10, 1.10: report tables read as a list on a phone. */
const phone = (matches: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query.includes('max-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
afterEach(() => {
  vi.unstubAllGlobals();
});

const table = (
  <FinTable
    label="Expenses"
    minWidth="min-w-[760px]"
    cols={[{ label: 'Head' }, { label: 'Code' }, { label: 'Amount', numeric: true }, { label: '' }]}
    rows={[
      { key: 'g', kind: 'group', cells: ['Direct expenses'] },
      { key: 'm', cells: ['Materials', '5100', '₹1,20,000', <a href="/x">Open</a>] },
      { key: 't', kind: 'total', cells: ['Total', '', '₹1,20,000', ''] },
    ]}
  />
);

describe('FinTable on a phone', () => {
  it('phone list puts name and amount first', () => {
    phone(true);
    const { container } = render(table);
    const list = screen.getByRole('list', { name: 'Expenses' });
    const items = within(list).getAllByRole('listitem');
    const materials = items.find((i) => i.textContent?.startsWith('Materials'))!;
    expect(materials.textContent).toMatch(/^Materials₹1,20,000/);
    expect(within(materials).getByText('Code: 5100')).toBeTruthy();
    expect(within(list).getByText('Direct expenses')).toBeTruthy();
    expect(items.at(-1)!.textContent).toMatch(/^Total₹1,20,000$/);
    expectEachMessageOnce(container);
  });

  it('no fixed width on a phone', () => {
    phone(false);
    render(table);
    const t = screen.getByRole('table', { name: 'Expenses' });
    expect(t.className).toContain('sm:min-w-[760px]');
    expect(t.className.split(/\s+/)).not.toContain('min-w-[760px]');
    expect(t.parentElement!.className).toContain('hidden sm:block');
    expect(screen.queryByRole('list', { name: 'Expenses' })).toBeNull();
  });
});
