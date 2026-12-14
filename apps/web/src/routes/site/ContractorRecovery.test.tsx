import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { makeRouter } from '../../router';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import type { RecoveryRow } from './types';

const server = setupServer();
const route = '/api/wastage/recoveries';
const ref = 'RV/26-27/00215';
let row: RecoveryRow;
let writes: unknown[];
let readStatus: number;
let readRows: () => RecoveryRow[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  row = {
    id: newId(), contractorId: newId(), contractorName: 'Fictional works', projectId: PROJECT.id, projectCode: PROJECT.code,
    sourceType: 'wastage', sourceId: newId(), sourceNo: 'WS/26-27/00015', description: 'Broken bags', amountPaise: 60000,
    status: 'open', raBillRef: null, recoveredOn: null, waiveReason: null, settledByName: null, settledAt: null, createdAt: '2026-12-01T04:30:00Z',
  };
  writes = []; readStatus = 200; readRows = () => [row];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/site/contractors', () => HttpResponse.json([])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/inventory/summary', () => HttpResponse.json({ stockValuePaise: 0, stockByProject: [], wastageMtd: { valuePaise: 0, pctOfIssued: null, count: 0 }, audits: { awaitingApproval: 0 }, recoveries: { totalPaise: 60000, count: 1 } })),
    http.get(route, () => readStatus === 200 ? HttpResponse.json(readRows()) : HttpResponse.json({ code: 'READ_FAILED', message: 'Cannot confirm this recovery.' }, { status: readStatus })),
    http.post(route + '/:id/:action', async ({ request }) => { writes.push(await request.json()); return new HttpResponse(null, { status: 503 }); }),
  );
});

function show() {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/stock-control/recoveries'] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  return qc;
}

async function open(waive = false) {
  const label = waive ? 'Waive' : 'Mark recovered';
  await userEvent.click(await screen.findByRole('button', { name: label }));
  const dialog = within(await screen.findByRole('dialog'));
  const field = dialog.getByLabelText(waive ? 'Why?' : /Receipt or journal/);
  await userEvent.type(field, waive ? 'Fictional waiver' : ref.toLowerCase());
  return { dialog, field, action: dialog.getByRole('button', { name: label }) };
}

it.each(['recover', 'waive'])('confirms the server result of %s without a second write and refreshes the RA list', async kind => {
  const qc = show();
  const key = ['wastage', 'recoverable', row.contractorId];
  qc.setQueryData(key, [row]);
  const { dialog, field, action } = await open(kind === 'waive');
  await userEvent.click(action);
  const check = await dialog.findByRole('button', { name: 'Check status' });
  expect(action).toHaveProperty('disabled', true);
  expect(field).toHaveProperty('disabled', true);
  row = kind === 'waive' ? { ...row, status: 'waived', waiveReason: 'Fictional waiver' } :
    { ...row, status: 'recovered', recoveredOn: '2026-12-01', raBillRef: ref };
  await userEvent.click(check);
  await dialog.findByText(kind === 'waive' ? 'Waiver confirmed' : 'Recovery confirmed');
  expect(writes).toEqual([kind === 'waive' ? { reason: 'Fictional waiver' } : { voucherNo: ref }]);
  await waitFor(() => expect(qc.getQueryState(key)?.isInvalidated).toBe(true));
});

it('keeps the voucher through a failed lookup and permits a deliberate retry only after confirming an open row', async () => {
  show();
  const { dialog, action, field } = await open();
  await userEvent.click(action);
  readStatus = 503;
  await userEvent.click(await dialog.findByRole('button', { name: 'Check status' }));
  await dialog.findByText('Could not confirm the recovery.');
  expect(field).toHaveProperty('value', ref.toLowerCase());
  expect(action).toHaveProperty('disabled', true);
  readStatus = 200;
  await userEvent.click(dialog.getByRole('button', { name: 'Check status' }));
  await dialog.findByText('Still open');
  expect(action).toHaveProperty('disabled', false);
  expect(writes).toHaveLength(1);
});

it.each(['missing', 'amount', 'project', 'contractor', 'source'])('refuses an uncertain %s match', async mismatch => {
  show();
  const { dialog, action } = await open();
  await userEvent.click(action);
  readRows = () => mismatch === 'missing' ? [] : [{
    ...row, status: 'recovered', raBillRef: ref, recoveredOn: '2026-12-01',
    ...({ amount: { amountPaise: 61000 }, project: { projectId: newId() }, contractor: { contractorId: newId() }, source: { sourceId: newId() } }[mismatch]),
  }];
  await userEvent.click(await dialog.findByRole('button', { name: 'Check status' }));
  await dialog.findByText('Could not match this recovery.');
  expect(dialog.queryByText('Recovery confirmed')).toBeNull();
  expect(action).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(1);
});

it('shows the other voucher when settlement in another tab wins', async () => {
  server.use(http.post(route + '/:id/recover', () => {
    row = { ...row, status: 'recovered', raBillRef: 'RV/26-27/00999', recoveredOn: '2026-12-01' };
    return HttpResponse.json({ code: 'RECOVERY_NOT_OPEN', message: 'Already recovered.' }, { status: 409 });
  }));
  show();
  const { dialog, action } = await open();
  await userEvent.click(action);
  await userEvent.click(await dialog.findByRole('button', { name: 'Check status' }));
  await dialog.findByText('Already settled');
  expect(dialog.getByText(/RV\/26-27\/00999/)).toBeTruthy();
  expect(dialog.queryByText('Recovery confirmed')).toBeNull();
});

it('keeps the voucher editable on a definite credit shortfall', async () => {
  server.use(http.post(route + '/:id/recover', () => HttpResponse.json({ code: 'VOUCHER_SHORT', message: 'Insufficient site credit.' }, { status: 422 })));
  show();
  const { dialog, action, field } = await open();
  await userEvent.click(action);
  await dialog.findByText('Insufficient site credit.');
  expect(action).toHaveProperty('disabled', false);
  expect(field).toHaveProperty('value', ref.toLowerCase());
});

it.each(['read', 'write', 'check'])('clears cached settlement details when %s access is denied', async phase => {
  if (phase === 'write') server.use(http.post(route + '/:id/recover', () => HttpResponse.json({ code: 'FORBIDDEN', message: 'Access denied.' }, { status: 403 })));
  const qc = show();
  const { dialog, action } = await open();
  if (phase === 'read') {
    readStatus = 403;
    await act(async () => { await qc.refetchQueries({ queryKey: ['recoveries'] }); });
  } else {
    await userEvent.click(action);
    if (phase === 'check') {
      readStatus = 403;
      await userEvent.click(await dialog.findByRole('button', { name: 'Check status' }));
    }
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByText(row.contractorName)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mark recovered' })).toBeNull();
});
