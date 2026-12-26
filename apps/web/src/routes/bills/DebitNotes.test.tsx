import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const BILL_ID = '0b1e7d3a-1111-4c2d-8e5f-000000000001';
const ACCOUNTANT = user('accountant');
const TDS_NOTE = 'TDS on the original bill is unchanged. CA to confirm.';

const bill = (extra: Record<string, unknown> = {}) => ({
  id: BILL_ID, partyId: 'v1', partyName: 'Shree Cement', billNo: 'SC/101', billDate: '2026-12-01', fy: '26-27', projectId: PROJECT.id, placeOfSupply: '23', interState: false,
  tdsSection: null, notes: null, status: 'posted', docNo: 'PB/26-27/00001', createdBy: 'someone', createdAt: NOW, updatedAt: NOW,
  taxablePaise: 7_600_000, cgstPaise: 684_000, sgstPaise: 684_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 8_968_000, tdsPaise: 0, payablePaise: 8_968_000,
  lines: [{ id: 'bl-1', lineNo: 1, description: 'Cement OPC 53', hsnSac: '2523', accountId: 'a1195', projectId: PROJECT.id, qty: '200.000', unit: 'bag', gstBps: 1800, itcEligible: true, ratePaise: 38_000, taxablePaise: 7_600_000, cgstPaise: 684_000, sgstPaise: 684_000, igstPaise: 0 }],
  history: [],
  debitNotes: [],
  debitNotesPaise: 0,
  ...extra,
});

const note = (extra: Record<string, unknown> = {}) => ({
  id: 'dn-1', billId: BILL_ID, billNo: 'SC/101', billDocNo: 'PB/26-27/00001', partyId: 'v1', partyName: 'Shree Cement', projectId: PROJECT.id, date: '2026-12-12', reason: 'Damaged bags returned',
  interState: false, taxablePaise: 760_000, cgstPaise: 68_400, sgstPaise: 68_400, igstPaise: 0, totalPaise: 896_800, status: 'draft', docNo: null, journalEntryId: null,
  createdBy: ACCOUNTANT.id, createdAt: NOW, updatedAt: NOW,
  lines: [{ id: 'dl-1', billLineId: 'bl-1', lineNo: 1, description: 'Cement OPC 53', unit: 'bag', ratePaise: 38_000, gstBps: 1800, qty: '20', taxablePaise: 760_000, cgstPaise: 68_400, sgstPaise: 68_400, igstPaise: 0 }],
  tdsNote: TDS_NOTE,
  history: [],
  ...extra,
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(ACCOUNTANT)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

describe('Debit notes on a bill', () => {
  it('offers a debit note on an approved bill and shows the notes made', async () => {
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}`, () =>
        HttpResponse.json(bill({ debitNotes: [{ id: 'dn-1', docNo: 'DN/26-27/00001', date: '2026-12-12', status: 'posted', reason: 'Damaged bags returned', totalPaise: 896_800 }], debitNotesPaise: 896_800 })),
      ),
    );
    renderApp(`/bills/${BILL_ID}`);
    expect(await screen.findByRole('link', { name: 'Make debit note' })).toBeTruthy();
    const card = screen.getByRole('region', { name: 'Debit notes' });
    expect(within(card).getByText('Debit notes: ₹8,968.00')).toBeTruthy();
    expect(within(card).getByRole('link', { name: /DN\/26-27\/00001/ })).toBeTruthy();
  });

  it('does not offer a debit note on a draft bill', async () => {
    server.use(http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill({ status: 'draft', docNo: null }))));
    renderApp(`/bills/${BILL_ID}`);
    await screen.findByText('Purchase bill SC/101');
    expect(screen.queryByRole('link', { name: 'Make debit note' })).toBeNull();
  });

  it('makes a debit note for returned bags and opens it', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill())),
      http.post('/api/debit-notes', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(note(), { status: 201 });
      }),
      http.get('/api/debit-notes/dn-1', () => HttpResponse.json(note())),
    );
    renderApp(`/debit-notes/new?billId=${BILL_ID}`);
    expect(await screen.findByText(TDS_NOTE)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Cement OPC 53 quantity returned'), '20');
    await userEvent.type(screen.getByLabelText('Reason'), 'Damaged bags returned');
    expect(within(screen.getByRole('region', { name: 'Debit note totals' })).getByText('₹8,968.00')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(body).toMatchObject({ billId: BILL_ID, reason: 'Damaged bags returned', lines: [{ billLineId: 'bl-1', qty: '20' }] }));
    expect(await screen.findByRole('heading', { name: 'Draft debit note' })).toBeTruthy();
    expect(screen.getByText(TDS_NOTE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeTruthy();
  });

  it('makes a price claim with an amount instead of a quantity', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill())),
      http.post('/api/debit-notes', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(note(), { status: 201 });
      }),
      http.get('/api/debit-notes/dn-1', () => HttpResponse.json(note())),
    );
    renderApp(`/debit-notes/new?billId=${BILL_ID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Cement OPC 53 claim'), 'amount');
    await userEvent.type(screen.getByLabelText('Cement OPC 53 amount claimed'), '1000');
    await userEvent.type(screen.getByLabelText('Reason'), 'Rate agreed lower');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(body).toMatchObject({ lines: [{ billLineId: 'bl-1', taxablePaise: 100_000 }] }));
  });

  it('shows a refusal once', async () => {
    const msg = 'Line 1: this is more than was billed, counting the debit notes already made.';
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill())),
      http.post('/api/debit-notes', () => HttpResponse.json({ code: 'DEBIT_NOTE_EXCEEDS_BILL', message: msg }, { status: 422 })),
    );
    renderApp(`/debit-notes/new?billId=${BILL_ID}`);
    await userEvent.type(await screen.findByLabelText('Cement OPC 53 quantity returned'), '190');
    await userEvent.type(screen.getByLabelText('Reason'), 'Damaged bags returned');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText(msg)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('lists debit notes', async () => {
    server.use(http.get('/api/debit-notes', () => HttpResponse.json([note({ status: 'posted', docNo: 'DN/26-27/00001' })])));
    renderApp('/debit-notes');
    expect(await screen.findByRole('link', { name: 'DN/26-27/00001' })).toBeTruthy();
    expect(screen.getByText('Shree Cement')).toBeTruthy();
  });
});
