import { RERA_BEFORE_NOTE, RERA_YEAR_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { ReraYear } from './ReraYear';

// Pass 10, 2.6: the RERA account for the financial year, for the CA.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ID = '00000000-0000-4000-8000-000000000061';
const YEAR: ReraYear = {
  fy: '26-27',
  from: '2026-04-01',
  to: '2027-03-31',
  projectCode: 'GV-12',
  projectName: 'Green Valley Phase 12 (fictional)',
  reraNo: 'P-BPL-26-0012',
  accountName: 'Fictional RERA account',
  accountCode: '1126',
  accountFrom: '2026-06-01',
  countedFrom: '2026-06-01',
  openingPaise: 0,
  collectedPaise: 100_000_000,
  requiredPaise: 70_000_000,
  depositedPaise: 70_000_000,
  withdrawals: [{ date: '2026-11-10', voucherNo: 'CV/26-27/00003', narration: 'Fictional withdrawal on the certificates', paise: 15_000_000 }],
  withdrawnPaise: 15_000_000,
  closingPaise: 55_000_000,
  beforeDesignationPaise: 20_000_000,
  ledgerPaise: 75_000_000,
  note: RERA_YEAR_NOTE,
  beforeNote: RERA_BEFORE_NOTE,
};
let asked: string | null = null;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  asked = null;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/projects/${ID}/rera-year`, ({ request }) => {
      asked = new URL(request.url).searchParams.get('fy');
      return HttpResponse.json(YEAR);
    }),
  );
});

it('closing, before designation and each withdrawal for the CA', async () => {
  const { container } = renderApp(`/projects/${ID}/rera-year?fy=26-27`);
  const doc = await screen.findByRole('article', { name: 'RERA account for the year' });
  expect(asked).toBe('26-27');
  expect(within(doc).getByRole('heading', { name: 'RERA account: FY 2026-27' })).toBeTruthy();
  const account = within(doc).getByRole('table', { name: 'Account' });
  expect(within(account).getByText('Closing balance on 31 Mar 2027 (counted)')).toBeTruthy();
  expect(within(account).getByText('₹5,50,000.00')).toBeTruthy();
  expect(within(account).getByText(`Before designation on 1 Jun 2026 (${RERA_BEFORE_NOTE})`)).toBeTruthy();
  expect(within(account).getByText('₹7,50,000.00')).toBeTruthy();
  const out = within(doc).getByRole('table', { name: 'Withdrawals' });
  expect(within(out).getByText('CV/26-27/00003')).toBeTruthy();
  expect(within(doc).getByText(RERA_YEAR_NOTE)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Download CSV' })).toBeTruthy();
  expectEachMessageOnce(container);
});
