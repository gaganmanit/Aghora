import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce } from '../../test-utils';
import { PartyForm } from './PartyForm';

// Pass 8, 4.2: the labour form takes a skill and warns, never blocks, below the minimum.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/settings', () =>
      HttpResponse.json([{ key: 'labour.min_daily_wage', value: { asFrom: '2026-10-01', unskilled: 40_000, semi_skilled: 45_000, skilled: 50_000, highly_skilled: null } }])),
  );
});
const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

it('warns below the minimum for the skill and still saves', async () => {
  let body: Record<string, unknown> = {};
  server.use(
    http.post('/api/parties', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: 'p1', name: 'Fictional mason' }, { status: 201 });
    }),
  );
  const { container } = wrap(<PartyForm type="labour" onDone={() => {}} />);
  await userEvent.type(screen.getByLabelText('Name'), 'Fictional mason');
  await userEvent.type(screen.getByLabelText(/Daily rate/), '450');
  expect(screen.queryByText(/Below the minimum/)).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText(/Skill/), 'skilled');
  expect(await screen.findByText('Below the minimum for skilled (₹500)')).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(body).toMatchObject({ skill: 'skilled', dailyRatePaise: 45_000 }));
});

it('no warning without a skill', async () => {
  wrap(<PartyForm type="labour" onDone={() => {}} />);
  await userEvent.type(screen.getByLabelText(/Daily rate/), '300');
  expect(screen.queryByText(/Below the minimum/)).toBeNull();
});
