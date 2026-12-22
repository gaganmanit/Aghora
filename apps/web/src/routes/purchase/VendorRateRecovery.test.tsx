import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { makeRouter } from '../../router';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient, expectEachMessageOnce } from '../../test-utils';
import { vendorKey, type VendorProfile } from './types';

const server = setupServer(), owner = user('owner');
const vendorId = newId(), itemId = newId(), rateId = newId();
const revision = '2026-12-13T06:00:00.000Z', latest = '2026-12-13T06:01:00.000Z';
const base = { id: rateId, vendorId, vendorName: 'Fictional supplier', verificationStatus: 'verified' as const,
  itemId, itemCode: 'RATE-CEMENT', itemName: 'Fictional cement', uom: 'bag', category: 'material' as const,
  ratePaise: 38000, gstBps: 1800, preferredRank: 1, validFrom: '2026-12-01', active: true, updatedAt: revision };
let current = { ...base }, actor = owner, qc: QueryClient;
let router: ReturnType<typeof makeRouter>;
let ratesRead: (() => Response) | undefined;
let writes: Array<{ body: Record<string, unknown>; header: string | null }>;
const profile = (): VendorProfile => ({ id: vendorId, name: 'Fictional supplier', tradeName: null, gstin: null, pan: null, stateCode: '23', phone: null,
  address: 'Fictional supplier yard', bank: null, creditDays: 30, verificationStatus: 'verified', verificationId: null, active: true,
  verification: null, verifications: [], items: [current], orders: { issued: 0, openValuePaise: 0 } });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' }); current = { ...base }; actor = owner; ratesRead = undefined; writes = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(actor)),
    http.get('/api/vendors/' + vendorId, () => actor.role === 'supervisor' ? HttpResponse.json({ code: 'FORBIDDEN', message: 'No vendor access' }, { status: 403 }) : HttpResponse.json(profile())),
    http.get('/api/vendor-items', () => ratesRead ? ratesRead() : HttpResponse.json([current])),
    http.get('/api/items', () => HttpResponse.json([{ id: itemId, code: 'RATE-CEMENT', name: 'Fictional cement', category: 'material', uom: 'bag', gstBps: 1800, active: true }])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.patch('/api/vendor-items/' + rateId, async ({ request }) => {
      const body = await request.json() as Record<string, unknown>, header = request.headers.get('if-match'); writes.push({ body, header });
      if (header !== JSON.stringify(current.updatedAt)) return HttpResponse.json({ code: 'VENDOR_RATE_CHANGED', message: 'Supplier rate changed.' }, { status: 409 });
      current = { ...current, ...body, updatedAt: '2026-12-13T06:02:00.000Z' };
      return HttpResponse.json(current);
    }),
  );
});
async function open() {
  qc = testQueryClient(); router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/vendors/' + vendorId] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Edit rate for Fictional cement' }));
  return within(await screen.findByRole('dialog', { name: 'Rate for Fictional cement' }));
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label === 'Rate per bag' ? /Rate per bag/ : label), { target: { value } });
const remote = () => { current = { ...current, ratePaise: 41000, preferredRank: 2, validFrom: '2027-01-01', active: false, updatedAt: latest }; };

it('retains stale rank edits, compares the current negotiation and saves only explicitly kept changes', async () => {
  const drawer = await open(); change('Preference', '3'); remote();
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' }));
  await drawer.findByText('Supplier rate changed.');
  expect(drawer.getByLabelText('Preference')).toHaveProperty('value', '3');
  expect(drawer.getByLabelText(/Rate per bag/)).toHaveProperty('value', '380.00');
  await userEvent.click(drawer.getByRole('button', { name: 'Check saved rate' }));
  const comparison = within(await drawer.findByRole('region', { name: 'Compare supplier rate' }));
  expect(comparison.getByText('₹410.00')).toBeTruthy();
  expect(comparison.getByText('2027-01-01')).toBeTruthy();
  expect(comparison.getByText('Not in use')).toBeTruthy();
  expect(writes).toHaveLength(1);
  await userEvent.click(comparison.getByLabelText('Keep my change to Preference'));
  await userEvent.click(drawer.getByRole('button', { name: 'Continue with reviewed changes' }));
  expect(drawer.getByLabelText('Preference')).toHaveProperty('value', '3');
  expect(drawer.getByLabelText(/Rate per bag/)).toHaveProperty('value', '410.00');
  expect(drawer.getByLabelText('Valid from')).toHaveProperty('value', '2027-01-01');
  expect(drawer.getByLabelText('In use')).toHaveProperty('checked', false);
  expect(writes).toHaveLength(1);
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ body: { preferredRank: 3, expectedOperatorId: owner.id }, header: JSON.stringify(latest) });
});

it('blocks a background changed rate without overwriting retained local values', async () => {
  const drawer = await open(); change('Rate per bag', '399'); remote();
  await act(async () => { qc.setQueryData(vendorKey(vendorId), profile()); });
  await waitFor(() => expect(drawer.getByRole('button', { name: 'Save rate' })).toHaveProperty('disabled', true));
  expect(drawer.getByLabelText(/Rate per bag/)).toHaveProperty('value', '399');
  expect(writes).toHaveLength(0);
});

