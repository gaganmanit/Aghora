import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce } from '../../test-utils';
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

const DUP = 'Shree Cement already has this GSTIN or PAN. Check it is not the same party before you create another.';

describe('PartyForm MSME fields', () => {
  it('sends the MSME type and the Udyam number uppercased', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post('/api/parties', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 'p1', name: 'Shree Traders' }, { status: 201 });
      }),
    );
    wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Traders');
    await userEvent.selectOptions(screen.getByLabelText('MSME type'), 'micro');
    await userEvent.type(screen.getByLabelText('Udyam number'), 'udyam-mp-12-1234567');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(body).toMatchObject({ msmeType: 'micro', udyamNo: 'UDYAM-MP-12-1234567' }));
  });

  it('refuses a badly formed Udyam number', async () => {
    let posted = false;
    server.use(http.post('/api/parties', () => ((posted = true), HttpResponse.json({}, { status: 201 }))));
    wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Traders');
    await userEvent.type(screen.getByLabelText('Udyam number'), 'UDYAM-MP-1-123');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Udyam number looks like UDYAM-MP-12-0012345')).toBeTruthy();
    expect(posted).toBe(false);
  });

  it('does not offer MSME fields for a client', () => {
    wrap(<PartyForm type="client" onDone={() => {}} />);
    expect(screen.queryByLabelText('MSME type')).toBeNull();
  });
});

describe('PartyForm possible duplicate', () => {
  it('warns once and creates the party anyway when asked', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post('/api/parties', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if (!body.confirmDuplicate)
          return HttpResponse.json({ code: 'PARTY_POSSIBLE_DUPLICATE', message: DUP, details: { matches: [{ id: 'v1', name: 'Shree Cement', gstin: '23ABCDE1234F1Z5', pan: null }] } }, { status: 409 });
        return HttpResponse.json({ id: 'p2', name: 'Shree Cement Depot' }, { status: 201 });
      }),
    );
    let done = false;
    wrap(<PartyForm type="vendor" onDone={() => (done = true)} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Cement Depot');
    await userEvent.type(screen.getByLabelText('GSTIN'), '23ABCDE1234F1Z5');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    const dialog = await screen.findByRole('dialog', { name: 'This may be a party you already have' });
    expect(within(dialog).getByText(DUP)).toBeTruthy();
    expectEachMessageOnce(document.body);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create anyway' }));
    await waitFor(() => expect(done).toBe(true));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ name: 'Shree Cement Depot', confirmDuplicate: true });
  });

  it('goes back to the form without creating it', async () => {
    let posts = 0;
    server.use(
      http.post('/api/parties', () => {
        posts += 1;
        return HttpResponse.json({ code: 'PARTY_POSSIBLE_DUPLICATE', message: DUP, details: { matches: [] } }, { status: 409 });
      }),
    );
    wrap(<PartyForm type="vendor" onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Shree Cement Depot');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(DUP)).toBeNull();
    expect(posts).toBe(1);
  });
});
