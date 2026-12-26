import { ERROR_MESSAGES, CLIENT_MATERIAL_TAX_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 12, 3.9: the client's material on a supervisor's phone (390 px). Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bookingId = newId();
const TILES = 'Vitrified tiles 600 x 600';
let posted: Array<Record<string, unknown>>;
let filed: number;
const data = () => ({
  bookingId, bookingNo: 'BK/26-27/00031', projectId: PROJECT.id,
  materials: [
    { material: TILES, unit: 'boxes', receivedQty: '50.000', usedQty: '20.000', returnedQty: '0.000', brokenQty: '1.000', balanceQty: '29.000' },
    { material: 'Wash basin', unit: 'nos', receivedQty: '2.000', usedQty: '0.000', returnedQty: '0.000', brokenQty: '0.000', balanceQty: '2.000' },
  ],
  moves: [{ id: newId(), material: TILES, unit: 'boxes', movedOn: '2026-12-20', kind: 'received', qty: '50.000', note: null, photoDocumentId: newId(), createdByName: 'Ravi (fictional)' }],
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  posted = [];
  filed = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/bookings/${bookingId}/client-material`, () => HttpResponse.json(data())),
    http.post('/api/dms/documents', () => {
      filed++;
      return HttpResponse.json({ id: newId() }, { status: 201 });
    }),
  );
});

it('the balance shows per material', async () => {
  const { container } = renderApp(`/jobs/${bookingId}/client-material`);
  const list = await screen.findByRole('list', { name: "Client's material" });
  expect(within(list).getByText('29 boxes with us')).toBeTruthy();
  expect(within(list).getByText('Received 50 · Used 20 · Returned 0 · Broken 1')).toBeTruthy();
  expect(within(list).getByText('2 nos with us')).toBeTruthy();
  expect(screen.getByText(CLIENT_MATERIAL_TAX_NOTE)).toBeTruthy();
  expect(container.textContent).not.toMatch(/₹/);
  expectEachMessageOnce(container);
});

it('390 px: using tiles needs no photo; more than held is said once', async () => {
  server.use(
    http.post(`/api/bookings/${bookingId}/client-material`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posted.push(body);
      if (body.qty === '40') return HttpResponse.json({ code: 'CLIENT_MATERIAL_MORE_THAN_HELD', message: ERROR_MESSAGES.CLIENT_MATERIAL_MORE_THAN_HELD('29 boxes') }, { status: 422 });
      return HttpResponse.json({ id: newId() }, { status: 201 });
    }),
  );
  const { container } = renderApp(`/jobs/${bookingId}/client-material`);
  await userEvent.click(await screen.findByRole('button', { name: 'Record' }));
  await userEvent.click(screen.getByRole('radio', { name: /^Used/ }));
  expect(screen.queryByText('Photo of the material')).toBeNull();
  await userEvent.type(screen.getByLabelText('Material'), TILES);
  expect((screen.getByLabelText('Unit') as HTMLInputElement).value).toBe('boxes');
  await userEvent.type(screen.getByLabelText('Quantity'), '40');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText(ERROR_MESSAGES.CLIENT_MATERIAL_MORE_THAN_HELD('29 boxes'))).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.clear(screen.getByLabelText('Quantity'));
  await userEvent.type(screen.getByLabelText('Quantity'), '12');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(posted).toHaveLength(2));
  expect(posted[1]).toMatchObject({ kind: 'used', material: TILES, unit: 'boxes', qty: '12', requestId: expect.any(String) });
  expect(posted[1]!.photoDocumentId).toBeUndefined();
  expect(filed).toBe(0);
});

it('received material needs a photo, filed in the site documents first', async () => {
  server.use(
    http.post(`/api/bookings/${bookingId}/client-material`, async ({ request }) => {
      posted.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ id: newId() }, { status: 201 });
    }),
  );
  renderApp(`/jobs/${bookingId}/client-material`);
  await userEvent.click(await screen.findByRole('button', { name: 'Record' }));
  await userEvent.type(screen.getByLabelText('Material'), 'Wash basin');
  await userEvent.type(screen.getByLabelText('Quantity'), '1');
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(screen.getByText('Add at least one photo.')).toBeTruthy();
  expect(posted).toHaveLength(0);
  await userEvent.upload(screen.getByLabelText(/Take a photo/), new File(['x'], 'basin.jpg', { type: 'image/jpeg' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(filed).toBe(1);
  expect(posted[0]).toMatchObject({ kind: 'received', material: 'Wash basin', unit: 'nos', photoDocumentId: expect.any(String) });
});
