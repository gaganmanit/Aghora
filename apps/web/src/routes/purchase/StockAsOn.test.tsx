import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { StockSummary } from './StockAsOn';

// Pass 10, 3.1: stock as on a date.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const row = {
  projectId: PROJECT.id, projectCode: 'P001', projectName: PROJECT.name, itemId: 'i1', itemCode: 'CEM', itemName: 'Fictional cement OPC 53', uom: 'bag',
  openingQty: '0.000', receivedQty: '100.000', issuedQty: '0.000', wastedQty: '0.000', adjustedQty: '0.000', closingQty: '100.000',
};
const OFFICE: StockSummary = {
  from: '2026-04-01', to: '2027-03-31',
  rows: [{ ...row, openingValuePaise: 0, closingValuePaise: 3_800_000 }],
  projects: [{ projectId: PROJECT.id, projectCode: 'P001', closingValuePaise: 3_800_000, ledgerPaise: 3_800_000, differencePaise: 0 }],
};
let me: SessionUser;
let asked: URLSearchParams | null = null;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  asked = null;
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/stock/summary', ({ request }) => {
      asked = new URL(request.url).searchParams;
      return HttpResponse.json(me.role === 'supervisor' ? { from: OFFICE.from, to: OFFICE.to, rows: [row] } : OFFICE);
    }),
  );
});

it('office sees the closing value beside the 1195 ledger', async () => {
  me = user('accountant');
  const { container } = renderApp('/stock/as-on');
  const doc = await screen.findByRole('article', { name: 'Stock as on' });
  expect(asked?.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const table = within(doc).getByRole('table', { name: 'Stock' });
  expect(within(table).getByText('₹38,000.00')).toBeTruthy();
  const tie = within(doc).getByRole('table', { name: 'Stock against the ledger' });
  expect(within(tie).getByText('Ties')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
  expectEachMessageOnce(container);
});

it('supervisor sees quantities only', async () => {
  me = { ...user('supervisor'), projectIds: [PROJECT.id] };
  renderApp('/stock/as-on');
  const doc = await screen.findByRole('article', { name: 'Stock as on' });
  expect(doc.textContent).not.toContain('₹');
  expect(within(doc).queryByRole('table', { name: 'Stock against the ledger' })).toBeNull();
});
