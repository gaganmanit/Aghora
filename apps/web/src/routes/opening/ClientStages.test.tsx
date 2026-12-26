import { BEFORE_ERP_CA_NOTE } from '@aghora/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 2.3: the opening's client money taken before the ERP. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const OPENING_ID = '00000000-0000-4000-8000-0000000000a3';
const bookingId = newId(), stageId = newId(), clientId = newId(), projectId = newId(), proofId = newId();
const empty = { rows: [], debitPaise: 0, creditPaise: 0 };
const current = {
  opening: {
    id: OPENING_ID, docNo: null, asOf: '2026-12-01', status: 'draft', note: null, journalEntryId: null,
    createdBy: accountant.id, createdByRole: 'accountant', createdByName: 'Accountant (fictional)',
    updatedAt: '2026-12-20T10:00:00.000Z', postedAt: null,
    bySection: { cash_bank: empty, party_dues: empty, partners: empty, ledgers: empty, client_stages: empty },
    debitPaise: 0, creditPaise: 0, differencePaise: 0,
  },
  sections: ['cash_bank', 'party_dues', 'partners', 'ledgers', 'client_stages'],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([])),
    http.get('/api/opening-balances/current', () => HttpResponse.json(current)),
    http.get('/api/bookings', () =>
      HttpResponse.json([{ id: bookingId, bookingNo: 'BK/26-27/00001', kind: 'turnkey', stage: 'booked', clientPartyId: clientId, clientName: 'Fictional Mehta', projectId, projectName: 'Fictional house' }]),
    ),
    http.get(`/api/bookings/${bookingId}`, () =>
      HttpResponse.json({ id: bookingId, stages: [{ id: stageId, lineNo: 1, name: 'Plinth', state: 'pending' }, { id: newId(), lineNo: 2, name: 'Slab', state: 'demanded' }] }),
    ),
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: proofId, title: 'Old cheque counterfoil (fictional)' }])),
  );
});

it('a part-paid stage before the ERP saves what is still due', async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.put(`/api/opening-balances/${OPENING_ID}/sections/client_stages`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(current);
    }),
  );
  renderApp('/opening-balances');
  await userEvent.click(await screen.findByRole('tab', { name: /Client money before the ERP/ }));
  expect(await screen.findByText(BEFORE_ERP_CA_NOTE)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  const booking = await screen.findByLabelText('Booking, row 1');
  await waitFor(() => expect(booking.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(booking, bookingId);
  const stage = screen.getByLabelText('Stage, row 1');
  // Only a stage not yet demanded in the app is offered.
  await waitFor(() => expect(stage.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(stage, stageId);
  await userEvent.type(screen.getByLabelText('Old demand or receipt no., row 1'), 'D-1');
  await userEvent.type(screen.getByLabelText('Its date, row 1'), '2026-11-15');
  await userEvent.type(screen.getByLabelText('Demanded, row 1'), '100000');
  await userEvent.type(screen.getByLabelText('Received, row 1'), '60000');
  const proof = screen.getByLabelText('Proof in Documents, row 1');
  await waitFor(() => expect(proof.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(proof, proofId);
  expectEachMessageOnce(document.body);
  await userEvent.click(screen.getByRole('button', { name: 'Save client money before the erp' }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(saved).toMatchObject({
    rows: [{ partyId: clientId, projectId, debitPaise: 4_000_000, creditPaise: 0, docNo: 'D-1', docDate: '2026-11-15', ref: { bookingId, stageId, kind: 'stage', demandedPaise: 10_000_000, receivedPaise: 6_000_000, proofDocumentId: proofId } }],
  });
});
