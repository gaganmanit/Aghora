import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';

/** Pass 9, 3.2: an issue given back to stock, from the item's movements on a 390 px phone. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const itemId = newId();
const TODAY = todayIst();
const cement: StockBalance = {
  projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, itemId, itemCode: 'FIC-CEM', itemName: 'Fictional cement OPC 53',
  category: 'material', uom: 'bag', reorderLevel: null, qty: '80.000', receivedQty: '100.000', issuedQty: '20.000', lastMovement: TODAY, low: false,
};
const movement = (over: Record<string, unknown>) => ({
  id: newId(), date: TODAY, type: 'ISSUE', projectId: PROJECT.id, projectCode: PROJECT.code, itemId, itemName: cement.itemName, uom: 'bag', qty: '-20.000',
  sourceType: 'issue', sourceId: null, sourceNo: null, note: null, contractorId: null, contractorName: 'Verma Constructions (fictional)', workOrderId: null, workOrderNo: null,
  slipId: null, returnedQty: '0.000', createdByName: 'supervisor user', createdAt: `${TODAY}T05:00:00.000Z`, ...over,
});
const todays = movement({});
const older = movement({ date: '2026-12-01', qty: '-5.000', contractorName: null, createdAt: '2026-12-01T05:00:00.000Z' });
// Review M-8: keyed in today for yesterday; the supervisor can still give it back.
const backlog = movement({ date: '2026-12-01', qty: '-4.000', contractorName: null });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/stock/balances', () => HttpResponse.json([cement])),
    http.get('/api/stock/low', () => HttpResponse.json({ rows: [] })),
    http.get('/api/stock/movements', () => HttpResponse.json([todays, older])),
  );
});

describe('return to stock', () => {
  it('the day\'s issue goes back, an older one is for the manager', async () => {
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    server.use(
      http.post('/api/stock/issues/:id/return', async ({ request }) => {
        sent = { url: new URL(request.url).pathname, body: (await request.json()) as Record<string, unknown> };
        return HttpResponse.json({ ...todays, id: newId(), type: 'RETURN', qty: '8.000' }, { status: 201 });
      }),
    );
    renderApp('/stock');
    await userEvent.click(await screen.findByText('Fictional cement OPC 53'));
    const drawer = await screen.findByRole('dialog', { name: 'Fictional cement OPC 53' });
    const buttons = await within(drawer).findAllByRole('button', { name: 'Return to stock' });
    // Only today's issue: the older one needs the manager.
    expect(buttons).toHaveLength(1);
    await userEvent.click(buttons[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Return to stock' });
    expect(within(dialog).getByText(/20 bag issued to Verma Constructions \(fictional\)/)).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('Quantity returned (bag)'), '21');
    await userEvent.type(within(dialog).getByLabelText('Why is it returned?'), 'Unused after the pour');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return to stock' }));
    expect(await within(dialog).findByText('Return 20 bag or less')).toBeTruthy();
    expect(sent).toBeUndefined();
    await userEvent.clear(within(dialog).getByLabelText('Quantity returned (bag)'));
    await userEvent.type(within(dialog).getByLabelText('Quantity returned (bag)'), '8');
    expect(dialog.textContent).not.toMatch(/₹/);
    expectEachMessageOnce(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return to stock' }));
    await waitFor(() => expect(sent).toBeTruthy());
    expect(sent!.url).toBe(`/api/stock/issues/${todays.id}/return`);
    expect(sent!.body).toEqual({ qty: '8', reason: 'Unused after the pour', date: TODAY, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), expectedOperatorId: supervisor.id });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Return to stock' })).toBeNull());
  });

  // Review I-4: a lost answer is retried with the same request id, so the return is saved once.
  it('a retry after a dropped connection sends the same request id', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post('/api/stock/issues/:id/return', async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        if (bodies.length === 1) return HttpResponse.error();
        return HttpResponse.json({ ...todays, id: newId(), type: 'RETURN', qty: '8.000' }, { status: 200 });
      }),
    );
    renderApp('/stock');
    await userEvent.click(await screen.findByText('Fictional cement OPC 53'));
    const drawer = await screen.findByRole('dialog', { name: 'Fictional cement OPC 53' });
    await userEvent.click((await within(drawer).findAllByRole('button', { name: 'Return to stock' }))[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Return to stock' });
    expect(within(dialog).queryByLabelText('Date')).toBeNull();
    await userEvent.type(within(dialog).getByLabelText('Quantity returned (bag)'), '8');
    await userEvent.type(within(dialog).getByLabelText('Why is it returned?'), 'Unused after the pour');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return to stock' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Return to stock' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]!.requestId).toBe(bodies[0]!.requestId);
  });

  // Re-review I-4: a 409 or an error keeps the id until the form is changed, so a second tap on
  // the same form can never save twice; a changed quantity is a new request.
  it('a refusal keeps the request id until the form changes', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server.use(
      http.post('/api/stock/issues/:id/return', async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        if (bodies.length === 1) return HttpResponse.json({ code: 'SERVER_ERROR', message: 'Something went wrong' }, { status: 500 });
        if (bodies.length === 2) return HttpResponse.json({ code: 'STOCK_RETURN_CHANGED', message: 'This return was already saved with other details.' }, { status: 409 });
        if (bodies.length === 3) return HttpResponse.json({ code: 'STOCK_RETURN_CHANGED', message: 'This return was already saved with other details.' }, { status: 409 });
        return HttpResponse.json({ ...todays, id: newId(), type: 'RETURN', qty: '7.000' }, { status: 201 });
      }),
    );
    renderApp('/stock');
    await userEvent.click(await screen.findByText('Fictional cement OPC 53'));
    const drawer = await screen.findByRole('dialog', { name: 'Fictional cement OPC 53' });
    await userEvent.click((await within(drawer).findAllByRole('button', { name: 'Return to stock' }))[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Return to stock' });
    await userEvent.type(within(dialog).getByLabelText('Quantity returned (bag)'), '8');
    await userEvent.type(within(dialog).getByLabelText('Why is it returned?'), 'Unused after the pour');
    const tap = () => userEvent.click(within(dialog).getByRole('button', { name: 'Return to stock' }));
    await tap();
    await waitFor(() => expect(bodies).toHaveLength(1));
    await tap();
    await waitFor(() => expect(bodies).toHaveLength(2));
    await tap();
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(new Set(bodies.map((b) => b.requestId)).size).toBe(1);
    const quantity = within(dialog).getByLabelText('Quantity returned (bag)');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '7');
    await tap();
    await waitFor(() => expect(bodies).toHaveLength(4));
    expect(bodies[3]).toMatchObject({ qty: '7' });
    expect(bodies[3]!.requestId).not.toBe(bodies[2]!.requestId);
  });

  it('an issue keyed in today for an earlier day can be returned on site', async () => {
    server.use(http.get('/api/stock/movements', () => HttpResponse.json([backlog, older])));
    renderApp('/stock');
    await userEvent.click(await screen.findByText('Fictional cement OPC 53'));
    const drawer = await screen.findByRole('dialog', { name: 'Fictional cement OPC 53' });
    expect(await within(drawer).findAllByRole('button', { name: 'Return to stock' })).toHaveLength(1);
  });
});

