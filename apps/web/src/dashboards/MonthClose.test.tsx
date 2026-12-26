import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import type { MonthCloseRead } from './MonthClose';

// Pass 8, 4.8: design 8 "Month close" (docs/research/dashboards/pass-08.md).
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const read = (over: Partial<MonthCloseRead> = {}): MonthCloseRead => ({
  month: '2026-11',
  today: '2026-12-23',
  hasPostings: true,
  locked: null,
  canLock: true,
  checks: [
    { id: 'open_documents', area: 'Entries', title: 'Documents not posted', state: 'open', count: 2, detail: '2 documents dated in Nov 2026 not posted', link: '/approvals' },
    { id: 'attendance', area: 'Entries', title: 'Attendance not on a wage sheet', state: 'clear', count: 0, detail: 'All attendance is on a wage sheet', link: '/labour/wage-sheets' },
    { id: 'bank_lines', area: 'Bank', title: 'Statement lines matched', state: 'open', count: 14, detail: 'HDFC: 14 lines unmatched, statement ends 29 Nov 2026', link: '/bank-reco' },
    { id: 'bank_balance', area: 'Bank', title: 'Books agree with the statement', state: 'clear', count: 0, detail: 'Books agree with the statement on 30 Nov 2026', link: '/bank-reco' },
    { id: 'goods_not_billed', area: 'Purchases', title: 'Goods received, not billed', state: 'info', detail: 'Goods received, not billed: ₹3,20,000', link: '/reports?tab=ledger' },
    { id: 'gstr2b', area: 'GST', title: 'GSTR-2B matched', state: 'open', detail: 'GSTR-2B not imported', link: '/gst?period=2026-11' },
    { id: 'retention', area: 'GST/TDS', title: 'Retention tagged to project and contractor', state: 'clear', count: 0, detail: 'Retention without a contractor: none', link: '/reports?tab=retention' },
  ],
  checksClear: 3,
  checksTotal: 6,
  openDocuments: {
    count: 2,
    rows: [
      { docType: 'purchase_bill', label: 'Purchase bill', id: 'b1', date: '2026-11-28', status: 'submitted', amountPaise: 84_000_00, narration: 'Fictional cement supplier', link: '/bills/b1' },
      { docType: 'voucher', label: 'Voucher', id: 'v1', date: '2026-11-29', status: 'draft', amountPaise: 12_000_00, narration: 'Fictional site advance', link: '/vouchers/v1' },
    ],
  },
  bank: [{ accountId: 'a1', name: 'HDFC', unmatched: 14, statementEnds: '2026-11-29', differencePaise: 0 }],
  taxDates: [
    { kind: 'tds_deposit', label: 'TDS deposit for Nov 2026', period: '2026-11', dueOn: '2026-12-07', amountPaise: 41_200_00, state: 'overdue', text: '₹41,200 overdue since 7 Dec 2026', note: 'CA to confirm: Income-tax Act 2025 section 393 mapping', filed: null },
    { kind: 'gstr1', label: 'GSTR-1 for Nov 2026', period: '2026-11', dueOn: '2026-12-11', amountPaise: null, state: 'date_passed', text: 'Date passed, check the portal', note: null, filed: null },
    { kind: 'gstr3b', label: 'GSTR-3B for Nov 2026', period: '2026-11', dueOn: '2026-12-20', amountPaise: 1_18_000_00, state: 'date_passed', text: 'Date passed, check the portal', note: null, filed: null },
  ],
  msme: { late: 3, latePaise: 2_40_000_00, dueSoon: 2 },
  otherUnlocked: [{ month: '2026-10', openDocuments: 2 }],
  ...over,
});

let me: SessionUser, body: MonthCloseRead | null, status: number, locks: string[];
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  body = read();
  status = 200;
  locks = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: 'month-close', companyDefault: 'classic', effective: 'month-close' })),
    http.get('/api/dashboard/month-close', ({ request }) => {
      if (status !== 200) return HttpResponse.json({ code: 'FORBIDDEN', message: 'You do not have permission to do this' }, { status });
      const month = new URL(request.url).searchParams.get('month');
      return HttpResponse.json(month && body ? { ...body, month } : body);
    }),
    http.post('/api/periods/:month/lock', ({ params }) => {
      locks.push(params.month as string);
      body = read({ locked: { lockedAt: '2026-12-23T05:00:00.000Z', lockedByName: me.name } });
      return HttpResponse.json({ month: params.month, lockedAt: '2026-12-23T05:00:00.000Z', lockedBy: me.id });
    }),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});

