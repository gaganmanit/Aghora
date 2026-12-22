import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT } from '../../test-fixtures';
import { renderWithQuery } from '../../test-utils';
import { VoucherForm } from './VoucherForm';

/** Pass 8, 1.1: payment, receipt and contra vouchers carry the cheque or UTR number. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

function capturePost() {
  const posted: { body?: Record<string, unknown> } = {};
  server.use(
    http.post('/api/vouchers', async ({ request }) => {
      posted.body = (await request.json()) as never;
      return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
    }),
  );
  return posted;
}

describe('Cheque / UTR no.', () => {
  it('payment form sends the UTR', async () => {
    const posted = capturePost();
    const onSaved = vi.fn();
    renderWithQuery(<VoucherForm type="payment" onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), ACCOUNTS.bank.id);
    await userEvent.selectOptions(screen.getByLabelText('Party'), PARTIES.vendor.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '50,000');
    await userEvent.type(screen.getByLabelText(/Cheque \/ UTR no\./), ' HDFC0000123 ');
    await userEvent.type(screen.getByLabelText('Narration'), 'Cement supplier');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(posted.body!.instrumentRef).toBe('HDFC0000123');
  });

  it('a blank number is sent as none, and contra has the field too', async () => {
    const posted = capturePost();
    renderWithQuery(<VoucherForm type="contra" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('From (cash or bank)'), ACCOUNTS.cash.id);
    await userEvent.selectOptions(screen.getByLabelText('To (cash or bank)'), ACCOUNTS.bank.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '500');
    expect(screen.getByLabelText(/Cheque \/ UTR no\./)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Narration'), 'Cash deposited');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body!.instrumentRef).toBeNull();
  });

  it('a journal has no cheque or UTR field', async () => {
    renderWithQuery(<VoucherForm type="journal" onSaved={() => {}} />);
    await screen.findByLabelText('Narration');
    expect(screen.queryByLabelText(/Cheque \/ UTR no\./)).toBeNull();
  });
});
