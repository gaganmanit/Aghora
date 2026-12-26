import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { UnitRow } from './types';

const server = setupServer();
const project = { ...PROJECT, type: 'development' };
const unit: UnitRow = {
  id: newId(), projectId: project.id, projectCode: project.code, projectName: project.name,
  block: 'F', floor: '1', unitNo: 'F-101', unitType: '2BHK', areaSqft: '1000.000', carpetAreaSqft: null,
  ratePaise: 400_000, otherChargesPaise: 0, listPricePaise: 400_000_000, facing: null, notes: null,
  status: 'available', bookingId: null, bookingNo: null, holdUntil: null, buyerName: null, agreementValuePaise: null,
};
const held: UnitRow = { ...unit, status: 'held', bookingId: newId(), bookingNo: 'BK/26-27/0091', buyerName: 'Another buyer' };
const posts: unknown[] = [];
let queries: string[] = [];
let units: () => Response;
let response: () => Response;
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  posts.length = 0;
  queries = [];
  units = () => HttpResponse.json([unit]);
  response = () => HttpResponse.error();
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([project])),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/units', ({ request }) => {
      queries.push(new URL(request.url).search);
      return units();
    }),
    http.post('/api/bookings', async ({ request }) => {
      posts.push(await request.json());
      return response();
    }),
  );
});

async function open(leadId?: string) {
  renderApp('/units?projectId=' + project.id + (leadId ? '&leadId=' + leadId : ''));
  await userEvent.click(await screen.findByRole('button', { name: /Unit F-101/ }));
  await userEvent.click(await screen.findByRole('button', { name: /Book this unit|Book for/ }));
  return within(await screen.findByRole('dialog', { name: 'Book unit F-101' }));
}
async function fill() {
  const drawer = await open();
  await userEvent.type(await drawer.findByLabelText(/Name as on the agreement/), 'Test buyer');
  await userEvent.type(drawer.getByLabelText('Notes'), 'Held for review');
  queries = [];
  return drawer;
}

it.each(['network', 'conflict', 'timeout', 'server'])('checks the exact unit once after %s, without attributing a competing booking to this buyer', async kind => {
  const drawer = await fill();
  if (kind === 'conflict') response = () => HttpResponse.json({ code: 'UNIT_NOT_AVAILABLE', message: 'Held' }, { status: 409 });
  if (kind === 'timeout') response = () => new HttpResponse(null, { status: 408 });
  if (kind === 'server') response = () => new HttpResponse(null, { status: 502 });
  units = () => HttpResponse.json([{ ...unit, id: newId(), unitNo: 'F-102' }, held]);
  await userEvent.click(drawer.getByRole('button', { name: 'Pre-book unit' }));
  const link = await drawer.findByRole('link', { name: 'Open booking ' + held.bookingNo });
  expect(link.getAttribute('href')).toBe('/bookings/' + held.bookingId);
  expect(drawer.getByText(/Confirm the buyer/)).toBeTruthy();
  expect(drawer.queryByRole('button', { name: 'Pre-book unit' })).toBeNull();
  expect(queries).toEqual(['?projectId=' + project.id]);
  expect(posts).toHaveLength(1);
  await userEvent.click(drawer.getByRole('button', { name: 'Done' }));
  expect(await screen.findByRole('button', { name: /Unit F-101.*Held/i })).toBeTruthy();
});

it.each(['unavailable', 'wrong project', 'wrong unit', 'missing booking', 'forbidden'])('keeps the entries but only permits a lookup after %s', async kind => {
  const drawer = await fill();
  units = () => {
    if (kind === 'unavailable') return new HttpResponse(null, { status: 503 });
    if (kind === 'forbidden') return new HttpResponse(null, { status: 403 });
    if (kind === 'wrong project') return HttpResponse.json([{ ...held, projectId: newId() }]);
    if (kind === 'wrong unit') return HttpResponse.json([{ ...held, id: newId() }]);
    return HttpResponse.json([{ ...held, bookingId: null }]);
  };
  await userEvent.click(drawer.getByRole('button', { name: 'Pre-book unit' }));
  const retry = await drawer.findByRole('button', { name: 'Check unit again' });
  expect(drawer.queryByRole('button', { name: 'Pre-book unit' })).toBeNull();
  expect(drawer.queryByRole('link', { name: /Open booking/ })).toBeNull();
  expect(drawer.getByLabelText('Notes')).toHaveProperty('value', 'Held for review');
  expect(posts).toHaveLength(1);
  units = () => HttpResponse.json([unit]);
  await userEvent.click(retry);
  const send = await drawer.findByRole('button', { name: 'Pre-book unit' });
  expect(drawer.getByText('Unit is available')).toBeTruthy();
  expect(posts).toHaveLength(1);
  response = () => HttpResponse.json({ message: 'Review the buyer', code: 'UNKNOWN_REFERENCE' }, { status: 422 });
  await userEvent.click(send);
  await drawer.findByText('Review the buyer');
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  expect(queries).toHaveLength(2);
});

it('keeps a changed unit price out of an unreviewed retry', async () => {
  const drawer = await fill();
  units = () => HttpResponse.json([{ ...unit, listPricePaise: 410_000_000 }]);
  await userEvent.click(drawer.getByRole('button', { name: 'Pre-book unit' }));
  await drawer.findByText('Unit details changed');
  expect(drawer.queryByRole('button', { name: 'Pre-book unit' })).toBeNull();
  expect(drawer.getByLabelText('Notes')).toHaveProperty('value', 'Held for review');
  expect(posts).toHaveLength(1);
});

it('does not turn a failed lead lookup into a booking without the selected lead', async () => {
  const id = newId();
  server.use(http.get('/api/leads/' + id, () => new HttpResponse(null, { status: 503 })));
  const drawer = await open(id);
  expect(drawer.queryByRole('button', { name: 'Pre-book unit' })).toBeNull();
  server.use(http.get('/api/leads/' + id, () => HttpResponse.json({ id, name: 'Fictional lead', stage: 'new', phone: '9900000000', location: null })));
  await userEvent.click(await drawer.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', 'Fictional lead'));
  await userEvent.click(screen.getByRole('button', { name: 'Pre-book unit' }));
  await waitFor(() => expect(posts[0]).toMatchObject({ leadId: id, unitId: unit.id }));
});
