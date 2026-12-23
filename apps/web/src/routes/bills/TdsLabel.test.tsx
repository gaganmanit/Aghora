import { TDS_SECTION_393_NOTE } from '@aghora/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { BillDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');

function bill(): BillDetail {
  return {
    id: newId(), partyId: PARTIES.contractor.id, partyName: PARTIES.contractor.name, billNo: 'INV-12', billDate: '2026-12-11', fy: '26-27',
    projectId: PROJECT.id, placeOfSupply: '23', interState: false, tdsSection: '194C-OTH', tdsBps: 200, notes: null,
    taxablePaise: 350_000, cgstPaise: 31_500, sgstPaise: 31_500, igstPaise: 0, roundOffPaise: 0, totalPaise: 413_000, tdsPaise: 7_000, payablePaise: 406_000,
    status: 'submitted', docNo: null, journalEntryId: null, createdBy: accountant.id, createdByName: 'Asha', createdByRole: 'accountant',
    createdAt: '2026-12-11T04:00:00Z', updatedAt: '2026-12-11T04:00:00Z',
    lines: [{ lineNo: 1, description: 'Cement OPC 53', hsnSac: '2523', accountId: ACCOUNTS.materials.id, projectId: null, qty: '10.000', unit: 'bag', ratePaise: 35_000, gstBps: 1800, itcEligible: true, taxablePaise: 350_000, cgstPaise: 31_500, sgstPaise: 31_500, igstPaise: 0 }],
    attachments: [], history: [],
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
  );
});

describe('TDS label on a bill (Pass 9, 1.3)', () => {
  it('bill page shows the note once', async () => {
    const b = bill();
    server.use(http.get(`/api/purchase-bills/${b.id}`, () => HttpResponse.json(b)));
    const { container } = renderApp(`/bills/${b.id}`);
    expect(await screen.findByRole('heading', { name: 'Purchase bill INV-12' })).toBeTruthy();
    expect(screen.getByText('194C contractor (firm or company) @ 2%')).toBeTruthy();
    const withNote = Array.from(container.querySelectorAll('*')).filter(
      (el) => el.children.length === 0 && (el.textContent ?? '').includes(TDS_SECTION_393_NOTE),
    );
    expect(withNote).toHaveLength(1);
    expectEachMessageOnce(container);
  });
});
