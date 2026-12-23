import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { BookingDetail } from './types';

/** Pass 9, 2.3: a client stage's Done when, and the stages ready to demand. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let b: BookingDetail;
let puts: unknown[];
let demands: unknown[];
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  b = turnkeyBooking();
  puts = [];
  demands = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.get(`/api/projects/${PROJECT.id}/site-milestones`, () => HttpResponse.json([
      { name: 'First floor roof slab cast', doneOn: null },
      { name: 'Ground floor roof slab cast', doneOn: '2027-01-10' },
    ])),
    http.put(`/api/bookings/${b.id}/stages/:stageId/site-link`, async ({ request, params }) => {
      const body = (await request.json()) as { siteMilestones: string[] | null };
      puts.push(body);
      b = { ...b, stages: b.stages.map((s) => (s.id === params.stageId ? { ...s, siteMilestones: body.siteMilestones, siteDone: { source: 'milestone', date: '2027-01-10' } } : s)) };
      return HttpResponse.json({ stageId: params.stageId, siteMilestones: body.siteMilestones });
    }),
    http.get('/api/sales/receivables', () => HttpResponse.json({ asOf: '2027-01-13', clients: [], totals: { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, totalPaise: 0, advancePaise: 0, unappliedPaise: 0 } })),
    http.get('/api/sales/ready-to-demand', () => HttpResponse.json([{
      bookingId: b.id, bookingNo: b.bookingNo, projectId: PROJECT.id, projectCode: PROJECT.code, clientPartyId: b.clientPartyId, clientName: 'Mrs A. Sharma',
      stageId: b.stages[1]!.id, lineNo: 2, stageName: 'Slab 1', amountPaise: 216_000_000, gstPaise: 38_880_000, siteDoneOn: '2027-01-10', siteMilestones: ['Ground floor roof slab cast'],
    }])),
    http.post(`/api/bookings/${b.id}/stages/:stageId/demand`, async ({ request, params }) => {
      demands.push({ stageId: params.stageId, ...((await request.json()) as object) });
      return HttpResponse.json({ invoiceId: newId() }, { status: 201 });
    }),
  );
});

it('a stage is linked to the site milestones that finish it', async () => {
  const { container } = renderApp(`/bookings/${b.id}`);
  expect(await screen.findAllByText('Done when: the stage name matches a site milestone')).toHaveLength(2);
  await userEvent.click(screen.getByRole('button', { name: 'Set Done when for Slab 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Slab 1: done when' });
  const ground = await within(dialog).findByRole('checkbox', { name: /Ground floor roof slab cast/ });
  expect(within(dialog).getByText('Done 10 Jan 2027')).toBeTruthy();
  await userEvent.click(ground);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(puts).toEqual([{ siteMilestones: ['Ground floor roof slab cast'] }]));
  expect(await screen.findByText('Done when: Ground floor roof slab cast')).toBeTruthy();
  expectEachMessageOnce(container);
});

it('a link can go back to the name match', async () => {
  b = { ...b, stages: b.stages.map((s, i) => (i === 1 ? { ...s, siteMilestones: ['Ground floor roof slab cast'] } : s)) };
  renderApp(`/bookings/${b.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Set Done when for Slab 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Slab 1: done when' });
  expect((await within(dialog).findByRole('checkbox', { name: /Ground floor roof slab cast/ }) as HTMLInputElement).checked).toBe(true);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Match by name' }));
  await waitFor(() => expect(puts).toEqual([{ siteMilestones: null }]));
});

it('Receivables lists stages ready to demand and raises one', async () => {
  const { container } = renderApp('/receivables');
  await userEvent.click(await screen.findByRole('tab', { name: /Ready to demand/ }));
  const table = await screen.findByRole('table', { name: 'Stages ready to demand' });
  expect(within(table).getByText('Slab 1')).toBeTruthy();
  expect(within(table).getByText('Mrs A. Sharma')).toBeTruthy();
  await userEvent.click(within(table).getByRole('button', { name: 'Raise demand' }));
  const dialog = await screen.findByRole('dialog', { name: 'Raise the Slab 1 demand' });
  expect(within(dialog).queryByRole('textbox', { name: 'Why raise it now?' })).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create demand' }));
  await waitFor(() => expect(demands).toHaveLength(1));
  expect(demands[0]).toMatchObject({ stageId: b.stages[1]!.id });
  expect(demands[0]).not.toHaveProperty('earlyReason');
  expectEachMessageOnce(container);
});
