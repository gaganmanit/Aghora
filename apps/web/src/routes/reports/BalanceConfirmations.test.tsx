import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 10, 1.8: balance confirmations as on 31 March. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const TEXT = 'Dear Shree Traders, as per our books on 31 Mar 2027 we owe you ₹45,000 (retention held ₹0). Please confirm, or send your statement. – Aghora Buildcon';
const REPORT = {
  asOf: '2027-03-31',
  rows: [
    { partyId: PARTIES.vendor.id, name: 'Shree Traders', type: 'vendor', phone: '98765 43210', balancePaise: 4_500_000, retentionPaise: 0, state: 'pending', confirmation: null },
    { partyId: PARTIES.contractor.id, name: 'Ram Civil Works', type: 'contractor', phone: null, balancePaise: 2_000_000, retentionPaise: 100_000, state: 'changed_since', confirmation: { id: 'c1', status: 'confirmed', balancePaise: 1_500_000, retentionPaise: 100_000, replyDocumentId: 'd1', note: null, recordedAt: '2027-04-02T05:00:00Z' } },
    { partyId: PARTIES.client.id, name: 'Acme Homes', type: 'client', phone: null, balancePaise: 9_800_000, retentionPaise: 0, state: 'differs', confirmation: { id: 'c2', status: 'differs', balancePaise: 9_800_000, retentionPaise: 0, replyDocumentId: null, note: 'Says ₹2,000 less', recordedAt: '2027-04-02T05:00:00Z' } },
  ],
  controls: {
    ledgers: [{ code: '2110', name: 'Sundry Creditors', balancePaise: 6_500_000 }],
    payable: { rowsPaise: 6_500_000, ledgerPaise: 6_500_000 },
    receivable: { rowsPaise: 9_800_000, ledgerPaise: 10_000_000 },
  },
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/reports/balance-confirmations', ({ request }) => {
      expect(new URL(request.url).searchParams.get('asOf')).toBe('2027-03-31');
      return HttpResponse.json(REPORT);
    }),
    http.get('/api/reports/balance-confirmations/share-text', ({ request }) => {
      expect(new URL(request.url).searchParams.get('partyId')).toBe(PARTIES.vendor.id);
      return HttpResponse.json({ phone: '98765 43210', text: TEXT });
    }),
  );
});

describe('balance confirmations', () => {
  it("share opens WhatsApp with the party's number", async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { container } = renderApp('/reports?tab=balance-confirmations&asOf=2027-03-31');
    const table = await screen.findByRole('table', { name: 'Balance confirmations' });
    expect(within(table).getByText('Changed since the reply')).toBeTruthy();
    expect(screen.getByText(/Clients' rows differ from 1130 less 2160 by ₹2,000.00/)).toBeTruthy();
    await userEvent.click(within(table).getByRole('button', { name: 'Share with Shree Traders on WhatsApp' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(`https://wa.me/919876543210?text=${encodeURIComponent(TEXT)}`, '_blank', 'noopener'));
    expectEachMessageOnce(container);
  });

  it('records a reply that differs, with a note', async () => {
    let posted: unknown;
    server.use(
      http.get('/api/dms/documents', () => HttpResponse.json([])),
      http.post('/api/balance-confirmations', async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 'c3' }, { status: 201 });
      }),
    );
    renderApp('/reports?tab=balance-confirmations&asOf=2027-03-31');
    const table = await screen.findByRole('table', { name: 'Balance confirmations' });
    await userEvent.click(within(table).getByRole('button', { name: 'Record the reply from Shree Traders' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reply from Shree Traders' });
    await userEvent.click(within(dialog).getByLabelText('Their figure differs'));
    await userEvent.type(within(dialog).getByLabelText('What differs'), 'Their ledger shows ₹2,500 more');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save reply' }));
    await waitFor(() => expect(posted).toEqual({ partyId: PARTIES.vendor.id, asOf: '2027-03-31', status: 'differs', note: 'Their ledger shows ₹2,500 more' }));
  });
});
