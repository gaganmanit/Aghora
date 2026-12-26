import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 12, 4.2: a work order from the job's lines, his rate beside our cost. Fictional names and rates. */
const server = setupServer();
const bookingId = newId(), anil = newId(), cardId = newId(), emulsion = newId(), tiling = newId();
const paint = { id: newId(), lineNo: 1, source: 'quoted', trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000.000', agreedQty: '1000.000', ratePaise: 2_800, costRatePaise: 1_200, sac: null, gstBps: 1800, amountPaise: 2_800_000, quotationLineId: newId(), extraLineId: null, marginBps: 5714 };
const tiles = { ...paint, id: newId(), lineNo: 2, trade: 'flooring_tiling', description: 'Floor tiles, laying only', qty: '600.000', agreedQty: '600.000', ratePaise: 4_500, costRatePaise: 3_000, amountPaise: 2_700_000 };
const scope = { bookingId, bookingNo: 'BK/26-27/0007', stage: 'booked', clientName: 'Mrs A. Sharma (fictional)', projectId: PROJECT.id, projectCode: 'JOB-SHARMA', projectName: 'Sharma repaint', siteAddress: 'Kolar Road', lines: [], extras: [] };
const contractorRow = { id: anil, name: 'Anil Painting Labour (fictional)', trade: null, trades: null, tradeKeys: ['painting'], model: 'labour_only', active: true };
const detail = {
  ...contractorRow, gstin: null, pan: 'AAAPA1111A', stateCode: null, phone: null, address: null, suggestedTdsSection: '194C-IND',
  profile: { partyId: anil, model: 'labour_only', trades: null, tradeKeys: ['painting'], defaultRetentionBps: 500, tdsSection: null, notes: null },
  rateCards: [{ id: cardId, contractorId: anil, title: 'Finishing rates', validFrom: '2026-11-01', notes: null, active: true, items: [
    { id: emulsion, rateCardId: cardId, lineNo: 1, description: 'Emulsion two coats', uom: 'sqft', measureType: 'area', ratePaise: 1_000, gstBps: 0, sac: null, normId: null, active: true, trade: 'painting' },
    { id: tiling, rateCardId: cardId, lineNo: 2, description: 'Tile laying', uom: 'sqm', measureType: 'area', ratePaise: 30_000, gstBps: 0, sac: null, normId: null, active: true, trade: 'flooring_tiling' },
  ] }],
  workOrders: [], raBills: [], openWorkOrders: 0, workOrderValuePaise: 0, billedGrossPaise: 0, pendingBills: 0, payablePaise: 0, retentionHeldPaise: 0, advanceOutstandingPaise: 0,
};
let posted: Array<Record<string, any>>;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 1280;
  posted = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/jobs/${bookingId}/scope`, () => HttpResponse.json(scope)),
    http.get(`/api/bookings/${bookingId}/job-lines`, () => HttpResponse.json([paint, tiles])),
    http.get('/api/contractors', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('trade') ? [{ ...contractorRow, tradeItems: [] }] : [contractorRow])),
    http.get(`/api/contractors/${anil}`, () => HttpResponse.json(detail)),
    http.post(`/api/bookings/${bookingId}/work-order`, async ({ request }) => {
      posted.push((await request.json()) as Record<string, any>);
      return HttpResponse.json({ id: newId() }, { status: 201 });
    }),
    http.get('/api/work-orders/:id', () => HttpResponse.json({ error: 'not needed' }, { status: 404 })),
  );
});

it('his rate shows beside our cost, and above cost asks for a reason', async () => {
  const { container } = renderApp(`/jobs/${bookingId}/work-order`);
  const lines = await screen.findByRole('list', { name: 'Lines of the job' });
  await userEvent.click(within(lines).getByRole('checkbox', { name: /Line 1: Interior paint/ }));
  await userEvent.selectOptions(screen.getByLabelText('Contractor'), anil);
  const card = (await within(lines).findByText('Line 1: Interior paint')).closest('li') as HTMLElement;
  await waitFor(() => expect((within(card).getByLabelText('His item for line 1') as HTMLSelectElement).value).toBe(emulsion));
  expect(within(card).getByText('Our cost ₹12.00 per sq ft')).toBeTruthy();
  const rate = within(card).getByLabelText('His rate for line 1') as HTMLInputElement;
  expect(rate.value).toBe('10.00');
  expect(within(card).queryByText('Above our cost')).toBeNull();
  await userEvent.clear(rate);
  await userEvent.type(rate, '14');
  expect(within(card).getByText('Above our cost')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Make the work order' }));
  expect(await within(card).findByText('Say why his rate is above our cost')).toBeTruthy();
  expect(posted).toHaveLength(0);
  await userEvent.type(within(card).getByLabelText('Why above our cost, line 1'), 'Rush job before Diwali');
  await userEvent.click(screen.getByRole('button', { name: 'Make the work order' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ contractorId: anil, contractModel: 'labour_only', retentionBps: 500, lines: [{ jobLineId: paint.id, rateItemId: emulsion, qty: '1000', ratePaise: 1_400, overCostReason: 'Rush job before Diwali' }] });
  expectEachMessageOnce(container);
});

it('a sq m rate is compared per sq ft, and units that do not convert say so', async () => {
  renderApp(`/jobs/${bookingId}/work-order`);
  const lines = await screen.findByRole('list', { name: 'Lines of the job' });
  await userEvent.click(within(lines).getByRole('checkbox', { name: /Line 2: Floor tiles/ }));
  await userEvent.selectOptions(screen.getByLabelText('Contractor'), anil);
  const card = (await within(lines).findByText('Line 2: Floor tiles, laying only')).closest('li') as HTMLElement;
  await waitFor(() => expect((within(card).getByLabelText('His item for line 2') as HTMLSelectElement).value).toBe(tiling));
  // ₹300 a sq m is ₹27.87 a sq ft, below our ₹30.
  expect(within(card).getByText('His rate ₹27.87 per sq ft')).toBeTruthy();
  expect(within(card).queryByText('Above our cost')).toBeNull();
});

it('390 px: one card per line', async () => {
  window.innerWidth = 390;
  const { container } = renderApp(`/jobs/${bookingId}/work-order`);
  const lines = await screen.findByRole('list', { name: 'Lines of the job' });
  expect(within(lines).getAllByRole('listitem')).toHaveLength(2);
  expect(container.querySelector('table')).toBeNull();
  expectEachMessageOnce(container);
});
