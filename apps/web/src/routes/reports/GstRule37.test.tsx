import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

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
  );
});

const empty = { rows: [], totals: { cgst: 0, sgst: 0, igst: 0 } };
const note = 'CA to confirm the month' as const;

describe('GST summary: Rule 37 and debit-note lines', () => {
  it('shows each credit line with CA to confirm the month, and the bills behind Rule 37', async () => {
    server.use(
      http.get('/api/reports/gst-summary', () =>
        HttpResponse.json({
          month: '2026-11', output: empty, input: { rows: [], totals: { cgst: -36_000, sgst: 0, igst: 0 } }, utilisation: [],
          netPayable: { cgst: 36_000, sgst: 0, igst: 0 }, carryForward: { cgst: 0, sgst: 0, igst: 0 },
          itcLines: [
            { key: 'rule37_reverse', label: 'ITC to reverse: bills unpaid after 180 days (Rule 37)', paise: 900_000, note },
            { key: 'rule37_take_back', label: 'ITC you may take back', paise: 0, note },
            { key: 'debit_note_reversal', label: 'ITC reversed by debit notes', paise: 36_000, note, heads: { cgst: 36_000, sgst: 0, igst: 0 } },
          ],
          rule37: {
            month: '2026-11',
            reverse: [{ billId: 'b-1', billNo: 'PS-180', partyName: 'Pune Steel', billDate: '2026-06-01', day180: '2026-11-28', totalPaise: 11_800_000, openPaise: 5_900_000, itcPaise: 1_800_000, reversePaise: 900_000 }],
            takeBack: [],
          },
        }),
      ),
    );
    renderApp('/reports?tab=gst&month=2026-11');
    const region = await screen.findByRole('region', { name: 'Credit to reverse or take back' });
    const lines = within(region).getByRole('table', { name: 'Credit to reverse or take back' });
    expect(within(lines).getByRole('row', { name: /ITC to reverse: bills unpaid after 180 days \(Rule 37\).*₹9,000\.00/ })).toBeTruthy();
    expect(within(lines).getByRole('row', { name: /ITC reversed by debit notes.*₹360\.00/ })).toBeTruthy();
    expect(within(lines).getAllByText('CA to confirm the month')).toHaveLength(3);
    const bills = within(region).getByRole('table', { name: 'Bills unpaid after 180 days' });
    const link = within(bills).getByRole('link', { name: 'PS-180' });
    expect(link.getAttribute('href')).toBe('/bills/b-1');
    expect(within(bills).getByText('28 Nov 2026')).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('a month with nothing to reverse shows no section', async () => {
    server.use(
      http.get('/api/reports/gst-summary', () =>
        HttpResponse.json({
          month: '2026-10', output: empty, input: empty, utilisation: [],
          netPayable: { cgst: 0, sgst: 0, igst: 0 }, carryForward: { cgst: 0, sgst: 0, igst: 0 },
          itcLines: [
            { key: 'rule37_reverse', label: 'ITC to reverse: bills unpaid after 180 days (Rule 37)', paise: 0, note },
            { key: 'rule37_take_back', label: 'ITC you may take back', paise: 0, note },
            { key: 'debit_note_reversal', label: 'ITC reversed by debit notes', paise: 0, note },
          ],
          rule37: { month: '2026-10', reverse: [], takeBack: [] },
        }),
      ),
    );
    renderApp('/reports?tab=gst&month=2026-10');
    await screen.findByRole('region', { name: 'Net payable' });
    expect(screen.queryByRole('region', { name: 'Credit to reverse or take back' })).toBeNull();
  });
});
