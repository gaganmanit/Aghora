import { screen, within } from '@testing-library/react';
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

const partyId = '00000000-0000-4000-8000-0000000000c1';
const statement = (phone: string | null) => ({
  party: { id: partyId, name: 'Ram Civil Works', type: 'contractor', phone },
  from: '2026-12-01',
  to: '2026-12-31',
  openingPaise: 0,
  rows: [
    { date: '2026-12-01', docNo: 'PB/26-27/00001', narration: 'Bill RC-54', debitPaise: 0, creditPaise: 5_400_000, balancePaise: 5_400_000 },
    { date: '2026-12-05', docNo: 'PV/26-27/00001', narration: 'On account', debitPaise: 2_000_000, creditPaise: 0, balancePaise: 3_400_000 },
    { date: '2026-12-08', docNo: 'DN/26-27/00001', narration: 'Short supply', debitPaise: 896_800, creditPaise: 0, balancePaise: 2_503_200 },
  ],
  closingPaise: 2_503_200,
  side: 'we_owe',
  open: [{ id: 'b-1', docNo: 'RC-54', partyId, partyName: 'Ram Civil Works', projectId: null, projectName: null, date: '2026-12-01', dueDate: '2026-12-01', outstandingPaise: 2_503_200, kind: 'purchase_bill' }],
});

function setup(phone: string | null) {
  setTokens({ accessToken: 'tok', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get(`/api/parties/${partyId}/statement`, () => HttpResponse.json(statement(phone))),
  );
}

beforeEach(() => localStorage.clear());

describe('Party statement', () => {
  it('WhatsApp text has the balance', async () => {
    setup('9876543210');
    renderApp(`/parties/${partyId}/statement?from=2026-12-01&to=2026-12-31`);
    const table = await screen.findByRole('table', { name: 'Statement of account' });
    expect(within(table).getByText('₹25,032.00', { selector: 'td *, td' })).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Send on WhatsApp' });
    const href = link.getAttribute('href')!;
    expect(href.startsWith('https://wa.me/919876543210?text=Balance%20as%20per%20our%20books')).toBe(true);
    expect(decodeURIComponent(href.split('?text=')[1]!)).toBe('Balance as per our books on 31 Dec 2026: ₹25,032 payable to you. Please confirm.');
    expect(screen.getByText('We owe')).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('retention held is not "payable to you" (M-7)', async () => {
    setup('9876543210');
    const held = { ...statement('9876543210'), closingPaise: 7_003_200, retentionHeldPaise: 4_500_000 };
    server.use(http.get(`/api/parties/${partyId}/statement`, () => HttpResponse.json(held)));
    renderApp(`/parties/${partyId}/statement?from=2026-12-01&to=2026-12-31`);
    const link = await screen.findByRole('link', { name: 'Send on WhatsApp' });
    expect(decodeURIComponent(link.getAttribute('href')!.split('?text=')[1]!)).toBe(
      'Balance as per our books on 31 Dec 2026: ₹25,032 payable to you, and ₹45,000 retention held, not yet due. Please confirm.',
    );
    expect(screen.getByText('Of which retention held ₹45,000, not yet due')).toBeTruthy();
  });

  it('without a phone the link lets you choose the contact', async () => {
    setup(null);
    renderApp(`/parties/${partyId}/statement?from=2026-12-01&to=2026-12-31`);
    const link = await screen.findByRole('link', { name: 'Send on WhatsApp' });
    expect(link.getAttribute('href')!.startsWith('https://wa.me/?text=')).toBe(true);
  });
});

describe('Supplier page', () => {
  it('shows what we owe and links to the statement', async () => {
    setup('9876543210');
    const vendorId = '00000000-0000-4000-8000-0000000000c2';
    const owed = { ...statement('9876543210'), party: { ...statement(null).party, id: vendorId, type: 'vendor' } };
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
      http.get(`/api/parties/${vendorId}/statement`, () => HttpResponse.json(owed)),
      http.get(`/api/vendors/${vendorId}`, () => HttpResponse.json({
        id: vendorId, name: 'Fictional supplier', tradeName: null, gstin: null, pan: null, stateCode: '23', phone: '9876543210', address: null, bank: null, creditDays: 30,
        verificationStatus: 'verified', verificationRevision: null, verificationId: null, active: true, verification: null, verifications: [], items: [], orders: { issued: 0, openValuePaise: 0 },
      })),
    );
    renderApp(`/vendors/${vendorId}`);
    expect(await screen.findByText('We owe ₹25,032')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Statement' });
    expect(link.getAttribute('href')).toBe(`/parties/${vendorId}/statement`);
  });
});
