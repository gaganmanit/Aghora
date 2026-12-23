import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { LeadForm } from './LeadForm';
import { leadKey, type LeadDetail } from './types';

const server = setupServer();
const operator = user('accountant');
const id = newId();
const now = '2026-12-13T05:00:00.000Z';
const later = '2026-12-13T05:30:00.000Z';
const initial: LeadDetail = {
  id,
  leadNo: 'LD/26-27/01234',
  name: 'Fictional client',
  phone: '9876000991',
  email: 'example@fictional.test',
  source: 'walk_in',
  location: 'Lake Road',
  channelPartnerId: null,
  channelPartnerName: null,
  path: 'turnkey',
  plotAreaSqft: '1250.000',
  plotDimensions: null,
  budgetPaise: null,
  tierInterest: 'premium',
  projectId: null,
  projectCode: null,
  projectName: null,
  assignedTo: null,
  assignedName: null,
  stage: 'contacted',
  stageChangedAt: now,
  lostReason: null,
  notes: 'Met on site',
  createdBy: operator.id,
  createdAt: now,
  updatedAt: now,
  nextFollowUp: null,
  openFollowUps: 0,
  lastActivityAt: null,
  quoteCount: 0,
  followUps: [],
  activities: [],
  quotations: [],
  bookings: [],
};
let current: LeadDetail;
let qc: QueryClient;
let writes: Request[];
let failure: number;
let refused: boolean;
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  qc = testQueryClient();
  qc.setQueryData(ME_KEY, operator);
  current = initial;
  writes = [];
  failure = 0;
  refused = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json(operator)),
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([])),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/leads/' + id, () => (failure ? new HttpResponse(null, { status: failure }) : HttpResponse.json(current))),
    http.patch('/api/leads/' + id, ({ request }) => {
      writes.push(request);
      if (refused) return HttpResponse.json({ code: 'LEAD_CHANGED', message: 'Updated in another tab' }, { status: 409 });
      return HttpResponse.json(current);
    }),
    http.post('/api/leads/' + id + '/stage', ({ request }) => {
      writes.push(request);
      return HttpResponse.json(current);
    }),
    http.post('/api/leads', ({ request }) => {
      writes.push(request);
      return HttpResponse.json(current, { status: 201 });
    }),
  );
});

const button = (name: string) => screen.getByRole('button', { name });
function open() {
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/leads/' + id] }));
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const refresh = () =>
  act(async () => {
    await qc.invalidateQueries({ queryKey: leadKey(id) });
  });
async function edit() {
  open();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'Local terms' } });
}
function expectPinned() {
  expect(writes[0]?.headers.get('x-expected-operator-id')).toBe(operator.id);
  expect(writes[0]?.headers.get('if-match')).toBe(JSON.stringify(now));
}

