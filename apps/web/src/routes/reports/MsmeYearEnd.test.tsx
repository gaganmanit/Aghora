import { MSME_YEAR_END_NOTE } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 10, 1.9: micro and small supplier dues as on 31 March. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bill = { billId: 'b1', billNo: 'SC/101', billDate: '2027-02-18', partyId: 'p1', partyName: 'Shree Cement', msmeType: 'micro', udyamNo: 'UDYAM-MP-23-0012345', creditDays: 30, outstandingPaise: 5_000_000, dueDate: '2027-03-20', daysLeft: 19, status: 'Due' };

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
    http.get('/api/reports/msme-dues', ({ request }) =>
      new URL(request.url).searchParams.get('asOf') === 'year-end'
        ? HttpResponse.json({ today: '2027-03-01', yearEnd: '2027-03-31', note: MSME_YEAR_END_NOTE, bills: [{ ...bill, label: 'Pay before 31 March' }], totalPaise: 5_000_000 })
        : HttpResponse.json({ today: '2027-03-01', note: 'Section 43B(h) covers micro and small suppliers. CA to confirm.', bills: [bill], mediumSuppliers: [] }),
    ),
  );
});

describe('small supplier dues as on 31 March', () => {
  it('the switch shows what to pay before the year end', async () => {
    const { container } = renderApp('/reports?tab=msme');
    await screen.findByRole('table', { name: 'Small supplier dues' });
    await userEvent.click(screen.getByRole('switch', { name: 'As on 31 March' }));
    const table = await screen.findByRole('table', { name: 'Small supplier dues as on 31 March' });
    expect(within(table).getByText('Pay before 31 March')).toBeTruthy();
    expect(screen.getAllByText(MSME_YEAR_END_NOTE)).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'As on 31 March' }).getAttribute('aria-checked')).toBe('true');
    expectEachMessageOnce(container);
  });
});
