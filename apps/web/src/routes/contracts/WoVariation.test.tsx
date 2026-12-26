import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { WoDetail, WoVariation, WoVariationDetail } from './types';

const server = setupServer(),
  owner = user('owner'),
  manager = user('manager'),
  woId = newId(),
  itemId = newId(),
  cardId = newId(),
  chajja = newId(),
  varId = newId();
const at = '2026-12-20T06:00:00.000Z';
let posted: unknown, variations: WoVariation[];

const order = (): WoDetail => ({
  id: woId,
  docNo: 'WO/26-27/0007',
  contractorId: newId(),
  contractorName: 'Ram Civil Works',
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  projectName: PROJECT.name,
  rateCardId: cardId,
  rateCardTitle: 'Ram rates 2026',
  contractModel: 'labour_only',
  title: 'Slab and beams',
  scope: null,
  woDate: '2026-12-01',
  startDate: null,
  endDate: null,
  retentionBps: 500,
  advancePaise: 0,
  advanceRecoveryBps: 0,
  tdsSection: null,
  terms: null,
  valuePaise: 1_800_000,
  status: 'posted',
  workStatus: 'open',
  closeReason: null,
  closedAt: null,
  issuedAt: at,
  createdBy: owner.id,
  createdAt: at,
  updatedAt: at,
  contractor: { name: 'Ram Civil Works', gstin: null, pan: null, stateCode: '23', phone: null, address: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
  items: [
    {
      id: itemId,
      lineNo: 1,
      rateItemId: newId(),
      description: 'Brickwork 230 mm',
      uom: 'cum',
      measureType: 'volume',
      qty: '40.000',
      ratePaise: 45_000,
      gstBps: 0,
      sac: null,
      normId: null,
      normName: null,
      amountPaise: 1_800_000,
      verifiedQty: '30.000',
      pendingQty: '0.000',
      billedQty: '0.000',
      reportedQty: '0.000',
      unbilledQty: '30.000',
      exceeds: false,
    },
  ],
  milestones: [],
  measurements: [],
  raBills: [],
  variations,
  history: [],
  attachments: [],
});

const variation = (status: WoVariation['status'] = 'submitted'): WoVariationDetail => ({
  id: varId,
  workOrderId: woId,
  variationNo: 1,
  reason: 'Client added chajjas on the east face',
  status,
  docNo: status === 'posted' ? 'WO/26-27/0007/V1' : null,
  createdBy: manager.id,
  createdByName: manager.name,
  createdByRole: 'manager',
  createdAt: at,
  updatedAt: at,
  woNo: 'WO/26-27/0007',
  woTitle: 'Slab and beams',
  projectId: PROJECT.id,
  projectCode: PROJECT.code,
  contractorName: 'Ram Civil Works',
  lines: [
    { lineNo: 1, woItemId: itemId, rateItemId: null, newItemId: null, isNew: false, description: 'Brickwork 230 mm', unit: 'cum', qty: '45.000', ratePaise: 45_000, cardRatePaise: null, prevQty: status === 'posted' ? '40.000' : null, orderQty: '40.000' },
    { lineNo: 2, woItemId: null, rateItemId: chajja, newItemId: null, isNew: true, description: 'Chajja 0.6 m', unit: 'rm', qty: '12.000', ratePaise: 45_000, cardRatePaise: 45_000, prevQty: null, orderQty: null },
  ],
  history: [],
});

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = undefined;
  variations = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/work-orders/:id/holds', () => HttpResponse.json([])),
    http.get('/api/work-orders/' + woId, () => HttpResponse.json(order())),
    http.get('/api/rate-cards/' + cardId, () =>
      HttpResponse.json({
        id: cardId,
        contractorId: newId(),
        title: 'Ram rates 2026',
        validFrom: '2026-04-01',
        notes: null,
        active: true,
        items: [
          { id: order().items[0]!.rateItemId, lineNo: 1, description: 'Brickwork 230 mm', uom: 'cum', measureType: 'volume', ratePaise: 45_000, gstBps: 0, sac: null, normId: null, active: true },
          { id: chajja, lineNo: 2, description: 'Chajja 0.6 m', uom: 'rm', measureType: 'length', ratePaise: 45_000, gstBps: 0, sac: null, normId: null, active: true },
        ],
      }),
    ),
    http.post('/api/work-orders/' + woId + '/variations', async ({ request }) => {
      posted = await request.json();
      return HttpResponse.json(variation('draft'), { status: 201 });
    }),
    http.get('/api/wo-variations/' + varId, () => HttpResponse.json(variation())),
  );
});

