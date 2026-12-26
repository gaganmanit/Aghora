import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { ERROR_MESSAGES } from '@aghora/shared';

/** Pass 8, 1.3: the supplier's credit note on a debit note. */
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

describe("Supplier's credit note", () => {
  it('a new debit note sends the supplier credit note', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(`/api/purchase-bills/${BILL_ID}`, () => HttpResponse.json(bill())),
      http.post('/api/debit-notes', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(note({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-12' }), { status: 201 });
      }),
      http.get('/api/debit-notes/dn-1', () => HttpResponse.json(note({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-12' }))),
    );
    renderApp(`/debit-notes/new?billId=${BILL_ID}`);
    await userEvent.type(await screen.findByLabelText('Cement OPC 53 quantity returned'), '20');
    await userEvent.type(screen.getByLabelText('Reason'), 'Damaged bags returned');
    await userEvent.type(screen.getByLabelText("Supplier's credit note no."), 'CN-45');
    await userEvent.type(screen.getByLabelText("Supplier's credit note date"), '2026-12-12');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(body).toMatchObject({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-12' }));
    expect(await screen.findByText('CN-45')).toBeTruthy();
  });

  it('a draft without it says so once and can add it', async () => {
    let patched: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/debit-notes/dn-1', () => HttpResponse.json(note())),
      http.patch('/api/debit-notes/dn-1', async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(note({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-12' }));
      }),
    );
    const { container } = renderApp('/debit-notes/dn-1');
    expect(await screen.findByText(ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Supplier's credit note no."), 'CN-45');
    await userEvent.type(screen.getByLabelText("Supplier's credit note date"), '2026-12-12');
    await userEvent.click(screen.getByRole('button', { name: 'Save credit note' }));
    await waitFor(() => expect(patched).toEqual({ supplierNoteNo: 'CN-45', supplierNoteDate: '2026-12-12' }));
    expectEachMessageOnce(container);
  });

  it('a note that needs no supplier credit note (unregistered supplier or no GST) does not ask for one (I-2)', async () => {
    server.use(http.get('/api/debit-notes/dn-1', () => HttpResponse.json(note({ supplierNoteNeeded: false, cgstPaise: 0, sgstPaise: 0 }))));
    renderApp('/debit-notes/dn-1');
    expect(await screen.findByText('Damaged bags returned')).toBeTruthy();
    expect(screen.queryByText(ERROR_MESSAGES.SUPPLIER_NOTE_REQUIRED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save credit note' })).toBeNull();
  });
});
