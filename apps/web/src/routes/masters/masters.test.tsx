import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { PartiesTab } from './PartiesTab';
import { PartyForm } from './PartyForm';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  // Pass 11: the party form reads the firm's state, and the parties tab who may download the list.
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
  );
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

  // Pass 13, 1.7 (research D1): a party's messages can go in Hindi; English by default.
  it("sends the party's message language", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/parties', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    wrap(<PartyForm type="labour" onDone={() => {}} />);
    const select = screen.getByLabelText('Messages in') as HTMLSelectElement;
    expect(select.value).toBe('en');
    await userEvent.type(screen.getByLabelText('Name'), 'Fictional Ramu');
    await userEvent.type(screen.getByLabelText(/Daily rate/), '600');
    await userEvent.selectOptions(select, 'hi');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(body).toMatchObject({ type: 'labour', name: 'Fictional Ramu', language: 'hi' }));
  });
});

describe('PartyForm invalid numeric input', () => {
  it('blocks submit when the labour daily rate is not a valid amount', async () => {
    let posted = false;
    server.use(http.post('/api/parties', () => ((posted = true), HttpResponse.json({}, { status: 201 }))));
    wrap(<PartyForm type="labour" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Ramesh');
    await userEvent.type(screen.getByLabelText(/Daily rate/), '500');
    await userEvent.type(screen.getByLabelText(/Daily rate/), 'a');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter a valid amount')).toBeTruthy();
    expect(posted).toBe(false);
  });

  it('blocks submit when the partner profit share is not a valid percentage', async () => {
    let posted = false;
    server.use(http.post('/api/parties', () => ((posted = true), HttpResponse.json({}, { status: 201 }))));
    wrap(<PartyForm type="partner" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Asha');
    await userEvent.type(screen.getByLabelText(/Profit share/), '12');
    await userEvent.type(screen.getByLabelText(/Profit share/), 'a');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter a valid percentage')).toBeTruthy();
    expect(posted).toBe(false);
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

  it('review: making an owed labourer inactive asks first, then sends confirmBalanceDue', async () => {
    const bodies: unknown[] = [];
    const message = 'Ramesh is owed ₹4,500. Pay within two working days of leaving (Code on Wages 2019, section 17(2); CA to confirm).';
    server.use(
      http.get('/api/parties', () =>
        HttpResponse.json([{ id: 'l1', type: 'labour', name: 'Ramesh', gstin: null, pan: null, stateCode: null, phone: null, address: null, bank: null, trade: 'Mason', dailyRatePaise: 80000, profitShareBps: null, active: true }]),
      ),
      http.patch('/api/parties/:id', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if (!body.confirmBalanceDue) return HttpResponse.json({ code: 'LABOUR_BALANCE_DUE', message }, { status: 409 });
        return HttpResponse.json({});
      }),
    );
    wrap(<PartiesTab />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Labour' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(message);
    expect(bodies).toEqual([{ active: false }]);
    await userEvent.click(screen.getByRole('button', { name: 'Make inactive anyway' }));
    await waitFor(() => expect(bodies).toEqual([{ active: false }, { active: false, confirmBalanceDue: true }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
