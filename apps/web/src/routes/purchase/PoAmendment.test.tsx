import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { PoDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const MANAGER = user('manager');
const OWNER = user('owner');

function po(extra: Partial<PoDetail> = {}): PoDetail {
  return {
    id: 'po-1', docNo: 'PO/26-27/00001', vendorId: 'v1', vendorName: 'Shree Cement', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
    poDate: '2026-12-06', expectedDate: null, placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'partial',
    shortCloseReason: null, issuedAt: NOW, createdAt: NOW, updatedAt: NOW, createdBy: OWNER.id, createdByName: 'Owner',
    taxablePaise: 3_800_000, cgstPaise: 342_000, sgstPaise: 342_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 4_484_000,
    vendor: { name: 'Shree Cement', tradeName: null, phone: null, gstin: '23ABCDE1234F1Z5' },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
    lines: [
      { id: 'l1', lineNo: 1, itemId: 'i1', itemCode: 'CEM', description: 'Cement OPC 53', hsnSac: '2523', unit: 'bag', qty: '100', ratePaise: 38_000, gstBps: 1800, taxablePaise: 3_800_000, cgstPaise: 342_000, sgstPaise: 342_000, igstPaise: 0, receivedQty: '60', rejectedQty: '0', billedQty: '0', indentLineId: null, indentId: null, indentNo: null },
    ],
    receipts: [],
    bills: [],
    history: [],
    amendmentNo: 0,
    pendingAmendment: null,
    amendments: [],
    ...extra,
  } as PoDetail;
}

function as(me: ReturnType<typeof user>) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/items', () => HttpResponse.json([])),
    http.get('/api/vendor-items', () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('Change an issued purchase order', () => {
  it('sends the changed line and the reason, then shows the change waiting for approval', async () => {
    as(MANAGER);
    let current = po();
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/purchase-orders/po-1', () => HttpResponse.json(current)),
      http.post('/api/purchase-orders/po-1/amend', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        current = po({ pendingAmendment: { reason: 'Slab needs more cement', lines: [{ lineId: 'l1', qty: '150', ratePaise: 38_000 }], id: 'amend-1', proposedBy: MANAGER.id, proposedAt: NOW, oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 } });
        return HttpResponse.json(current);
      }),
    );
    renderApp('/purchase-orders/po-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change this order' });
    expect(within(dialog).getByText('60 bag received; cannot go below that')).toBeTruthy();
    const qty = within(dialog).getByLabelText('Cement OPC 53 quantity');
    await userEvent.clear(qty);
    await userEvent.type(qty, '150');
    await userEvent.type(within(dialog).getByLabelText('Why is the order changing?'), 'Slab needs more cement');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for approval' }));
    await waitFor(() => expect(body).toEqual({ reason: 'Slab needs more cement', lines: [{ lineId: 'l1', qty: '150', ratePaise: 38_000 }] }));
    const pending = await screen.findByRole('region', { name: 'Change waiting for approval' });
    expect(within(pending).getByText('Slab needs more cement')).toBeTruthy();
    expect(within(pending).getByText('₹44,840.00 → ₹67,260.00')).toBeTruthy();
    // The proposer cannot approve their own change; they can withdraw it.
    expect(within(pending).queryByRole('button', { name: 'Approve change' })).toBeNull();
    expect(within(pending).getByRole('button', { name: 'Withdraw change' })).toBeTruthy();
  });

  it('shows a refusal once, inside the dialog', async () => {
    as(MANAGER);
    const msg = 'Line 1: 60 bag has already been received, so the quantity cannot go below that.';
    server.use(
      http.get('/api/purchase-orders/po-1', () => HttpResponse.json(po())),
      http.post('/api/purchase-orders/po-1/amend', () => HttpResponse.json({ code: 'PO_QTY_BELOW_RECEIVED', message: msg }, { status: 422 })),
    );
    renderApp('/purchase-orders/po-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change this order' });
    const qty = within(dialog).getByLabelText('Cement OPC 53 quantity');
    await userEvent.clear(qty);
    await userEvent.type(qty, '120');
    await userEvent.type(within(dialog).getByLabelText('Why is the order changing?'), 'Less needed now');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for approval' }));
    expect(await within(dialog).findByText(msg)).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('does not send a quantity below what was received', async () => {
    as(MANAGER);
    let sent = 0;
    server.use(
      http.get('/api/purchase-orders/po-1', () => HttpResponse.json(po())),
      http.post('/api/purchase-orders/po-1/amend', () => {
        sent += 1;
        return HttpResponse.json(po());
      }),
    );
    renderApp('/purchase-orders/po-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change this order' });
    const qty = within(dialog).getByLabelText('Cement OPC 53 quantity');
    await userEvent.clear(qty);
    await userEvent.type(qty, '50');
    await userEvent.type(within(dialog).getByLabelText('Why is the order changing?'), 'Less needed now');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send for approval' }));
    expect(within(dialog).getByText('Not below 60 bag')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toBe(0);
  });

  it('lets the owner approve a waiting change, and lists the amendment with its date and reason', async () => {
    as(OWNER);
    let current = po({ pendingAmendment: { reason: 'Slab needs more cement', lines: [{ lineId: 'l1', qty: '150', ratePaise: 38_000 }], id: 'amend-1', proposedBy: MANAGER.id, proposedAt: NOW, oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 } });
    let approved: unknown;
    server.use(
      http.get('/api/purchase-orders/po-1', () => HttpResponse.json(current)),
      http.post('/api/purchase-orders/po-1/amendment/approve', async ({ request }) => {
        approved = await request.json();
        // Approved at 01:30 on 13 Dec in India, still 12 Dec in UTC.
        current = po({ amendmentNo: 1, totalPaise: 6_726_000, amendments: [{ amendmentNo: 1, reason: 'Slab needs more cement', oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000, createdBy: MANAGER.id, createdAt: NOW, approvedBy: OWNER.id, approvedAt: '2026-12-12T20:00:00.000Z' }] });
        return HttpResponse.json(current);
      }),
    );
    renderApp('/purchase-orders/po-1');
    const pending = await screen.findByRole('region', { name: 'Change waiting for approval' });
    await userEvent.click(within(pending).getByRole('button', { name: 'Approve change' }));
    // The decision names the change the screen showed.
    await waitFor(() => expect(approved).toEqual({ amendmentId: 'amend-1' }));
    expect(await screen.findByText('Amendment 1, 13 Dec 2026: Slab needs more cement')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Change waiting for approval' })).toBeNull();
  });

  it('shows the day the change was proposed in India', async () => {
    as(OWNER);
    // 00:30 on 13 Dec in India.
    server.use(http.get('/api/purchase-orders/po-1', () => HttpResponse.json(po({ pendingAmendment: { id: 'amend-1', reason: 'Late night change', lines: [{ lineId: 'l1', qty: '150', ratePaise: 38_000 }], proposedBy: MANAGER.id, proposedAt: '2026-12-12T19:00:00.000Z', oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 } }))));
    renderApp('/purchase-orders/po-1');
    const pending = await screen.findByRole('region', { name: 'Change waiting for approval' });
    expect(within(pending).getByText('Proposed on 13 Dec 2026')).toBeTruthy();
  });

  it('keeps the rate of a line already received', async () => {
    as(MANAGER);
    server.use(http.get('/api/purchase-orders/po-1', () => HttpResponse.json(po())));
    renderApp('/purchase-orders/po-1');
    await userEvent.click(await screen.findByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change this order' });
    expect((within(dialog).getByLabelText('Cement OPC 53 rate') as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).getByText('Received; for a price difference make a debit note')).toBeTruthy();
  });

  it('asks why when a change is rejected', async () => {
    as(OWNER);
    let comment: unknown;
    const pendingPo = po({ pendingAmendment: { reason: 'Slab needs more cement', lines: [{ lineId: 'l1', qty: '150', ratePaise: 38_000 }], id: 'amend-1', proposedBy: newId(), proposedAt: NOW, oldTotalPaise: 4_484_000, newTotalPaise: 6_726_000 } });
    server.use(
      http.get('/api/purchase-orders/po-1', () => HttpResponse.json(pendingPo)),
      http.post('/api/purchase-orders/po-1/amendment/reject', async ({ request }) => {
        comment = await request.json();
        return HttpResponse.json(po());
      }),
    );
    renderApp('/purchase-orders/po-1');
    const pending = await screen.findByRole('region', { name: 'Change waiting for approval' });
    await userEvent.click(within(pending).getByRole('button', { name: 'Reject change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this change?' });
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Use the next order');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject change' }));
    await waitFor(() => expect(comment).toEqual({ amendmentId: 'amend-1', comment: 'Use the next order' }));
  });
});

describe('Printed order', () => {
  it('prints a line for each amendment with its date and reason', async () => {
    as(OWNER);
    server.use(
      http.get('/api/purchase-orders/po-1', () =>
        HttpResponse.json(po({ amendmentNo: 1, amendments: [{ amendmentNo: 1, reason: 'Slab needs more cement', approvedAt: '2026-12-12T19:00:00.000Z' }] })),
      ),
    );
    renderApp('/purchase-orders/po-1/print');
    expect(await screen.findByText('Amendment 1, 13 Dec 2026: Slab needs more cement')).toBeTruthy();
  });
});
