import { OPENING_STOCK_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 3.1: the opening's stock on a site. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const OPENING_ID = '00000000-0000-4000-8000-0000000000b3';
const cement = { id: newId(), code: 'CEM-OPC53', name: 'Cement OPC 53 (fictional)', category: 'material', uom: 'bag', hsnSac: null, gstBps: 1800, reorderLevel: null, active: true, createdAt: '2026-12-01T00:00:00Z' };
const empty = { rows: [], debitPaise: 0, creditPaise: 0 };
const current = {
  opening: {
    id: OPENING_ID, docNo: null, asOf: '2026-12-01', status: 'draft', note: null, journalEntryId: null,
    createdBy: accountant.id, createdByRole: 'accountant', createdByName: 'Accountant (fictional)',
    updatedAt: '2026-12-20T10:00:00.000Z', postedAt: null,
    bySection: { cash_bank: empty, party_dues: empty, partners: empty, ledgers: empty, site_stock: empty },
    debitPaise: 0, creditPaise: 0, differencePaise: 0,
  },
  sections: ['cash_bank', 'party_dues', 'partners', 'ledgers', 'site_stock'],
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
    http.get('/api/items', () => HttpResponse.json([cement])),
    http.get('/api/opening-balances/current', () => HttpResponse.json(current)),
  );
});

it('fifty bags at ₹350 save as ₹17,500 of opening stock on the site', async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.put(`/api/opening-balances/${OPENING_ID}/sections/site_stock`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(current);
    }),
  );
  renderApp('/opening-balances');
  await userEvent.click(await screen.findByRole('tab', { name: /Opening stock/ }));
  expect(await screen.findByText(OPENING_STOCK_NOTE)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
  const site = await screen.findByLabelText('Site, row 1');
  await waitFor(() => expect(site.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(site, PROJECT.id);
  const item = screen.getByLabelText('Item, row 1');
  await waitFor(() => expect(item.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(item, cement.id);
  await userEvent.type(screen.getByLabelText('Quantity, row 1'), '50');
  await userEvent.type(screen.getByLabelText('Rate for one unit, row 1'), '350');
  expect(screen.getAllByText('₹17,500.00').length).toBeGreaterThan(0);
  expectEachMessageOnce(document.body);
  await userEvent.click(screen.getByRole('button', { name: 'Save opening stock' }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(saved).toMatchObject({ rows: [{ projectId: PROJECT.id, debitPaise: 1_750_000, creditPaise: 0, ref: { itemId: cement.id, qty: '50', ratePaise: 35_000 } }] });
});

it('a list of stock is checked for the chosen site before it is added', async () => {
  let previewed: Record<string, unknown> | undefined;
  server.use(
    http.post(`/api/opening-balances/${OPENING_ID}/site-stock/import/preview`, async ({ request }) => {
      previewed = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ rows: [{ row: 1, status: 'new', label: 'CEM-OPC53', name: cement.name }, { row: 2, status: 'error', label: 'NOPE', message: 'Item code NOPE is not in the item list. Add the item first, or correct the code.' }] });
    }),
  );
  renderApp('/opening-balances');
  await userEvent.click(await screen.findByRole('tab', { name: /Opening stock/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Add stock from a list' }));
  const dialog = await screen.findByRole('dialog');
  const site = within(dialog).getByLabelText('Site');
  await waitFor(() => expect(site.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(site, PROJECT.id);
  await userEvent.type(within(dialog).getByLabelText('Paste the list'), 'item_code,qty,rate{enter}CEM-OPC53,50,350{enter}NOPE,2,10');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
  expect(await within(dialog).findByText(/Item code NOPE is not in the item list/)).toBeTruthy();
  expect(previewed).toMatchObject({ projectId: PROJECT.id });
  expectEachMessageOnce(document.body);
});
