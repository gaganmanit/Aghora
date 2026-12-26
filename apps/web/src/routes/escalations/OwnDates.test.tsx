import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 10, 4.7 (research D1): advance tax from the CA's estimate, and the firm's own dates.
const server = setupServer();
let me: SessionUser, posted: Array<[string, unknown]>;
const auditId = newId();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/escalations/rules', () => HttpResponse.json([])),
    http.get('/api/escalations/sources', () => HttpResponse.json([])),
    http.get('/api/escalations/tickets', () => HttpResponse.json([])),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/dms/not-seen', () => HttpResponse.json([])),
    http.get('/api/compliance/due', () =>
      HttpResponse.json([
        { kind: 'advance_tax', period: '2026-Q3', dueOn: '2026-12-15', amountPaise: 15_000_000, filed: null },
        { kind: 'advance_tax', period: '2026-Q2', dueOn: '2026-09-15', amountPaise: null, note: "Enter the CA's estimate in Settings", filed: null },
      ]),
    ),
    http.get('/api/compliance/own-dates', () =>
      HttpResponse.json([{ id: auditId, title: 'Tax audit report', dueOn: '2026-09-30', note: null, doneOn: null, doneNote: null, doneByName: null }]),
    ),
    http.post('/api/compliance/own-dates', async ({ request }) => {
      posted.push(['add', await request.json()]);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.post('/api/compliance/own-dates/:id/done', async ({ request, params }) => {
      posted.push([`done ${String(params.id)}`, await request.json()]);
      return HttpResponse.json({});
    }),
  );
});

it('advance tax shows the share of the estimate, or asks for it', async () => {
  me = user('accountant');
  const { container } = renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  const dec = within(await card.findByRole('listitem', { name: 'Advance tax for Oct to Dec 2026 (Q3)' }));
  expect(dec.getByText('₹1,50,000.00 in all by this date')).toBeTruthy();
  expect(dec.getByText('Advance tax. CA to confirm for the firm.')).toBeTruthy();
  expect(dec.getByRole('button', { name: 'Mark Advance tax for Oct to Dec 2026 (Q3) paid' })).toBeTruthy();
  const sep = within(card.getByRole('listitem', { name: 'Advance tax for Jul to Sep 2026 (Q2)' }));
  expect(sep.getByText("Enter the CA's estimate in Settings")).toBeTruthy();
  expectEachMessageOnce(container);
});

it('an own date is added and marked done with a note', async () => {
  me = user('accountant');
  const { container } = renderApp('/escalations');
  const audit = within(await screen.findByRole('listitem', { name: 'Tax audit report' }));
  expect(audit.getByText('Due 30 Sep 2026: date passed')).toBeTruthy();
  await userEvent.click(audit.getByRole('button', { name: 'Mark Tax audit report done' }));
  const dialog = within(await screen.findByRole('dialog'));
  await userEvent.type(dialog.getByLabelText(/Done on/), '2026-10-05');
  expect((dialog.getByRole('button', { name: 'Mark done' }) as HTMLButtonElement).disabled).toBe(true);
  await userEvent.type(dialog.getByLabelText(/How it was done/), 'Filed by the CA, ack 1234');
  await userEvent.click(dialog.getByRole('button', { name: 'Mark done' }));
  await waitFor(() => expect(posted).toEqual([[`done ${auditId}`, { doneOn: '2026-10-05', note: 'Filed by the CA, ack 1234' }]]));
  await userEvent.click(screen.getByRole('button', { name: 'Add a date' }));
  const add = within(await screen.findByRole('dialog'));
  await userEvent.type(add.getByLabelText(/What is due/), 'GST annual return');
  await userEvent.type(add.getByLabelText(/Due on/), '2027-12-31');
  await userEvent.click(add.getByRole('button', { name: 'Add date' }));
  await waitFor(() => expect(posted[1]).toEqual(['add', { title: 'GST annual return', dueOn: '2027-12-31', note: null }]));
  expectEachMessageOnce(container);
});

it('a supervisor sees no own dates', async () => {
  me = user('supervisor');
  renderApp('/escalations');
  await waitFor(() => expect(screen.queryByText("The firm's own dates")).toBeNull());
});
