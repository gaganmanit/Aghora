import { PAID_BEFORE_ERP_NOTE } from '@aghora/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 2.6: the opening's land payments made before the ERP. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const OPENING_ID = '00000000-0000-4000-8000-0000000000a2';
const jvId = newId(), trancheId = newId(), projectId = newId(), proofId = newId();
const empty = { rows: [], debitPaise: 0, creditPaise: 0 };
const current = {
  opening: {
    id: OPENING_ID, docNo: null, asOf: '2026-12-01', status: 'draft', note: null, journalEntryId: null,
    createdBy: accountant.id, createdByRole: 'accountant', createdByName: 'Accountant (fictional)',
    updatedAt: '2026-12-20T10:00:00.000Z', postedAt: null,
    bySection: { cash_bank: empty, party_dues: empty, partners: empty, ledgers: empty, jv_tranches: empty },
    debitPaise: 0, creditPaise: 0, differencePaise: 0,
  },
  sections: ['cash_bank', 'party_dues', 'partners', 'ledgers', 'jv_tranches'],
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
    http.get('/api/jv', () => HttpResponse.json([{ id: jvId, code: 'JV-OLD', name: 'Fictional old parcel', projectId }])),
    http.get(`/api/jv/${jvId}`, () =>
      HttpResponse.json({ id: jvId, code: 'JV-OLD', name: 'Fictional old parcel', projectId, tranches: [{ id: trancheId, lineNo: 1, name: 'Advance on signing', amountPaise: 50_000_000 }] }),
    ),
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: proofId, title: 'Old cheque counterfoil (fictional)' }])),
  );
});

it('a land payment before the ERP saves its tranche, day, reference and proof', async () => {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.put(`/api/opening-balances/${OPENING_ID}/sections/jv_tranches`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(current);
    }),
  );
  renderApp('/opening-balances');
  await userEvent.click(await screen.findByRole('tab', { name: /Land payments before the ERP/ }));
  expect(await screen.findByText(`${PAID_BEFORE_ERP_NOTE}.`)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Add payment' }));
  const pick = await screen.findByLabelText('Land payment, row 1');
  await waitFor(() => expect(pick.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(pick, trancheId);
  await userEvent.type(screen.getByLabelText('Paid on, row 1'), '2026-11-15');
  await userEvent.type(screen.getByLabelText('Cheque or transfer reference, row 1'), 'Cheque 004512');
  await userEvent.type(screen.getByLabelText('Amount paid, row 1'), '500000');
  const proof = screen.getByLabelText('Proof in Documents, row 1');
  await waitFor(() => expect(proof.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(proof, proofId);
  expectEachMessageOnce(document.body);
  await userEvent.click(screen.getByRole('button', { name: 'Save land payments before the erp' }));
  await waitFor(() => expect(saved).toBeDefined());
  expect(saved).toMatchObject({
    rows: [{ partyId: null, projectId, debitPaise: 50_000_000, creditPaise: 0, docNo: 'Cheque 004512', docDate: '2026-11-15', ref: { trancheId, paidOn: '2026-11-15', reference: 'Cheque 004512', proofDocumentId: proofId } }],
  });
});
