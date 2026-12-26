import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderWithQuery } from '../../test-utils';
import { QuotationChangesCard } from './QuotationChanges';

// Pass 7, 2.4: each version after the first says what changed from the one before.
it('shows what changed from v1', () => {
  renderWithQuery(<QuotationChangesCard data={{
    against: { id: '00000000-0000-4000-8000-000000000001', version: 1 },
    changes: [
      { field: 'tiers.smart.ratePaise', label: 'Smart rate', from: '₹2,200 per sq ft', to: '₹2,100 per sq ft' },
      { field: 'extras.Boundary wall', label: 'Extra added', from: null, to: 'Boundary wall, 120 rft' },
    ],
  }} />);
  const card = screen.getByRole('region', { name: 'What changed from v1' });
  expect(within(card).getByRole('heading', { name: 'What changed from v1' })).toBeTruthy();
  const items = within(card).getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[0]!.textContent).toBe('Smart rate₹2,200 per sq ft → ₹2,100 per sq ft');
  expect(items[1]!.textContent).toBe('Extra addedBoundary wall, 120 rft');
});

it('shows no card for a first version', () => {
  const { container } = renderWithQuery(<QuotationChangesCard data={{ against: null, changes: [] }} />);
  expect(container.textContent).toBe('');
});