it('pins the operator and revision on an edited lead', async () => {
  await edit();
  await userEvent.click(button('Save changes'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expectPinned();
});

it('keeps local notes through an unavailable server, then checks without writing', async () => {
  await edit();
  failure = 503;
  await refresh();
  expect(await screen.findByDisplayValue('Local terms')).toBeTruthy();
  expect(button('Save changes')).toHaveProperty('disabled', true);
  failure = 0;
  await userEvent.click(button('Check saved lead'));
  await waitFor(() => expect(button('Save changes')).toHaveProperty('disabled', false));
  expect(writes).toHaveLength(0);
  expect(screen.getByDisplayValue('Local terms')).toBeTruthy();
});

it('does not advance a stale editor on refresh and lets staff carry notes onto the fresh contact', async () => {
  await edit();
  current = { ...initial, phone: '9876000992', updatedAt: later };
  await refresh();
  expect(await screen.findByText('Saved lead changed')).toBeTruthy();
  expect(button('Save changes')).toHaveProperty('disabled', true);
  expect(screen.getByDisplayValue('Local terms')).toBeTruthy();
  await userEvent.click(button('Use saved details and keep my notes'));
  expect(screen.getByDisplayValue(current.phone)).toBeTruthy();
  expect(screen.getByDisplayValue('Local terms')).toBeTruthy();
  expect(writes).toHaveLength(0);
  await userEvent.click(button('Save changes'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.headers.get('if-match')).toBe(JSON.stringify(later));
  expect(await writes[0]?.json()).toMatchObject({ phone: current.phone, notes: 'Local terms' });
});

it('requires deliberate replacement when both notes changed after a 409', async () => {
  await edit();
  refused = true;
  await userEvent.click(button('Save changes'));
  expect(await screen.findByText('Updated in another tab')).toBeTruthy();
  current = { ...initial, notes: 'Other notes', updatedAt: later };
  await userEvent.click(button('Check saved lead'));
  expect(await screen.findByText('Saved lead changed')).toBeTruthy();
  expect(screen.getByDisplayValue('Local terms')).toBeTruthy();
  expect(screen.queryByText('Use saved details and keep my notes')).toBeNull();
  await userEvent.click(button('Use saved version'));
  expect(screen.getByDisplayValue('Other notes')).toBeTruthy();
  expect(writes).toHaveLength(1);
});

it('says once that the entries are kept when a save meets a changed lead', async () => {
  await edit();
  server.use(http.patch('/api/leads/:id', () => HttpResponse.json({ code: 'LEAD_CHANGED', message: CONFLICT_MESSAGES.LEAD_CHANGED }, { status: 409 })));
  await userEvent.click(button('Save changes'));
  await screen.findByText(CONFLICT_MESSAGES.LEAD_CHANGED);
  const drawer = screen.getByRole('dialog');
  expect(drawer.textContent!.split('Your entries are still here').length - 1).toBe(1);
  expectEachMessageOnce(drawer);
});

it('never redisplays denied contact details on a later outage', async () => {
  await edit();
  failure = 403;
  await refresh();
  await waitFor(() => expect(screen.queryByDisplayValue('Local terms')).toBeNull());
  failure = 503;
  await refresh();
  expect(screen.queryByText(initial.name)).toBeNull();
  expect(screen.queryByText(initial.phone)).toBeNull();
  expect(writes).toHaveLength(0);
});

it('removes another user’s form if the account changes', async () => {
  await edit();
  await act(async () => {
    qc.setQueryData(ME_KEY, user('manager'));
  });
  await waitFor(() => expect(screen.queryByDisplayValue('Local terms')).toBeNull());
  expect(writes).toHaveLength(0);
});

async function openLoss() {
  open();
  await userEvent.click(await screen.findByRole('button', { name: /Move/ }));
  await userEvent.click(await screen.findByText('Mark lost…'));
  await userEvent.click(screen.getByRole('radio', { name: 'Postponed' }));
}
it('pins the opening account and version when closing follow-ups on loss', async () => {
  await openLoss();
  await userEvent.click(button('Mark lost'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expectPinned();
});

it('states a refused loss once, with the review note in the dialog', async () => {
  await openLoss();
  server.use(http.post('/api/leads/:id/stage', () => HttpResponse.json({ code: 'LEAD_CHANGED', message: CONFLICT_MESSAGES.LEAD_CHANGED }, { status: 409 })));
  await userEvent.click(button('Mark lost'));
  await screen.findByText('Review the lead again');
  expect(screen.getAllByText(CONFLICT_MESSAGES.LEAD_CHANGED)).toHaveLength(1);
  expectEachMessageOnce(document.body);
});

it('does not accept an old loss reason after another tab changes the lead', async () => {
  await openLoss();
  current = { ...initial, stage: 'negotiation', updatedAt: later };
  await refresh();
  await waitFor(() => expect(button('Mark lost')).toHaveProperty('disabled', true));
  expect(screen.getByRole('radio', { name: 'Postponed' })).toHaveProperty('checked', true);
  expect(writes).toHaveLength(0);
});

it.each([
  ['Phone', '+91 9876000991'],
  ['Email', 'EXAMPLE@fictional.test'],
])('flags an existing enquiry by %s without merging two projects', async (field, value) => {
  const saved = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <LeadForm existingLeads={[initial]} onSaved={saved} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'Another project' } });
  fireEvent.change(screen.getByRole('textbox', { name: /Phone/ }), { target: { value: '9876000222' } });
  fireEvent.change(screen.getByRole('textbox', { name: new RegExp(field) }), { target: { value } });
  expect(await screen.findByRole('link', { name: /Fictional client/ })).toHaveProperty('pathname', '/leads/' + id);
  expect(button('Add lead')).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('checkbox', { name: /separate enquiry/ }));
  expect(writes).toHaveLength(0);
  await userEvent.click(button('Add lead'));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(writes[0]?.headers.get('x-expected-operator-id')).toBe(operator.id);
  expect(writes[0]?.headers.get('if-match')).toBeNull();
});

it('issues just one create when two submit events occur before the form rerenders', async () => {
  const saved = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <LeadForm existingLeads={[]} onSaved={saved} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'Example home' } });
  fireEvent.change(screen.getByRole('textbox', { name: /Phone/ }), { target: { value: '9876000333' } });
  const form = screen.getByRole('textbox', { name: /Name/ }).closest('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(writes).toHaveLength(1);
});

it('checks the register after an interrupted new lead save without claiming a matching customer is the same enquiry', async () => {
  const saved = vi.fn();
  server.use(
    http.post('/api/leads', ({ request }) => {
      writes.push(request);
      return HttpResponse.error();
    }),
  );
  const check = vi.fn(async () => true);
  const form = (rows: LeadDetail[]) => (
    <QueryClientProvider client={qc}>
      <LeadForm existingLeads={rows} checkSaved={check} onSaved={saved} onClose={vi.fn()} />
    </QueryClientProvider>
  );
  const view = render(form([]));
  fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'Example home' } });
  fireEvent.change(screen.getByRole('textbox', { name: /Phone/ }), { target: { value: initial.phone } });
  await userEvent.click(button('Add lead'));
  const verify = await screen.findByRole('button', { name: 'Check existing leads' });
  expect(button('Add lead')).toHaveProperty('disabled', true);
  view.rerender(form([initial]));
  await userEvent.click(verify);
  expect(check).toHaveBeenCalledOnce();
  expect(screen.getByDisplayValue('Example home')).toBeTruthy();
  expect(button('Add lead')).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(1);
  expect(saved).not.toHaveBeenCalled();
});