describe('Month close', () => {
  it('the owner sees what holds the month, GSTR-3B only as "check the portal", and confirms a lock that lists the open documents', async () => {
    me = user('owner');
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Month close' })).toBeTruthy();
    expect(await screen.findByText('Checks clear 3 of 6')).toBeTruthy();
    const checks = within(screen.getByRole('region', { name: 'Checks for Nov 2026' }));
    expect(checks.getByRole('link', { name: /2 documents dated in Nov 2026 not posted/ }).getAttribute('href')).toBe('/approvals');
    expect(checks.getByText('GSTR-2B not imported')).toBeTruthy();
    expect(checks.getByText(/Goods received, not billed/).closest('li')?.textContent).toMatch(/For information/);
    const taxes = within(screen.getByRole('region', { name: 'Tax dates' }));
    expect(within(taxes.getByRole('listitem', { name: 'GSTR-3B for Nov 2026' })).getByText('Date passed, check the portal')).toBeTruthy();
    expect(taxes.queryByText(/Filed/)).toBeNull();
    expect(taxes.getByText('CA to confirm: Income-tax Act 2025 section 393 mapping')).toBeTruthy();
    expect(taxes.getByText('GST filing monthly or quarterly as set in Settings. CA to confirm.')).toBeTruthy();
    const docs = within(screen.getByRole('region', { name: 'Open documents dated in Nov 2026' }));
    expect(docs.getByRole('link', { name: /Purchase bill/ }).getAttribute('href')).toBe('/bills/b1');
    expectEachMessageOnce(document.body);

    await userEvent.click(screen.getByRole('button', { name: 'Lock Nov 2026' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/2 documents dated in Nov 2026 are not posted/)).toBeTruthy();
    expect(dialog.getByText(/Fictional cement supplier/)).toBeTruthy();
    expect(dialog.getByText(/GSTR-2B not imported/)).toBeTruthy();
    const confirm = dialog.getByRole('button', { name: 'Lock Nov 2026' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(dialog.getByRole('checkbox', { name: /As the owner, I lock the month with these documents open/ }));
    await userEvent.click(confirm);
    await waitFor(() => expect(locks).toEqual(['2026-11']));
    expect(await screen.findByText(/Locked on 23 Dec 2026 by owner user/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lock Nov 2026' })).toBeNull();
  });

  it('an accountant locks a clean month, but leaves a month with open documents to the owner', async () => {
    me = user('accountant');
    renderApp('/');
    expect(await screen.findByText(/The owner locks a month with open documents/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lock Nov 2026' })).toBeNull();
    body = read({ openDocuments: { count: 0, rows: [] }, checks: read().checks.map((c) => (c.id === 'open_documents' ? { ...c, state: 'clear', count: 0, detail: 'Every document dated in the month is posted' } : c)) });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Lock Nov 2026' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('checkbox')).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Lock Nov 2026' }));
    await waitFor(() => expect(locks).toEqual(['2026-11']));
  });

  it('a document that appears while the accountant locks is explained once, and the month is read again', async () => {
    me = user('accountant');
    body = read({ openDocuments: { count: 0, rows: [] }, checks: read().checks.map((c) => (c.id === 'open_documents' ? { ...c, state: 'clear', count: 0, detail: 'Every document dated in the month is posted' } : c)) });
    server.use(
      http.post('/api/periods/:month/lock', () => {
        body = read();
        return HttpResponse.json({ code: 'OPEN_DOCUMENTS_OWNER_LOCKS', message: 'Some documents dated in this month are not posted yet. Post or discard them first, or ask the owner to lock the month.' }, { status: 409 });
      }),
    );
    renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: 'Lock Nov 2026' }));
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Lock Nov 2026' }));
    expect(await dialog.findByText(/2 documents dated in Nov 2026 are not posted/)).toBeTruthy();
    expect(dialog.getByText('The owner locks a month with open documents.')).toBeTruthy();
    expect(dialog.queryByText(/Post or discard them first, or ask the owner/)).toBeNull();
    expect((dialog.getByRole('button', { name: 'Lock Nov 2026' }) as HTMLButtonElement).disabled).toBe(true);
    expectEachMessageOnce(document.body);
  });

  it('a manager reads the month but cannot lock it', async () => {
    me = user('manager');
    body = read({ canLock: false });
    renderApp('/');
    expect(await screen.findByText('Checks clear 3 of 6')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Lock / })).toBeNull();
    expect(screen.getByText('Owner and accountant lock the month.')).toBeTruthy();
  });

  it('a supervisor is told the dashboard is for the office', async () => {
    me = user('supervisor');
    status = 403;
    renderApp('/');
    expect(await screen.findByText('This dashboard is for the office.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Choose another dashboard' }).getAttribute('href')).toBe('/account');
    expect(screen.queryByText('Checks clear 3 of 6')).toBeNull();
  });

  it('nothing to close yet, with no zero counters', async () => {
    me = user('owner');
    body = read({ hasPostings: false });
    renderApp('/');
    expect(await screen.findByText('Nothing to close yet.')).toBeTruthy();
    expect(screen.queryByText(/Checks clear/)).toBeNull();
  });

  it('a locked month says who locked it and shows the checks for reference', async () => {
    me = user('owner');
    body = read({ locked: { lockedAt: '2026-12-05T06:00:00.000Z', lockedByName: 'Rekha' } });
    renderApp('/');
    expect(await screen.findByText(/Locked on 5 Dec 2026 by Rekha/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Checks for Nov 2026' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lock Nov 2026' })).toBeNull();
  });
});
