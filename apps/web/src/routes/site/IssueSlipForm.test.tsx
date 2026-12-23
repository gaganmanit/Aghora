import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { StockBalance } from '../purchase/types';

/** Pass 9, 3.1: several items issued on one slip, from the supervisor's phone. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const contractorId = newId();
const orderId = newId();
const balance = (name: string, uom: string, qty: string): StockBalance => ({
  projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId: newId(), itemCode: name.slice(0, 3).toUpperCase(), itemName: name,
  category: 'material', uom, reorderLevel: null, qty, receivedQty: qty, issuedQty: '0.000', lastMovement: '2026-12-20', low: false,
});
const cement = balance('Fictional cement OPC 53', 'bag', '100.000');
const sand = balance('Fictional river sand', 'brass', '10.000');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  // A 390 px phone.
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/stock/balances', () => HttpResponse.json([cement, sand])),
    http.get('/api/work-orders', () => HttpResponse.json([{ id: orderId, docNo: 'WO/26-27/00001', title: 'Fictional slab work', contractorId, contractorName: 'Verma Constructions (fictional)' }])),
  );
});

describe('issue slip', () => {
  it('contractor chosen once', async () => {
    let sent: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/stock/issue-slips', async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ slipId: newId(), movements: [] }, { status: 201 });
      }),
    );
    const { container } = renderApp('/stock/issue');
    expect(await screen.findByRole('heading', { name: 'Issue material' })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('Site')).toHaveProperty('value', PROJECT.id));
    await screen.findByRole('option', { name: 'Verma Constructions (fictional)' });
    await userEvent.selectOptions(screen.getByLabelText('Given to (contractor)'), contractorId);
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), cement.itemId);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '20');
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await userEvent.selectOptions(screen.getByLabelText('Line 2 item'), sand.itemId);
    await userEvent.type(screen.getByLabelText('Line 2 quantity'), '2');
    // One contractor field for the whole slip.
    expect(screen.getAllByLabelText('Given to (contractor)')).toHaveLength(1);
    expect(container.textContent).not.toMatch(/₹/);
    expectEachMessageOnce(container);
    await userEvent.click(screen.getByRole('button', { name: 'Issue material' }));
    await waitFor(() => expect(sent).toBeTruthy());
    expect(sent).toMatchObject({
      projectId: PROJECT.id,
      contractorId,
      expectedOperatorId: supervisor.id,
      lines: [{ itemId: cement.itemId, qty: '20' }, { itemId: sand.itemId, qty: '2' }],
    });
    expect(sent!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys((sent!.lines as object[])[0]!)).toEqual(['itemId', 'qty']);
  });

  it('a short line is named and the slip stays', async () => {
    server.use(
      http.post('/api/stock/issue-slips', () =>
        HttpResponse.json({ code: 'INSUFFICIENT_STOCK', message: 'Only 12 bag of Fictional cement OPC 53 is on hand at P001' }, { status: 422 }),
      ),
    );
    const { container } = renderApp('/stock/issue');
    await waitFor(() => expect(screen.getByLabelText('Site')).toHaveProperty('value', PROJECT.id));
    await userEvent.selectOptions(screen.getByLabelText('Line 1 item'), cement.itemId);
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '20');
    await userEvent.click(screen.getByRole('button', { name: 'Issue material' }));
    expect(await screen.findByText('Only 12 bag of Fictional cement OPC 53 is on hand at P001')).toBeTruthy();
    expect(screen.getByLabelText('Line 1 quantity')).toHaveProperty('value', '20');
    expectEachMessageOnce(container);
  });
});