it('vary order sends the changed quantity and a new rate-card item', async () => {
  renderApp('/work-orders/' + woId);
  await userEvent.click(await screen.findByRole('button', { name: 'Vary order' }));
  const dialog = await screen.findByRole('dialog', { name: 'Vary work order' });
  const d = within(dialog);
  await userEvent.type(d.getByLabelText(/^Why does the order change/), 'Client added chajjas on the east face');
  const qty = d.getByLabelText('New quantity for Brickwork 230 mm');
  await userEvent.clear(qty);
  await userEvent.type(qty, '45');
  await userEvent.selectOptions(await d.findByLabelText('Add an item from the rate card'), chajja);
  await userEvent.type(d.getByLabelText('Quantity for Chajja 0.6 m'), '12');
  await userEvent.click(d.getByRole('button', { name: 'Save variation' }));
  await waitFor(() => expect(posted).toBeTruthy());
  expect(posted).toEqual({
    reason: 'Client added chajjas on the east face',
    lines: [
      { woItemId: itemId, qty: '45' },
      { rateItemId: chajja, qty: '12' },
    ],
  });
});

it('order lists its variations; an open one hides "Vary order"', async () => {
  variations = [variation('submitted')];
  renderApp('/work-orders/' + woId);
  const card = await screen.findByRole('region', { name: 'Variations' });
  expect(within(card).getByText(/Variation 1: Client added chajjas/)).toBeTruthy();
  expect(within(card).getByRole('link', { name: /Variation 1/ }).getAttribute('href')).toBe('/wo-variations/' + varId);
  expect(screen.queryByRole('button', { name: 'Vary order' })).toBeNull();
});

it('variation page shows the order quantity against the new one, with approval', async () => {
  const { container } = renderApp('/wo-variations/' + varId);
  expect(await screen.findByRole('heading', { name: 'Variation 1 of WO/26-27/0007' })).toBeTruthy();
  const table = screen.getByRole('table', { name: 'Variation lines' });
  const brick = within(table).getByText('Brickwork 230 mm').closest('tr')!;
  expect(brick?.textContent).toContain('40 cum');
  expect(brick?.textContent).toContain('45 cum');
  expect(within(table).getByText('Chajja 0.6 m').closest('tr')?.textContent).toContain('New item');
  expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
  expectEachMessageOnce(container);
});

it('approving at rate-card rates asks no note; a changed rate needs one', async () => {
  let approved: unknown;
  let detail = variation('verified');
  server.use(
    http.get('/api/wo-variations/' + varId, () => HttpResponse.json(detail)),
    http.post('/api/wo-variations/' + varId + '/approve', async ({ request }) => {
      approved = await request.json();
      return HttpResponse.json(variation('posted'));
    }),
  );
  const first = renderApp('/wo-variations/' + varId);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve variation' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByRole('textbox')).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Approve variation' }));
  await waitFor(() => expect(approved).toEqual({}));
  first.unmount();

  approved = undefined;
  detail = { ...variation('verified'), lines: variation('verified').lines.map((l) => (l.isNew ? { ...l, ratePaise: 50_000 } : l)) };
  renderApp('/wo-variations/' + varId);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve variation' }));
  const again = await screen.findByRole('dialog');
  expect(within(again).getByRole('textbox')).toBeTruthy();
  await userEvent.click(within(again).getByRole('button', { name: 'Approve variation' }));
  expect(await within(again).findByText('Enter a reason')).toBeTruthy();
  expect(approved).toBeUndefined();
});

it('print lists approved variations', async () => {
  variations = [variation('posted')];
  renderApp('/work-orders/' + woId + '/print');
  const sheet = await screen.findByRole('article', { name: 'Work order' });
  expect(within(sheet).getByText('Variation 1: Client added chajjas on the east face')).toBeTruthy();
});
