import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { BillForm } from './BillForm';
import type { BillDetail } from './types';

/** Pass 10, 1.1: a late supplier bill in a locked month is posted on the first open day. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');

function bill(): BillDetail {
  return {
    id: newId(), partyId: PARTIES.contractor.id, partyName: PARTIES.contractor.name, billNo: 'RCW/301', billDate: '2026-12-20', postingDate: '2027-01-01', fy: '26-27',
    projectId: PROJECT.id, placeOfSupply: '23', interState: false, tdsSection: null, tdsBps: 0, notes: null,
    taxablePaise: 5_000_000, cgstPaise: 450_000, sgstPaise: 450_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 5_900_000, tdsPaise: 0, payablePaise: 5_900_000,
    status: 'submitted', docNo: null, journalEntryId: null, createdBy: accountant.id, createdByName: 'Asha', createdByRole: 'accountant',
    createdAt: '2027-01-05T04:00:00Z', updatedAt: '2027-01-05T04:00:00Z',
    lines: [{ lineNo: 1, description: 'Shuttering material', hsnSac: '4418', accountId: ACCOUNTS.materials.id, projectId: null, qty: '1.000', unit: 'lot', ratePaise: 5_000_000, gstBps: 1800, itcEligible: true, taxablePaise: 5_000_000, cgstPaise: 450_000, sgstPaise: 450_000, igstPaise: 0 }],
    attachments: [], history: [],
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/purchase-orders', () => HttpResponse.json([])),
    http.get('/api/purchase-bills/open-grns', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    // December 2026 is locked.
    http.get('/api/periods/first-open', ({ request }) => {
      const date = new URL(request.url).searchParams.get('date')!;
      return HttpResponse.json({ date: date.startsWith('2026-12') ? '2027-01-01' : date });
    }),
  );
});

describe('posting date on a bill', () => {
  it('locked month offers the first open day', async () => {
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/purchase-bills', async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...bill(), id: newId() }, { status: 201 });
      }),
    );
    const { container } = renderWithQuery(<BillForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Supplier'), PARTIES.contractor.id);
    await userEvent.type(screen.getByLabelText('Bill number'), 'RCW/301');
    const date = screen.getByLabelText('Bill date');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-20');
    expect(await screen.findByText('Bill date 20 Dec 2026 · posted 1 Jan 2027')).toBeTruthy();
    expect((screen.getByLabelText('Posting date') as HTMLInputElement).value).toBe('2027-01-01');
    expect(screen.getByText(/December 2026 is locked/)).toBeTruthy();
    expect(screen.getByText(/CA to confirm which month/)).toBeTruthy();
    // Review M-6: within one financial year there is no year note.
    expect(screen.queryByText(/and posts in/)).toBeNull();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Project' }), PROJECT.id);
    await userEvent.type(screen.getByLabelText('Line 1 description'), 'Shuttering material');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.materials.id);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '1');
    await userEvent.type(screen.getByLabelText('Line 1 unit'), 'lot');
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '50000');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted).toBeDefined());
    expect(posted).toMatchObject({ billDate: '2026-12-20', postingDate: '2027-01-01' });
    expectEachMessageOnce(container);
  });

  it('an open month needs no posting date', async () => {
    renderWithQuery(<BillForm onSaved={vi.fn()} />);
    const date = await screen.findByLabelText('Bill date');
    await userEvent.clear(date);
    await userEvent.type(date, '2027-01-02');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText('Posting date')).toBeNull();
  });

  it('both dates show on the bill', async () => {
    const b = bill();
    server.use(http.get(`/api/purchase-bills/${b.id}`, () => HttpResponse.json(b)));
    const { container } = renderApp(`/bills/${b.id}`);
    expect(await screen.findByRole('heading', { name: 'Purchase bill RCW/301' })).toBeTruthy();
    expect(screen.getAllByText('Bill date 20 Dec 2026 · posted 1 Jan 2027').length).toBeGreaterThan(0);
    expect(screen.getByText(/CA to confirm which month the input tax and TDS fall in/)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('review M-6: a bill dated in one financial year and posted in the next says so', async () => {
    server.use(
      http.get('/api/periods/first-open', ({ request }) => {
        const date = new URL(request.url).searchParams.get('date')!;
        return HttpResponse.json({ date: date.startsWith('2026-03') ? '2026-04-01' : date });
      }),
    );
    renderWithQuery(<BillForm onSaved={vi.fn()} />);
    const date = await screen.findByLabelText('Bill date');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-03-28');
    expect(await screen.findByText('This bill is dated in 25-26 and posts in 26-27. CA to confirm.')).toBeTruthy();
  });

  it('review M-6: the bill page says when the year changes', async () => {
    const b = { ...bill(), billDate: '2026-03-28', postingDate: '2026-04-01', fy: '25-26' };
    server.use(http.get(`/api/purchase-bills/${b.id}`, () => HttpResponse.json(b)));
    renderApp(`/bills/${b.id}`);
    expect(await screen.findByText(/This bill is dated in 25-26 and posts in 26-27\. CA to confirm\./)).toBeTruthy();
  });

  it('review C-1: a bill dated before the opening posts on the start day, and says why', async () => {
    server.use(
      http.get('/api/periods/first-open', ({ request }) => {
        const date = new URL(request.url).searchParams.get('date')!;
        return HttpResponse.json(date < '2026-12-01' ? { date: '2026-12-01', reason: 'opening', openingAsOf: '2026-12-01' } : { date, reason: null, openingAsOf: '2026-12-01' });
      }),
    );
    const { container } = renderWithQuery(<BillForm onSaved={vi.fn()} />);
    const date = await screen.findByLabelText('Bill date');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-11-05');
    expect(await screen.findByText('Bill date 5 Nov 2026 · posted 1 Dec 2026')).toBeTruthy();
    expect((screen.getByLabelText('Posting date') as HTMLInputElement).value).toBe('2026-12-01');
    expect(screen.getByText(/The books start on 1 Dec 2026, so this bill posts on that day\./)).toBeTruthy();
    expect(screen.queryByText(/is locked/)).toBeNull();
    expectEachMessageOnce(container);
  });

  it("re-review nit: when the opening's own month is locked, the note gives the real start day", async () => {
    server.use(
      http.get('/api/periods/first-open', ({ request }) => {
        const date = new URL(request.url).searchParams.get('date')!;
        return HttpResponse.json(date < '2027-01-01' ? { date: '2027-01-01', reason: 'opening', openingAsOf: '2026-12-01' } : { date, reason: null, openingAsOf: '2026-12-01' });
      }),
    );
    const { container } = renderWithQuery(<BillForm onSaved={vi.fn()} />);
    const date = await screen.findByLabelText('Bill date');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-11-05');
    expect(await screen.findByText('Bill date 5 Nov 2026 · posted 1 Jan 2027')).toBeTruthy();
    expect(screen.getByText(/The books start on 1 Dec 2026, but that month is locked, so this bill posts on 1 Jan 2027\./)).toBeTruthy();
    expect(screen.queryByText(/The books start on 1 Jan 2027/)).toBeNull();
    expectEachMessageOnce(container);
  });
});
