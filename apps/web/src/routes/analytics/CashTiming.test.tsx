import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { ANALYTICS } from '../streamd.fixtures';

const server = setupServer(), owner = user('owner');
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

function forecast(projectId: string | null = null) {
  const none = { postedReceiptsPaise: 0, postedPaymentsPaise: 0, estimatedReceiptsPaise: 0, estimatedPaymentsPaise: 0 };
  return {
    ...ANALYTICS, projectId, forecast: {
      ...ANALYTICS.forecast, asOf: ANALYTICS.today, scope: { kind: projectId ? 'project' : 'company', projectId },
      openingPaise: 100000,
      weeks: ANALYTICS.forecast.weeks.map((week, index) => ({
        weekStart: week.weekStart, ...none, receiptsPaise: 0, paymentsPaise: 0, closingPaise: index < 2 ? 100000 : 105105,
        ...(index === 2 ? { receiptsPaise: 7505, paymentsPaise: 2400, postedReceiptsPaise: 5005, estimatedReceiptsPaise: 2500, estimatedPaymentsPaise: 2400 } : {}),
      })),
      later: { ...none, receiptsPaise: 0, paymentsPaise: 34567, postedPaymentsPaise: 34567 },
      upcoming: [
        { kind: 'receipt', source: 'Posted cash receipt', basis: 'posted', ref: 'RV-141', party: 'Example client', due: '2026-12-26', paise: 5005, link: null },
        { kind: 'payment', source: 'Purchase bill', basis: 'estimate', ref: 'PB-142', party: 'Example supplier', due: '2026-12-26', paise: 2400, link: null },
      ],
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/:module/summary', () => new HttpResponse(null, { status: 404 })),
    http.get('/api/analytics', ({ request }) => HttpResponse.json(forecast(new URL(request.url).searchParams.get('projectId')))),
  );
});

it('shows exact posted and estimated amounts by week, closing cash and amounts beyond week twelve', async () => {
  renderApp('/analytics');
  const select = await screen.findByRole('combobox', { name: 'Forecast period' });
  await userEvent.selectOptions(select, '2');
  const detail = within(screen.getByRole('region', { name: 'Cash breakdown' }));
  expect(detail.getByText('₹50.05')).toBeTruthy();
  expect(detail.getByText('₹25.00')).toBeTruthy();
  expect(detail.getByText('₹24.00')).toBeTruthy();
  expect(detail.getByText('₹1,051.05')).toBeTruthy();
  expect(screen.getByText(/Posted for 26 Dec/).closest('li')?.textContent).toContain('₹50.05');
  expect(screen.getByText(/Estimated for 26 Dec/)).toBeTruthy();
  await userEvent.selectOptions(select, 'later');
  expect(detail.getByText('₹345.67')).toBeTruthy();
  expect(detail.queryByText('Closing cash')).toBeNull();
});

it('distinguishes attributed net project movement from the company balance', async () => {
  renderApp('/analytics?projectId=' + PROJECT.id);
  await screen.findByText('Project net cash');
  expect(screen.getByText(/assigned to this project/)).toBeTruthy();
  expect(screen.queryByText('Cash & bank today')).toBeNull();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), '');
  await screen.findByText('Cash & bank today');
  expect(screen.queryByText('Project net cash')).toBeNull();
});

it('does not relabel the previous API company opening as project cash or invent a breakdown', async () => {
  server.use(http.get('/api/analytics', () => HttpResponse.json({ ...ANALYTICS, projectId: PROJECT.id })));
  renderApp('/analytics?projectId=' + PROJECT.id);
  await screen.findByText('Company cash & bank');
  expect(screen.queryByRole('combobox', { name: 'Forecast period' })).toBeNull();
  expect(screen.queryByText('Project net cash')).toBeNull();
});

it('refuses a different project scope and allows an explicit refresh', async () => {
  server.use(http.get('/api/analytics', () => HttpResponse.json(forecast())));
  renderApp('/analytics?projectId=' + PROJECT.id);
  await screen.findByText(/forecast does not match/);
  expect(screen.queryByText('Example supplier')).toBeNull();
  server.use(http.get('/api/analytics', () => HttpResponse.json(forecast(PROJECT.id))));
  await userEvent.click(screen.getByRole('button', { name: 'Retry analytics' }));
  await screen.findByText('Project net cash');
});

it('shows a failed initial read without presenting zero totals', async () => {
  server.use(http.get('/api/analytics', () => HttpResponse.json({ code: 'TEMPORARY', message: 'Forecast unavailable' }, { status: 503 })));
  renderApp('/analytics');
  await screen.findByText('Forecast unavailable');
  expect(screen.queryByText('Money in')).toBeNull();
  expect(screen.getByRole('button', { name: 'Retry analytics' })).toBeTruthy();
});