it('keeps local inputs during failed checks and clears a recovered shared identity error', async () => {
  const drawer = await open(); change('Preference', '4');
  server.use(http.get('/api/me', () => new HttpResponse(null, { status: 503 })));
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' }));
  await drawer.findByRole('button', { name: 'Check saved rate' });
  expect(writes).toHaveLength(0);
  expect(drawer.getByLabelText('Preference')).toHaveProperty('value', '4');
  server.use(http.get('/api/me', () => HttpResponse.json(owner)));
  await userEvent.click(drawer.getByRole('button', { name: 'Check saved rate' }));
  await waitFor(() => expect(drawer.getByRole('button', { name: 'Save rate' })).toHaveProperty('disabled', false));
  expect(qc.getQueryState(ME_KEY)?.error).toBeNull();
  expect(writes).toHaveLength(0);
});

it('never adopts an incorrect rate identity during comparison', async () => {
  const drawer = await open(); change('Preference', '4'); remote();
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' })); await drawer.findByText('Supplier rate changed.');
  ratesRead = () => HttpResponse.json([{ ...current, vendorId: newId() }]);
  await userEvent.click(drawer.getByRole('button', { name: 'Check saved rate' }));
  await waitFor(() => expect(drawer.getByRole('button', { name: 'Save rate' })).toHaveProperty('disabled', true));
  expect(drawer.queryByRole('region', { name: 'Compare supplier rate' })).toBeNull();
  expect(drawer.getByLabelText('Preference')).toHaveProperty('value', '4');
  expect(writes).toHaveLength(1);
});

it.each(['other operator', 'site role'] as const)('hides private rate edits after discovering %s and restores them only to the opening operator', async reason => {
  const drawer = await open(); change('Preference', '4');
  actor = reason === 'site role' ? { ...owner, role: 'supervisor' } : user('owner');
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' }));
  await waitFor(() => expect(screen.queryByLabelText('Preference')).toBeNull());
  expectEachMessageOnce(document.body);
  if (reason === 'other operator') expect(screen.getAllByText(/was opened by a different login/)).toHaveLength(1);
  if (reason === 'site role') expect(screen.queryByText('₹380.00')).toBeNull();
  expect(writes).toHaveLength(0);
  actor = owner;
  await userEvent.click(screen.getByRole('button', { name: 'Check saved rate' }));
  expect(await screen.findByLabelText('Preference')).toHaveProperty('value', '4');
  expect(writes).toHaveLength(0);
});


it('does not retain another supplier profile or local rate when the route identity changes', async () => {
  await open(); change('Preference', '4');
  const otherId = newId();
  server.use(http.get('/api/vendors/' + otherId, () => new HttpResponse(null, { status: 503 })));
  await act(async () => { await router.navigate({ to: '/vendors/$id', params: { id: otherId } }); });
  await waitFor(() => expect(screen.queryByLabelText('Preference')).toBeNull());
  expect(screen.queryByText('Fictional supplier')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit rate for Fictional cement' })).toBeNull();
  expect(writes).toHaveLength(0);
});


it('checks a lost save response without sending the same negotiation again', async () => {
  const drawer = await open(); change('Preference', '4');
  server.use(http.patch('/api/vendor-items/' + rateId, async ({ request }) => {
    const body = await request.json() as Record<string, unknown>;
    writes.push({ body, header: request.headers.get('if-match') });
    current = { ...current, ...body, updatedAt: latest };
    return new HttpResponse(null, { status: 503 });
  }));
  await userEvent.click(drawer.getByRole('button', { name: 'Save rate' }));
  await drawer.findByText(/Check the current supplier rate/);
  await userEvent.click(drawer.getByRole('button', { name: 'Check saved rate' }));
  const comparison = within(await drawer.findByRole('region', { name: 'Compare supplier rate' }));
  expect(comparison.queryByRole('checkbox')).toBeNull();
  await userEvent.click(drawer.getByRole('button', { name: 'Continue with reviewed changes' }));
  expect(drawer.getByLabelText('Preference')).toHaveProperty('value', '4');
  expect(drawer.getByRole('button', { name: 'Save rate' })).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(1);
});

it('lets a buyer explicitly retry an interrupted new rate only after both reads confirm absence', async () => {
  let saved = false;
  server.use(
    http.get('/api/vendors/' + vendorId, () => HttpResponse.json({ ...profile(), items: saved ? [current] : [] })),
    http.get('/api/vendor-items', () => HttpResponse.json(saved ? [current] : [])),
    http.post('/api/vendor-items', async ({ request }) => {
      writes.push({ body: await request.json() as Record<string, unknown>, header: request.headers.get('if-match') });
      if (writes.length === 1) return HttpResponse.error();
      saved = true;
      return HttpResponse.json(current, { status: 201 });
    }),
  );
  qc = testQueryClient();
  router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/vendors/' + vendorId] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Add item rate' }));
  const drawer = within(await screen.findByRole('dialog'));
  await drawer.findByRole('option', { name: /Fictional cement/ });
  await userEvent.selectOptions(drawer.getByRole('combobox', { name: 'Item' }), itemId);
  change('Rate per bag', '380');
  const add = drawer.getByRole('button', { name: 'Add rate' });
  await userEvent.click(add);
  await userEvent.click(await drawer.findByRole('button', { name: 'Check saved rate' }));
  await waitFor(() => expect(add).toHaveProperty('disabled', false));
  expect(writes).toHaveLength(1);
  expect(writes[0]!.body).toMatchObject({ ratePaise: 38000, vendorId, itemId, expectedOperatorId: owner.id });
  await userEvent.click(add);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(writes).toEqual([writes[0], writes[0]]);
});
