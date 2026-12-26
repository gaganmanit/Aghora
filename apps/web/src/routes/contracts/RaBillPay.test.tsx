import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { PAY_FIFO_NOTE } from '@aghora/shared';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 8, 3.5: an RA bill's pay status and Pay, with Group 1's dialog. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const RA_ID = newId(), WO_ID = newId(), CONTRACTOR = newId();
let paid: Record<string, unknown> | undefined;

const ra = {
  id: RA_ID, docNo: 'RA/26-27/00004', raSeq: 1, workOrderId: WO_ID, woNo: 'WO/26-27/00015', woTitle: 'Brickwork', woDate: '2026-11-15', woValuePaise: 24_000_000,
  contractModel: 'labour_only', contractorId: CONTRACTOR, contractorName: 'Gupta Masonry', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  billDate: '2026-12-12', fy: '26-27', contractorBillNo: null, placeOfSupply: '23', notes: null, journalEntryId: newId(), interState: false, gstRegistered: false, itcEligible: true,
  retentionBps: 900, tdsSection: '194C', tdsBps: 100, previousGrossPaise: 0, grossPaise: 18_000_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 18_000_000,
  retentionPaise: 1_620_000, tdsPaise: 180_000, advanceRecoveryPaise: 0, deductionsPaise: 0, netPayablePaise: 16_200_000, cumulativeGrossPaise: 18_000_000,
  contractor: { name: 'Gupta Masonry', gstin: null, pan: null, stateCode: '23', phone: null, address: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Site', stateCode: '23' },
  lines: [], deductions: [], attachments: [], history: [], measurements: [], createdBy: 'someone', createdAt: NOW, updatedAt: NOW, status: 'posted',
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  paid = undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/ra-bills/${RA_ID}`, () => HttpResponse.json(ra)),
    http.get(`/api/work-orders/${WO_ID}/quality-holds`, () => HttpResponse.json({ holds: [] })),
    http.get(`/api/ra-bills/${RA_ID}/payable`, () => HttpResponse.json({ docPaise: 16_200_000, openPaise: 16_200_000, waitingPaise: 0, payNowPaise: 16_200_000, status: 'unpaid' })),
    http.post(`/api/ra-bills/${RA_ID}/pay`, async ({ request }) => {
      paid = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: newId(), type: 'payment', status: 'draft', docNo: null }, { status: 201 });
    }),
    http.get('/api/vouchers/:id', () => HttpResponse.json({ code: 'STOP', message: 'Voucher page not needed in this test.' }, { status: 404 })),
  );
});

it('an approved RA bill shows Unpaid and pays its net payable', async () => {
  const { container } = renderApp(`/ra-bills/${RA_ID}`);
  expect(await screen.findByText('Unpaid')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Pay' }));
  const d = within(await screen.findByRole('dialog', { name: 'Pay RA bill RA/26-27/00004' }));
  expect(d.getByText(PAY_FIFO_NOTE)).toBeTruthy();
  const amount = d.getByLabelText(/^Amount/) as HTMLInputElement;
  await waitFor(() => expect(amount.value).toBe('162000.00'));
  await userEvent.selectOptions(d.getByLabelText('Pay from'), ACCOUNTS.bank.id);
  await userEvent.click(d.getByRole('button', { name: 'Make payment voucher' }));
  await waitFor(() => expect(paid).toBeDefined());
  expect(paid).toMatchObject({ cashBankAccountId: ACCOUNTS.bank.id, amountPaise: 16_200_000 });
  expectEachMessageOnce(container);
});

it('the RA bills list shows each bill paid, part paid or unpaid', async () => {
  server.use(
    http.get('/api/ra-bills', () => HttpResponse.json([{ ...ra, payStatus: { status: 'part_paid', openPaise: 3_400_000 } }])),
    http.get('/api/contracts/summary', () => HttpResponse.json({ fy: '26-27', raBills: { pending: 0, pendingNetPaise: 0, approvedFy: 1, approvedFyGrossPaise: 18_000_000 }, contractorPayablePaise: 3_400_000, retentionHeldPaise: 0, advanceOutstandingPaise: 0 })),
  );
  const { container } = renderApp('/ra-bills');
  expect((await screen.findAllByText('Part paid (₹34,000 left)')).length).toBeGreaterThan(0);
  expectEachMessageOnce(container);
});

it("the contractor page says what we owe and links to the statement", async () => {
  const detail = {
    id: CONTRACTOR, name: 'Gupta Masonry', gstin: null, pan: null, stateCode: '23', phone: null, address: null, trade: null, active: true,
    profile: null, suggestedTdsSection: null, rateCards: [], workOrders: [], raBills: [],
    payablePaise: 16_200_000, retentionHeldPaise: 1_620_000, advanceOutstandingPaise: 0, billedGrossPaise: 18_000_000, openWorkOrders: 0, workOrderValuePaise: 0,
  };
  server.use(
    http.get(`/api/contractors/${CONTRACTOR}`, () => HttpResponse.json(detail)),
    http.get(`/api/parties/${CONTRACTOR}/statement`, () =>
      HttpResponse.json({ party: { id: CONTRACTOR, name: 'Gupta Masonry', type: 'contractor', phone: null }, from: '2026-04-01', to: '2026-12-12', openingPaise: 0, rows: [], closingPaise: 16_200_000, side: 'we_owe', open: [] }),
    ),
  );
  const { container } = renderApp(`/contractors/${CONTRACTOR}`);
  expect(await screen.findByText('We owe ₹1,62,000')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Statement' }).getAttribute('href')).toBe(`/parties/${CONTRACTOR}/statement`);
  expectEachMessageOnce(container);
});
