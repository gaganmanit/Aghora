import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { JvDetail } from './types';

// Pass 7, 2.7 and 2.8: what the landowners get, by area or by revenue.
const server = setupServer(), owner = user('owner');
const id = newId(), projectId = newId();
const parcel: JvDetail = {
  id, code: 'JV-LANDOWNER', name: 'Fictional landowner parcel', village: 'Kolar', tehsil: null, district: 'Bhopal', khasraNos: 'FICTIONAL',
  areaSqft: '20000', shareModel: 'area', ownerShareBps: 4000, depositPaise: 0, advancePaise: 0, agreementDate: null, status: 'active',
  projectId, projectCode: 'LO-1', projectName: 'Fictional tower', notes: null, createdBy: owner.id, createdAt: '2026-12-12T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z',
  landowners: [], tranches: [], approvals: [], landownerAreaSqft: 2400, targetAreaSqft: 2400, totalSaleableSqft: 6000,
};
let current: JvDetail;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 'test', refreshToken: 'test' });
  current = structuredClone(parcel);
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/jv/' + id, () => HttpResponse.json(current)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
});

it('an area-share JV shows the landowner units against the area agreed', async () => {
  renderApp('/jv/' + id);
  const line = await screen.findByText(/^Landowner units/);
  expect(line.textContent).toBe('Landowner units 2,400 of 2,400 sq ft agreed (40% of 6,000)');
});

it('a revenue-share JV shows the landowner statement with the TDS point for the CA', async () => {
  current = { ...current, shareModel: 'revenue', ownerShareBps: 3000, landownerAreaSqft: null, targetAreaSqft: null, totalSaleableSqft: null };
  server.use(http.get(`/api/jv/${id}/landowner-statement`, () => HttpResponse.json({
    collectionsPaise: 1_000_000_000, shareBps: 3000, sharePaise: 300_000_000, advancePaidPaise: 100_000_000, depositPaidPaise: 50_000_000, balancePaise: 200_000_000,
    note: 'TDS under 194-IC at 10% applies to money paid to the landowners. CA to confirm.',
  })));
  renderApp('/jv/' + id);
  const card = await screen.findByRole('region', { name: 'Landowner statement' });
  await within(card).findByText('Due to the landowners');
  expect(card.textContent).toContain('Collected from buyers₹1,00,00,000.00');
  expect(card.textContent).toContain('Landowners’ share (30%)₹30,00,000.00');
  expect(card.textContent).toContain('Less advance paid₹10,00,000.00');
  expect(card.textContent).toContain('Due to the landowners₹20,00,000.00');
  expect(card.textContent).toContain('Refundable deposit paid ₹5,00,000.00 is not deducted.');
  expect(card.textContent).toContain('CA to confirm');
  expect(screen.queryByText(/^Landowner units/)).toBeNull();
});
