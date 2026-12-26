import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { PoForm } from './PoForm';
import { PartyForm } from '../masters/PartyForm';
import type { Item, VendorRow } from './types';

/** Pass 11, 1.5: the order fixes a vendor's missing state in a side panel and keeps what was typed. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const CEMENT: Item = { id: newId(), code: 'CEM-OPC53', name: 'Cement OPC 53', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800, reorderLevel: null, active: true, createdAt: NOW };
const SAND: VendorRow = {
  id: newId(), name: 'Fictional Sand Supplier', tradeName: null, gstin: null, pan: null, stateCode: null, phone: null, address: null, creditDays: null,
  verificationStatus: 'verified', verifiedAt: NOW, active: true, itemCount: 0, openOrders: 0, openValuePaise: 0,
};
let vendors: VendorRow[] = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  vendors = [SAND];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/items', () => HttpResponse.json([CEMENT])),
    http.get('/api/vendors', () => HttpResponse.json(vendors)),
    http.get('/api/vendor-items', () => HttpResponse.json([])),
    http.get('/api/items/:id/purchase-history', () => HttpResponse.json({ rows: [] })),
  );
});

describe('vendor state from the order', () => {
  it("Set the vendor's state opens the side panel and keeps the order", async () => {
    let patched: unknown;
    server.use(
      http.patch(`/api/parties/${SAND.id}`, async ({ request }) => {
        patched = await request.json();
        vendors = [{ ...SAND, stateCode: '27' }];
        return HttpResponse.json({ ...SAND, stateCode: '27', type: 'vendor', warnings: [] });
      }),
    );
    renderWithQuery(<PoForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Vendor'), SAND.id);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), CEMENT.id);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '10');
    await userEvent.type(screen.getByLabelText('Line 1 rate'), '380');
    await userEvent.click(screen.getByRole('button', { name: "Set the vendor's state" }));
    const panel = await screen.findByRole('dialog', { name: /Fictional Sand Supplier/ });
    expect((within(panel).getByLabelText('State') as HTMLSelectElement).value).toBe('');
    await userEvent.selectOptions(within(panel).getByLabelText('State'), '27');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual({ stateCode: '27' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('button', { name: "Set the vendor's state" })).toBeNull());
    expect(screen.getByText(/27 Maharashtra/)).toBeTruthy();
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '10');
    expect(screen.getByLabelText('Line 1 rate')).toHaveProperty('value', '380.00');
    expect(screen.getByLabelText('Vendor')).toHaveProperty('value', SAND.id);
  });

  it('a refusal is said once, in the panel', async () => {
    server.use(
      http.patch(`/api/parties/${SAND.id}`, () => HttpResponse.json({ code: 'VALIDATION', message: 'GSTIN state does not match state code' }, { status: 400 })),
    );
    renderWithQuery(<PoForm onSaved={vi.fn()} />);
    await userEvent.selectOptions(await screen.findByLabelText('Vendor'), SAND.id);
    await userEvent.click(screen.getByRole('button', { name: "Set the vendor's state" }));
    const panel = await screen.findByRole('dialog', { name: /Fictional Sand Supplier/ });
    await userEvent.selectOptions(within(panel).getByLabelText('State'), '23');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText('GSTIN state does not match state code')).toBeTruthy();
    expectEachMessageOnce(document.body);
  });
});

describe('party form state', () => {
  it("a new vendor starts in the firm's state; a GSTIN sets it", async () => {
    renderWithQuery(<PartyForm type="vendor" onDone={vi.fn()} />);
    const state = (await screen.findByLabelText('State')) as HTMLSelectElement;
    await waitFor(() => expect(state.value).toBe('23'));
    await userEvent.type(screen.getByLabelText('GSTIN'), '27AAAFP1234B1Z5');
    await waitFor(() => expect(state.value).toBe('27'));
  });
});
