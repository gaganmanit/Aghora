import { ERROR_MESSAGES, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { ClientTdsData, ClientTdsLine } from './ClientTdsPage';

// Pass 10, 2.4: "TDS deducted from us", checked against Form 168.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const line = (id: string, section: string | null, amountPaise: number, extra: Partial<ClientTdsLine> = {}): ClientTdsLine => ({
  journalLineId: id,
  entryNo: `RV/26-27/0000${id.slice(-1)}`,
  date: '2026-12-20',
  quarter: '2026-Q3',
  amountPaise,
  narration: 'Receipt',
  voucherId: `00000000-0000-4000-8000-00000000010${id.slice(-1)}`,
  voucherNo: `RV/26-27/0000${id.slice(-1)}`,
  bookingId: null,
  bookingNo: 'BK/26-27/0001',
  section,
  seen: null,
  unmatchedPaise: amountPaise,
  ...extra,
});
const SHARE = 'Dear Verma Developers (fictional), please send the TDS certificate (Form 16A, may now be Form 131 under the Income-tax Act 2025; CA to confirm) for ₹10,000 deducted in Oct to Dec 2026 (Q3). – Aghora Buildcon';
let data: ClientTdsData;
let seenBody: unknown = null;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  seenBody = null;
  data = {
    fy: '26-27',
    from: '2026-04-01',
    to: '2027-03-31',
    note: `Form 168 (earlier 26AS). ${TDS_SECTION_393_NOTE}.`,
    openingPaise: 0,
    deductors: [
      {
        partyId: 'p1',
        name: 'Verma Developers (fictional)',
        pan: 'AAACV1234K',
        phone: '9826000072',
        deductedPaise: 1_000_000,
        seenPaise: 0,
        unmatchedPaise: 1_000_000,
        quarters: [{ quarter: '2026-Q3', label: 'Oct to Dec 2026 (Q3)', deductedPaise: 1_000_000, seenPaise: 0, unmatchedPaise: 1_000_000, shareText: SHARE, lines: [line('l1', '194C', 500_000), line('l2', '194-IA', 500_000)] }],
      },
      {
        partyId: null,
        name: 'No deductor named',
        pan: null,
        phone: null,
        deductedPaise: 120_000,
        seenPaise: 0,
        unmatchedPaise: 120_000,
        quarters: [{ quarter: '2026-Q3', label: 'Oct to Dec 2026 (Q3)', deductedPaise: 120_000, seenPaise: 0, unmatchedPaise: 120_000, shareText: null, lines: [line('l3', null, 120_000, { voucherId: null, voucherNo: null, bookingNo: null })] }],
      },
    ],
    totalPaise: 1_120_000,
    ledgerPaise: 1_120_000,
  };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/client-tds', () => HttpResponse.json(data)),
    http.post('/api/client-tds/:id/seen', async ({ request }) => {
      seenBody = await request.json();
      return HttpResponse.json({ code: 'SEEN_MORE_THAN_DEDUCTED', message: ERROR_MESSAGES.SEEN_MORE_THAN_DEDUCTED }, { status: 422 });
    }),
  );
});

it('every section shows the 393 note', async () => {
  renderApp('/receivables/client-tds');
  expect(await screen.findByRole('heading', { name: 'TDS deducted from us' })).toBeTruthy();
  expect(screen.getAllByText(`Form 168 (earlier 26AS). ${TDS_SECTION_393_NOTE}.`).length).toBeGreaterThan(0);
  const client = await screen.findByRole('region', { name: 'Verma Developers (fictional)' });
  expect(within(client).getByText('PAN AAACV1234K')).toBeTruthy();
  for (const section of ['194C', '194-IA']) {
    const cell = within(client).getAllByText((text) => text.startsWith(section) && text.includes(TDS_SECTION_393_NOTE));
    expect(cell.length).toBeGreaterThan(0);
  }
  const none = screen.getByRole('region', { name: 'No deductor named' });
  expect(within(none).getAllByText(`No section named (${TDS_SECTION_393_NOTE})`).length).toBeGreaterThan(0);
  const ask = within(client).getByRole('link', { name: 'Ask for the certificate' });
  expect(ask.getAttribute('href')).toBe(`https://wa.me/919826000072?text=${encodeURIComponent(SHARE)}`);
  expect(within(none).queryByRole('link', { name: 'Ask for the certificate' })).toBeNull();
  expect(screen.getByText('List total ₹11,200.00, equal to the 1180 balance')).toBeTruthy();
});

it('seen more than deducted shows its message once', async () => {
  const { container } = renderApp('/receivables/client-tds');
  const client = await screen.findByRole('region', { name: 'Verma Developers (fictional)' });
  await userEvent.click(within(client).getAllByRole('button', { name: 'Seen' })[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Seen in Form 168?' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await within(dialog).findByText(ERROR_MESSAGES.SEEN_MORE_THAN_DEDUCTED)).toBeTruthy();
  expect(seenBody).toMatchObject({ seenPaise: 500_000, note: null });
  expectEachMessageOnce(container);
});

it('a manager reads it without the mark button', async () => {
  server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
  renderApp('/receivables/client-tds');
  const client = await screen.findByRole('region', { name: 'Verma Developers (fictional)' });
  expect(within(client).queryByRole('button', { name: 'Seen' })).toBeNull();
});
