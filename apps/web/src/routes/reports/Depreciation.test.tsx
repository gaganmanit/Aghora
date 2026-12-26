import { DEPRECIATION_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 10, 1.7: depreciation at the CA's rates, made as one journal. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const plant = newId();
const tools = newId();
const line = newId();
const sheet = (rates: Map<string, number>, half: string[]) => {
  const dep = (id: string, base: number, adds: number[] = []) => {
    const r = rates.get(id);
    return r === undefined ? null : Math.round((base * r) / 10_000 + adds.reduce((s, a) => s + (a * r) / 10_000 / (half.includes(line) ? 2 : 1), 0));
  };
  const rows = [
    { accountId: plant, code: '1210', name: 'Plant & Machinery', openingPaise: 10_000_000, additions: [], salesPaise: 0, rateBps: rates.get(plant) ?? null, depreciationPaise: dep(plant, 10_000_000) },
    { accountId: tools, code: '1220', name: 'Tools & Equipment', openingPaise: 0, additions: [{ lineId: line, date: '2026-12-01', amountPaise: 10_000_000, halfRate: half.includes(line) }], salesPaise: 0, rateBps: rates.get(tools) ?? null, depreciationPaise: dep(tools, 0, [10_000_000]) },
  ].map((r) => ({ ...r, closingPaise: r.openingPaise + r.additions.reduce((s, a) => s + a.amountPaise, 0) - (r.depreciationPaise ?? 0) }));
  return { fy: '26-27', from: '2026-04-01', to: '2027-03-31', rows, totalPaise: rows.reduce((s, r) => s + (r.depreciationPaise ?? 0), 0), note: DEPRECIATION_NOTE, journal: null };
};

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
    http.get('/api/reports/depreciation', ({ request }) => {
      const q = new URL(request.url).searchParams;
      expect(q.get('fy')).toBe('26-27');
      const rates = new Map((q.get('rates') ?? '').split(',').filter(Boolean).map((p) => [p.split(':')[0]!, Number(p.split(':')[1])] as const));
      return HttpResponse.json(sheet(rates, (q.get('half') ?? '').split(',').filter(Boolean)));
    }),
  );
});

describe('depreciation', () => {
  it('works it out at the typed rates and makes the journal', async () => {
    let posted: unknown;
    server.use(
      http.post('/api/reports/depreciation/26-27/journal', async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    const { container } = renderApp('/reports?tab=depreciation&fy=26-27');
    const list = await screen.findByRole('list', { name: 'Fixed asset ledgers' });
    expect(screen.getAllByText(DEPRECIATION_NOTE)).toHaveLength(1);
    expect(within(list).getAllByText('No rate')).toHaveLength(2);
    await userEvent.type(screen.getByLabelText('Rate from the CA for Plant & Machinery, %'), '15');
    await userEvent.type(screen.getByLabelText('Rate from the CA for Tools & Equipment, %'), '15');
    await userEvent.click(screen.getByLabelText('Half rate: ₹1,00,000.00 added on 1 Dec 2026'));
    expect(screen.getByRole('button', { name: 'Make depreciation journal' })).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByRole('button', { name: 'Work it out' }));
    const plantRow = within(list).getByRole('listitem', { name: 'Plant & Machinery' });
    expect(await within(plantRow).findByText('₹15,000.00')).toBeTruthy();
    expect(within(within(list).getByRole('listitem', { name: 'Tools & Equipment' })).getByText('₹7,500.00')).toBeTruthy();
    expect(screen.getByText('₹22,500.00')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Make depreciation journal' }));
    await waitFor(() => expect(posted).toEqual({ rates: [{ accountId: plant, rateBps: 1500 }, { accountId: tools, rateBps: 1500 }], halfRate: [line] }));
    expectEachMessageOnce(container);
  });
});
