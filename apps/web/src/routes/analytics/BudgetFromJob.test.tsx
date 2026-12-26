import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { BudgetDialog } from './parts';
import type { BudgetRow } from './types';

/** Pass 12, 4.6: a works job's budget from its lines; a line with no cost rate is named. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const row: BudgetRow = {
  projectId: 'p1', projectCode: 'JOB-0001', projectName: 'Fictional repaint', status: 'active',
  heads: [{ head: 'material', budgetPaise: 0, actualPaise: 0 }, { head: 'labour', budgetPaise: 0, actualPaise: 0 }],
  budgetPaise: 0, actualPaise: 0, revenuePaise: 0, hasBudget: false, budgetUpdatedAt: null,
};

it('the lines left out of the budget are named', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.post('/api/projects/p1/budget/from-quotation', () =>
      HttpResponse.json({ ...row, hasBudget: true, budgetPaise: 2_000_000, heads: [{ head: 'material', budgetPaise: 1_100_000, actualPaise: 0 }, { head: 'labour', budgetPaise: 900_000, actualPaise: 0 }], notInBudget: [{ lineNo: 3, description: 'Skirting' }] }),
    ),
  );
  renderWithQuery(<BudgetDialog row={row} onClose={() => {}} />);
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/cost rate of a works job's lines/)).toBeTruthy();
  await userEvent.click(dialog.getByRole('button', { name: 'Fill budget from the quotation' }));
  expect(await dialog.findByText('Not in the budget: line 3, Skirting (no cost rate)')).toBeTruthy();
  expectEachMessageOnce(document.body);
});
