import { TDS_STATEMENT_FORM_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { FilingFrequencySetting } from './FilingFrequencySetting';

// Pass 9, 4.5 (research D1): the quarterly TDS statement and the QRMP GST option on the due list.
const server = setupServer();
let me: SessionUser;
let posted: unknown[];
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
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'gst.filing_frequency', value: 'quarterly' }, { key: 'gst.qrmp_days', value: { gstr1: null, gstr3b: null } }])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/escalations/rules', () => HttpResponse.json([])),
    http.get('/api/escalations/sources', () => HttpResponse.json([])),
    http.get('/api/escalations/tickets', () => HttpResponse.json([])),
    http.get('/api/alerts/summary-text', () => HttpResponse.json({ text: 'Nothing pending' })),
    http.get('/api/compliance/own-dates', () => HttpResponse.json([])),
    http.get('/api/dms/not-seen', () => HttpResponse.json([])),
    http.get('/api/compliance/due', () =>
      HttpResponse.json([
        { kind: 'tds_deposit', period: '2026-11', dueOn: '2026-12-07', filed: null },
        { kind: 'iff', period: '2026-11', dueOn: '2026-12-13', filed: null },
        { kind: 'gstr1', period: '2026-Q3', dueOn: null, note: 'Enter the quarterly days in Settings', filed: null },
        { kind: 'tds_return', period: '2026-Q3', dueOn: '2027-01-31', filed: null },
      ]),
    ),
    http.post('/api/compliance/filings', async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json({}, { status: 201 });
    }),
  );
});

it('lists the 26Q statement and asks for the quarterly days', async () => {
  me = user('accountant');
  const { container } = renderApp('/escalations');
  const card = within(await screen.findByRole('region', { name: 'Due dates' }));
  const statement = within(await card.findByRole('listitem', { name: 'TDS statement (26Q / 140) for Oct to Dec 2026 (Q3)' }));
  expect(statement.getByText(TDS_STATEMENT_FORM_NOTE)).toBeTruthy();
  expect(statement.getByText('Due 31 Jan 2027')).toBeTruthy();
  const gstr1 = within(card.getByRole('listitem', { name: 'GSTR-1 for Oct to Dec 2026 (Q3)' }));
  expect(gstr1.getByText('Enter the quarterly days in Settings')).toBeTruthy();
  expect(gstr1.queryByRole('button', { name: /Mark/ })).toBeNull();
  expect(card.getByRole('listitem', { name: 'IFF for Nov 2026' })).toBeTruthy();
  await userEvent.click(statement.getByRole('button', { name: /Mark TDS statement/ }));
  const dialog = within(await screen.findByRole('dialog'));
  await userEvent.type(dialog.getByLabelText(/Filed on/), '2026-12-20');
  await userEvent.type(dialog.getByLabelText(/Token number/), 'TOKEN-0012345');
  await userEvent.click(dialog.getByRole('button', { name: 'Save filing' }));
  await waitFor(() => expect(posted).toEqual([{ kind: 'tds_return', period: '2026-Q3', filedOn: '2026-12-20', reference: 'TOKEN-0012345' }]));
  expectEachMessageOnce(container);
});

it('the owner sets quarterly filing and the days from the CA', async () => {
  me = user('owner');
  const puts: Array<[string, unknown]> = [];
  server.use(
    http.put('/api/settings/:key', async ({ params, request }) => {
      puts.push([String(params.key), await request.json()]);
      return HttpResponse.json({});
    }),
  );
  renderWithQuery(<FilingFrequencySetting />);
  const quarterly = await screen.findByRole('radio', { name: /Quarterly \(QRMP\)/ });
  expect((quarterly as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/CA to confirm/)).toBeTruthy();
  await userEvent.type(screen.getByLabelText(/GSTR-1 day/), '13');
  await userEvent.type(screen.getByLabelText(/GSTR-3B day/), '22');
  await userEvent.click(screen.getByRole('button', { name: 'Save GST filing' }));
  await waitFor(() =>
    expect(puts).toEqual([
      ['gst.filing_frequency', { value: 'quarterly' }],
      ['gst.qrmp_days', { value: { gstr1: 13, gstr3b: 22 } }],
    ]),
  );
});
