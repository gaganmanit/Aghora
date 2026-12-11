import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PartiesTab } from './PartiesTab';
import { PartyForm } from './PartyForm';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('PartyForm', () => {
  it('shows the schema GSTIN error and does not submit', async () => {
    let posted = false;
    server.use(http.post('/api/parties', () => ((posted = true), HttpResponse.json({}, { status: 201 }))));
    wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Traders');
    await userEvent.type(screen.getByLabelText('GSTIN'), '27ABC');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Invalid GSTIN')).toBeTruthy();
    expect(posted).toBe(false);
  });

  it('sends a valid party with the GSTIN uppercased and state derived', async () => {
    let body: unknown;
    server.use(
      http.post('/api/parties', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Traders');
    await userEvent.type(screen.getByLabelText('GSTIN'), '27abcde1234f1z5');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(body).toMatchObject({ type: 'vendor', name: 'Shree Traders', gstin: '27ABCDE1234F1Z5', stateCode: '27' }));
  });
});

describe('PartiesTab', () => {
  it('deactivates a party with PATCH {active:false}', async () => {
    let patch: { url: string; body: unknown } | undefined;
    server.use(
      http.get('/api/parties', () =>
        HttpResponse.json([{ id: 'p1', type: 'client', name: 'Acme', gstin: null, pan: null, stateCode: null, phone: null, address: null, bank: null, trade: null, dailyRatePaise: null, profitShareBps: null, active: true }]),
      ),
      http.patch('/api/parties/:id', async ({ request, params }) => {
        patch = { url: String(params.id), body: await request.json() };
        return HttpResponse.json({});
      }),
    );
    wrap(<PartiesTab />);
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(patch).toEqual({ url: 'p1', body: { active: false } }));
  });
});
