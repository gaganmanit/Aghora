import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { BudgetDialog, CashPosition } from './parts';
import type { BudgetRow } from './types';

// Pass 8, 4.7: client money against spend, and a budget filled from the quotation's cost.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const row: BudgetRow = {
  projectId: 'p1', projectCode: 'P001', projectName: 'Fictional villa', status: 'active',
  heads: [{ head: 'material', budgetPaise: 0, actualPaise: 0 }, { head: 'labour', budgetPaise: 0, actualPaise: 0 }],
  budgetPaise: 0, actualPaise: 0, revenuePaise: 0, hasBudget: false, budgetUpdatedAt: null,
  clientReceivedPaise: 100_000_000, paidOutPaise: 125_000_000, cashPositionPaise: -25_000_000, contractValuePaise: 308_500_000, extrasAgreedPaise: 8_500_000,
};
const figure = (label: string) => within(screen.getByRole('group', { name: 'Client money against spend' })).getByText(label).nextElementSibling?.textContent;

describe('client money against spend', () => {
  it('a negative position says we are funding the site', () => {
    render(<CashPosition row={row} />);
    expect(figure('Received from client')).toBe('₹10,00,000');
    expect(figure('Paid out')).toBe('₹12,50,000');
    expect(figure('Cash position')).toBe('We are funding ₹2,50,000');
    expect(screen.getByText('Overheads without a project are not counted.')).toBeTruthy();
  });

  it('a positive position is shown as money in hand', () => {
    render(<CashPosition row={{ ...row, paidOutPaise: 40_000_000, cashPositionPaise: 60_000_000 }} />);
    expect(figure('Cash position')).toBe('₹6,00,000 ahead');
  });

  it('shows nothing for an older server without the figures', () => {
    const { container } = render(<CashPosition row={{ ...row, cashPositionPaise: undefined }} />);
    expect(container.textContent).toBe('');
  });
});

describe('fill budget from the quotation', () => {
  it('fills the heads, and says what to do when the split is not set', async () => {
    setTokens({ accessToken: 't', refreshToken: 'r' });
    let calls = 0;
    const bodies: unknown[] = [];
    server.use(
      http.post('/api/projects/p1/budget/from-quotation', async ({ request }) => {
        bodies.push(await request.json());
        if (++calls === 1) return HttpResponse.json({ code: 'BUDGET_SPLIT_NOT_SET', message: 'Set how the cost splits across the heads in Settings (Budget split) first.' }, { status: 409 });
        return HttpResponse.json({ ...row, hasBudget: true, budgetPaise: 360_000_000, heads: [{ head: 'material', budgetPaise: 198_000_000, actualPaise: 0 }, { head: 'labour', budgetPaise: 54_000_000, actualPaise: 0 }] });
      }),
    );
    renderWithQuery(<BudgetDialog row={row} onClose={() => {}} />);
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Fill budget from the quotation' }));
    expect(await dialog.findByText(/Settings \(Budget split\) first/)).toBeTruthy();
    expectEachMessageOnce(document.body);
    await userEvent.click(dialog.getByRole('button', { name: 'Fill budget from the quotation' }));
    expect(await dialog.findByDisplayValue(/^1980000(\.00)?$/)).toBeTruthy();
    expect(bodies).toEqual([{ replace: false }, { replace: false }]);
  });

  it('asks to replace an existing budget', async () => {
    setTokens({ accessToken: 't', refreshToken: 'r' });
    const bodies: unknown[] = [];
    server.use(
      http.post('/api/projects/p1/budget/from-quotation', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...row, hasBudget: true });
      }),
    );
    renderWithQuery(<BudgetDialog row={{ ...row, hasBudget: true, budgetPaise: 1 }} onClose={() => {}} />);
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: "Replace with the quotation's cost" }));
    expect(bodies).toEqual([{ replace: true }]);
  });
});
