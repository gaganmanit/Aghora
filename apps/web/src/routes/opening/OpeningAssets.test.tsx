import { OPENING_ASSETS_NOTE } from '@aghora/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 3.2: the opening's tools and machines. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const OPENING_ID = '00000000-0000-4000-8000-0000000000b4';
const person = { id: newId(), name: 'Site supervisor (fictional)', role: 'supervisor' };
const empty = { rows: [], debitPaise: 0, creditPaise: 0 };
const current = {
  opening: {
    id: OPENING_ID, docNo: null, asOf: '2026-12-01', status: 'draft', note: null, journalEntryId: null,
    createdBy: accountant.id, createdByRole: 'accountant', createdByName: 'Accountant (fictional)',
    updatedAt: '2026-12-20T10:00:00.000Z', postedAt: null,
    bySection: { cash_bank: empty, party_dues: empty, partners: empty, ledgers: empty, assets: empty },
    debitPaise: 0, creditPaise: 0, differencePaise: 0,
  },
  sections: ['cash_bank', 'party_dues', 'partners', 'ledgers', 'assets'],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/site/people', () => HttpResponse.json([person])),
    http.get('/api/site/contractors', () => HttpResponse.json([])),
    http.get('/api/opening-balances/current', () => HttpResponse.json(current)),
  );
});

it('a concrete mixer owned before the ERP saves with its site, holder, date and cost', async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.put(`/api/opening-balances/${OPENING_ID}/sections/assets`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(current);
    }),
  );
  renderApp('/opening-balances');
  await userEvent.click(await screen.findByRole('tab', { name: /Tools and machines/ }));
  expect(await screen.findByText(OPENING_ASSETS_NOTE)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Add tool or machine' }));
  await userEvent.type(await screen.findByLabelText('Name, row 1'), 'Concrete mixer, half bag');
  await userEvent.clear(screen.getByLabelText('Pieces, row 1'));
  await userEvent.type(screen.getByLabelText('Pieces, row 1'), '1');
  const site = screen.getByLabelText('Site, row 1');
  await waitFor(() => expect(site.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(site, PROJECT.id);
  const holder = screen.getByLabelText('Holder, row 1');
  await waitFor(() => expect(holder.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(holder, person.id);
  await userEvent.type(screen.getByLabelText('Bought on, row 1'), '2026-06-15');
  await userEvent.type(screen.getByLabelText('Cost, row 1'), '45000');
  expectEachMessageOnce(document.body);
  await userEvent.click(screen.getByRole('button', { name: 'Save tools and machines' }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(saved).toMatchObject({
    rows: [{ projectId: PROJECT.id, debitPaise: 4_500_000, creditPaise: 0, ref: { name: 'Concrete mixer, half bag', category: 'machinery', qty: 1, acquiredOn: '2026-06-15', custodianType: 'user', custodianUserId: person.id } }],
  });
});
