import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES, PARTNERS_CA_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const anil = { ...PARTIES.vendor, id: '00000000-0000-4000-8000-0000000000a1', type: 'partner' as const, name: 'Anil Sharma', profitShareBps: 5000 };
const sunil = { ...PARTIES.vendor, id: '00000000-0000-4000-8000-0000000000a2', type: 'partner' as const, name: 'Sunil Verma', profitShareBps: 5000 };

const working = {
  fy: '26-27',
  from: '2026-04-01',
  to: '2027-03-31',
  profitBeforePartnersPaise: 112_000_000,
  interestBps: 1200,
  partners: [anil, sunil].map((p) => ({
    partyId: p.id,
    name: p.name,
    shareBps: 5000,
    weightedCapitalPaise: 50_000_000,
    interestPaise: 6_000_000,
    deedRemunerationPaise: 45_000_000,
    remunerationPaise: 39_000_000,
    sharePaise: 11_000_000,
  })),
  bookProfitPaise: 100_000_000,
  remunerationLimitPaise: 78_000_000,
  remunerationDeedPaise: 90_000_000,
  remunerationBookedPaise: 78_000_000,
  remainderPaise: 22_000_000,
  notes: [PARTNERS_CA_NOTE, 'The deed remuneration is above the 40(b) limit, so each partner is booked a cut amount in proportion.'],
};

function setup(role: 'owner' | 'accountant', journal: unknown = null) {
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
  const posted: unknown[] = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json([...Object.values(PARTIES), anil, sunil])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/reports/partners-year-end', () => HttpResponse.json({ fy: '26-27', interestBps: 1200, journal })),
    http.post('/api/reports/partners-year-end/preview', async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json(working);
    }),
  );
  return posted;
}

beforeEach(() => localStorage.clear());

async function workOut() {
  const u = userEvent.setup();
  renderApp('/reports?tab=partners&fy=26-27');
  const table = await screen.findByRole('table', { name: 'Remuneration as the deed allows' });
  for (const name of ['Anil Sharma', 'Sunil Verma']) {
    const input = await within(table).findByRole('textbox', { name: `Deed remuneration for ${name}` });
    await u.type(input, '450000');
    fireEvent.blur(input);
  }
  await u.click(screen.getByRole('button', { name: 'Work out' }));
  return u;
}

describe("Partners' year-end", () => {
  it('shows the booked remuneration with the deed amount beside it, marked CA to confirm', async () => {
    const posted = setup('owner');
    await workOut();
    const result = await screen.findByRole('table', { name: "Partners' year-end working" });
    const anilRow = within(result).getByRole('row', { name: /Anil Sharma/ });
    expect(within(anilRow).getByText('₹3,90,000.00')).toBeTruthy();
    expect(within(anilRow).getByText(/Deed ₹4,50,000\.00/)).toBeTruthy();
    expect(within(anilRow).getAllByText('CA to confirm').length).toBeGreaterThan(0);
    expect(within(anilRow).getByText('₹1,10,000.00')).toBeTruthy();
    expect(screen.getByText(PARTNERS_CA_NOTE)).toBeTruthy();
    expect(screen.getByText('12% a year')).toBeTruthy();
    expect(posted[0]).toEqual({ fy: '26-27', remuneration: [{ partyId: anil.id, deedPaise: 45_000_000 }, { partyId: sunil.id, deedPaise: 45_000_000 }] });
    expectEachMessageOnce(document.body);
  });

  it('the owner makes the journal once; a second time explains it is already made', async () => {
    setup('owner');
    let made = 0;
    server.use(
      http.post('/api/reports/partners-year-end/journal', () => {
        made += 1;
        return made === 1
          ? HttpResponse.json({ id: 'v-1', type: 'journal', status: 'draft', lines: [] }, { status: 201 })
          : HttpResponse.json({ code: 'YEAR_END_EXISTS', message: ERROR_MESSAGES.YEAR_END_EXISTS }, { status: 409 });
      }),
    );
    const u = await workOut();
    await u.click(await screen.findByRole('button', { name: 'Make the journal' }));
    await waitFor(() => expect(made).toBe(1));
    await u.click(await screen.findByRole('button', { name: 'Make the journal' }));
    expect(await screen.findByText(ERROR_MESSAGES.YEAR_END_EXISTS)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('shows the journal already made and offers no second one', async () => {
    setup('owner', { voucherId: 'v-9', status: 'submitted', docNo: null, createdAt: '2026-12-20T10:00:00Z' });
    renderApp('/reports?tab=partners&fy=26-27');
    const link = await screen.findByRole('link', { name: /Open the journal/ });
    expect(link.getAttribute('href')).toBe('/vouchers/v-9');
    expect(screen.queryByRole('button', { name: 'Make the journal' })).toBeNull();
  });

  it('an accountant previews but does not make the journal', async () => {
    setup('accountant');
    await workOut();
    await screen.findByRole('table', { name: "Partners' year-end working" });
    expect(screen.queryByRole('button', { name: 'Make the journal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change rate' })).toBeNull();
  });
});
