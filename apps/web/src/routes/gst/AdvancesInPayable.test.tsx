import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';
import { GST_ADVANCES_NOTE } from './PayablePanel';

/** Pass 10, 1.4: tax on advances in the month's payable, and receipts still to be marked. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const summary = {
  ...GST_SUMMARY,
  period: '2026-12',
  payable: { invoicesPaise: 3_600_000, advancesReceivedPaise: 900_000, advancesAdjustedPaise: 360_000, liabilityPaise: 4_140_000, creditUsedPaise: 900_000, cashPaise: 3_240_000 },
  unmarkedReceipts: [{ voucherId: newId(), docNo: 'RV/26-27/00012', date: '2026-12-03', partyId: newId(), partyName: 'Mrs A. Sharma', amountPaise: 5_900_000 }],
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
    http.get('/api/gst/advances', () => HttpResponse.json([])),
  );
});

describe('GST payable', () => {
  it('the lines add up to the cash, and unmarked receipts open the Advances tab', async () => {
    const { container } = renderApp('/gst?period=2026-12');
    const panel = await screen.findByRole('region', { name: 'GST payable' });
    const value = (label: string) => within(panel).getByText(label).nextElementSibling!.textContent;
    expect(value('Tax on invoices')).toBe('₹36,000.00');
    expect(value('Tax on advances received')).toBe('₹9,000.00');
    expect(value('Tax on advances set off')).toBe('-₹3,600.00');
    expect(value('Liability')).toBe('₹41,400.00');
    expect(value('Cash to pay')).toBe('₹32,400.00');
    expect(within(panel).getByText(/1 client receipt this month not marked/)).toBeTruthy();
    expect(within(panel).getAllByText(GST_ADVANCES_NOTE)).toHaveLength(1);
    await userEvent.click(within(panel).getByRole('button', { name: 'Mark as advance or not' }));
    expect((await screen.findByRole('tab', { name: /Advances/ })).getAttribute('aria-selected')).toBe('true');
    expectEachMessageOnce(container);
  });
});
