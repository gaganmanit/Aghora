import { cashLimitForEntry } from '@aghora/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 9, 3.8: Group 1's cash limit on a single site cash spend, where the office approves it. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ENTRY_ID = newId();
const entry = (amountPaise: number, kind: 'spend' | 'kharchi' = 'spend') => ({
  id: ENTRY_ID, docNo: null, projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, date: '2026-12-20', kind,
  accountId: kind === 'spend' ? newId() : null, headCode: kind === 'spend' ? '5500' : null, headName: kind === 'spend' ? 'Site Expenses' : null,
  labourPartyId: kind === 'kharchi' ? newId() : null, labourName: kind === 'kharchi' ? 'Fictional Bhola' : null, amountPaise, note: 'Fictional shuttering hire',
  status: 'verified', journalEntryId: null, createdBy: newId(), createdByName: 'Fictional Supervisor', createdByRole: 'supervisor',
  createdAt: '2026-12-20T05:00:00Z', updatedAt: '2026-12-20T05:00:00Z', photoCount: 1, attachments: [], history: [],
});

function serve(role: 'accountant' | 'supervisor', body: ReturnType<typeof entry> & { cashDay?: { totalPaise: number; entries: number } }) {
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user(role), projectIds: [PROJECT.id] })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
    http.get(`/api/site-cash/${ENTRY_ID}`, () => HttpResponse.json(body)),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('cash limit on site cash', () => {
  it('a spend over ₹10,000 warns the office, once', async () => {
    serve('accountant', entry(1_250_000));
    const { container } = renderApp(`/site-cash/${ENTRY_ID}`);
    expect(await screen.findByText(cashLimitForEntry(1_250_000)!)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('₹10,000 exactly, kharchi, or the supervisor: no warning', async () => {
    serve('accountant', entry(1_000_000));
    const first = renderApp(`/site-cash/${ENTRY_ID}`);
    await screen.findByText('Fictional shuttering hire');
    expect(screen.queryByText(/may be disallowed/)).toBeNull();
    first.unmount();

    serve('accountant', entry(1_250_000, 'kharchi'));
    const second = renderApp(`/site-cash/${ENTRY_ID}`);
    await screen.findByText('Fictional shuttering hire');
    expect(screen.queryByText(/may be disallowed/)).toBeNull();
    second.unmount();

    serve('supervisor', entry(1_250_000));
    renderApp(`/site-cash/${ENTRY_ID}`);
    await screen.findByText('Fictional shuttering hire');
    expect(screen.queryByText(/may be disallowed/)).toBeNull();
  });

  it('review M-5: two kharchi entries to one labourer in a day warn the office with the day total', async () => {
    serve('accountant', { ...entry(500_000, 'kharchi'), cashDay: { totalPaise: 1_100_000, entries: 2 } });
    const { container } = renderApp(`/site-cash/${ENTRY_ID}`);
    expect(await screen.findByText('Kharchi to Fictional Bhola on 20 Dec 2026: ₹11,000 in 2 entries, above ₹10,000. This expense may be disallowed (section 40A(3), 1961 Act; CA to confirm the 2025 Act section).')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('review M-5: two ₹9,000 spends to one head in a day warn', async () => {
    serve('accountant', { ...entry(900_000), cashDay: { totalPaise: 1_800_000, entries: 2 } });
    renderApp(`/site-cash/${ENTRY_ID}`);
    expect(await screen.findByText(/Site cash spends on Site Expenses at this site on 20 Dec 2026: ₹18,000 in 2 entries, above ₹10,000. If they were paid to one shop/)).toBeTruthy();
  });
});
