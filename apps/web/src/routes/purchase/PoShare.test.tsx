import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { PoDetail } from './types';

vi.mock('./poPdf', () => ({
  buildPoPdf: () => ({ output: () => new Blob(['%PDF fictional'], { type: 'application/pdf' }) }),
  poPdfFilename: () => 'PO-26-27-00052.pdf',
}));

/** Pass 9, 1.7: send the approved order to the supplier on WhatsApp. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
afterAll(() => server.close());

const accountant = user('accountant');
const T0 = '2026-12-13T00:00:00.000Z';
const id = newId();
const order = (over: Partial<PoDetail> = {}): PoDetail => ({
  id, docNo: 'PO/26-27/00052', vendorId: newId(), vendorName: 'Fictional brick kiln', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  poDate: '2026-12-13', expectedDate: '2026-12-18', placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'open', shortCloseReason: null,
  issuedAt: T0, createdAt: T0, updatedAt: T0, createdBy: accountant.id, createdByName: accountant.name, createdByRole: 'accountant',
  taxablePaise: 100_000, cgstPaise: 6_000, sgstPaise: 6_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 112_000,
  vendor: { name: 'Fictional brick kiln', tradeName: null, phone: '9826011122' }, site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
  lines: [{ id: newId(), lineNo: 1, itemId: newId(), itemCode: 'FIC-BRK', description: 'Fictional bricks', hsnSac: null, unit: 'nos', qty: '1000.000', ratePaise: 100, gstBps: 1200, taxablePaise: 100_000, cgstPaise: 6_000, sgstPaise: 6_000, igstPaise: 0, receivedQty: '0.000', rejectedQty: '0.000', billedQty: '0.000', indentLineId: null, indentId: null, indentNo: null }],
  receipts: [], bills: [], history: [],
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
  );
});

describe('send the order on WhatsApp', () => {
  it('shares the PDF with the wa.me message, then shows when it was sent', async () => {
    let current = order();
    let sent = 0;
    server.use(
      http.get(`/api/purchase-orders/${id}`, () => HttpResponse.json(current)),
      http.get(`/api/purchase-orders/${id}/share-text`, () => HttpResponse.json({ phone: '9826011122', text: 'PO PO/26-27/00052 from Aghora Buildcon for P001: 1 item, deliver by 18 Dec 2026.' })),
      http.post(`/api/purchase-orders/${id}/sent`, () => {
        sent += 1;
        current = order({ sentAt: '2026-12-14T05:00:00.000Z', sentBy: accountant.id, sentByName: 'Asha Accounts' });
        return HttpResponse.json({ sentAt: current.sentAt, sentBy: accountant.id, sentByName: 'Asha Accounts' });
      }),
    );
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { container } = renderApp(`/purchase-orders/${id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send to supplier on WhatsApp' }));
    await waitFor(() => expect(sent).toBe(1));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/wa\.me\/919826011122\?text=PO%20PO%2F26-27%2F00052/), '_blank', 'noopener');
    expect(String(open.mock.calls[0]![0])).not.toContain('%E2%82%B9');
    expect(await screen.findByText('Sent 14 Dec 2026 by Asha Accounts')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('no button on a draft', async () => {
    server.use(http.get(`/api/purchase-orders/${id}`, () => HttpResponse.json(order({ status: 'draft', docNo: null, issuedAt: null }))));
    renderApp(`/purchase-orders/${id}`);
    expect(await screen.findByRole('heading', { name: 'Draft purchase order' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to supplier on WhatsApp' })).toBeNull();
  });
});
