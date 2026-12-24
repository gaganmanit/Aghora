import { GST_PORTAL_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';

/** Pass 10, 1.3: the credit carried in, the closing credit and the portal's figure beside it. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const heads = (cgst: number, sgst = cgst, igst = 0) => ({ cgst, sgst, igst });
const summary = {
  ...GST_SUMMARY,
  period: '2026-12',
  openingCreditPaise: 18_000_000,
  portalCredit: { ...heads(8_500_000, 9_000_000), enteredAt: '2027-01-12T05:00:00Z' },
  portalDifference: heads(-500_000, 0),
  books: { ...GST_SUMMARY.books, openingCredit: heads(9_000_000), carryForward: heads(9_000_000), netPayable: heads(2_000_000) },
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/summary', () => HttpResponse.json(summary)),
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [] })),
    http.get('/api/gst/holds', () => HttpResponse.json([])),
    http.get('/api/compliance/filings', () => HttpResponse.json([])),
  );
});

describe('GST credit carried', () => {
  it('shows the credit carried in and the portal difference, and takes the portal figure', async () => {
    let put: unknown;
    server.use(
      http.put('/api/gst/portal-credit/2026-12', async ({ request }) => {
        put = await request.json();
        return HttpResponse.json({ period: '2026-12', ...(put as object) });
      }),
    );
    const { container } = renderApp('/gst?period=2026-12');
    const panel = await screen.findByRole('region', { name: 'GST credit' });
    expect(within(panel).getByText('Credit carried in')).toBeTruthy();
    expect(within(panel).getByText('Closing credit')).toBeTruthy();
    expect(within(panel).getByText('Portal credit balance')).toBeTruthy();
    expect(within(panel).getByText(/Portal less books: CGST -₹5,000.00/)).toBeTruthy();
    expect(within(panel).getAllByText(GST_PORTAL_NOTE)).toHaveLength(1);
    await userEvent.click(within(panel).getByRole('button', { name: 'Enter portal figure' }));
    await userEvent.clear(within(panel).getByLabelText('Portal CGST'));
    await userEvent.type(within(panel).getByLabelText('Portal CGST'), '90000');
    await userEvent.clear(within(panel).getByLabelText('Portal SGST'));
    await userEvent.type(within(panel).getByLabelText('Portal SGST'), '90000');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save portal figure' }));
    await waitFor(() => expect(put).toEqual({ cgstPaise: 9_000_000, sgstPaise: 9_000_000, igstPaise: 0 }));
    expectEachMessageOnce(container);
  });

  it('a manager sees the figures but cannot enter them', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
    renderApp('/gst?period=2026-12');
    const panel = await screen.findByRole('region', { name: 'GST credit' });
    expect(within(panel).getByText('Portal credit balance')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Enter portal figure' })).toBeNull();
  });
});
