import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CostOutlook } from './parts';
import type { BudgetRow } from './types';

const base: BudgetRow = {
  projectId: 'p', projectCode: 'P001', projectName: 'Fictional villa', status: 'active', heads: [], budgetPaise: 0, actualPaise: 40_000_000, revenuePaise: 0, hasBudget: false, budgetUpdatedAt: null,
  committedMaterialPaise: 2_280_000, committedSubcontractPaise: 3_600_000, projectedCostPaise: 45_880_000, contractValuePaise: 300_000_000, expectedMarginPaise: 254_120_000,
};
const figure = (label: string) => within(screen.getByRole('group', { name: 'Cost outlook' })).getByText(label).nextElementSibling?.textContent;

describe('Cost outlook', () => {
  it('shows actual, committed, expected cost, contract value and expected margin', () => {
    render(<CostOutlook row={base} />);
    expect(figure('Actual')).toBe('₹4,00,000');
    expect(figure('Committed')).toBe('₹58,800');
    expect(figure('Expected cost')).toBe('₹4,58,800');
    expect(figure('Contract value')).toBe('₹30,00,000');
    expect(figure('Expected margin')).toBe('₹25,41,200');
  });

  it('says there is no booking instead of a margin', () => {
    render(<CostOutlook row={{ ...base, contractValuePaise: null, expectedMarginPaise: null }} />);
    expect(figure('Contract value')).toBe('No booking yet');
    expect(figure('Expected margin')).toBe('Not known');
  });

  it('shows nothing for an older server without the figures', () => {
    const { container } = render(<CostOutlook row={{ ...base, projectedCostPaise: undefined }} />);
    expect(container.textContent).toBe('');
  });
});
