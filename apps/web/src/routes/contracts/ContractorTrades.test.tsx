import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { ME_KEY } from '../../auth';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery, testQueryClient } from '../../test-utils';
import { ContractorDrawer } from './ContractorsPage';
import type { ContractorByTrade, ContractorDetail, ContractorRow } from './types';

/** Pass 12, 4.1: contractors by trade, and their rate beside our cost. Fictional names and rates. */
const server = setupServer();
const anil = newId(), babu = newId();
const row = (id: string, name: string, extra: Partial<ContractorRow> = {}): ContractorRow => ({ id, name, trade: null, trades: null, tradeKeys: [], model: 'labour_only', active: true, payablePaise: 0, ...extra });
const item = (description: string, ratePaise: number, aboveCost: boolean) => ({ rateItemId: newId(), rateCardId: newId(), cardTitle: 'Rates 2026', description, uom: 'sqft', measureType: 'area' as const, ratePaise, ourCostLowPaise: 1_200, ourCostHighPaise: 1_500, aboveCost });
const byTrade: ContractorByTrade[] = [
  { ...row(anil, 'Anil Painting Labour (fictional)', { tradeKeys: ['painting'] }), tradeItems: [item('Emulsion two coats', 1_200, false)] },
  { ...row(babu, 'Babu Finishing Works (fictional)', { trades: 'Masonry, Plaster' }), tradeItems: [item('Emulsion two coats on putty', 1_800, true)] },
];
let asked: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 1280;
  asked = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/contracts/summary', () => HttpResponse.json({ contractorPayablePaise: 0, retentionHeldPaise: 0, advanceOutstandingPaise: 0, workOrders: { active: 0, activeValuePaise: 0 }, cess: [] })),
    http.get('/api/contractors', ({ request }) => {
      const trade = new URL(request.url).searchParams.get('trade');
      if (trade) asked.push(trade);
      return HttpResponse.json(trade ? byTrade : [row(anil, 'Anil Painting Labour (fictional)'), row(babu, 'Babu Finishing Works (fictional)')]);
    }),
  );
});

it('the trade filter shows rates beside our cost', async () => {
  const { container } = renderApp('/contractors');
  await screen.findAllByText('Anil Painting Labour (fictional)');
  await userEvent.selectOptions(screen.getByLabelText('Trade'), 'painting');
  const list = await screen.findByRole('list', { name: 'Contractors who take Painting' });
  expect(asked).toContain('painting');
  const babuCard = within(list).getByText('Babu Finishing Works (fictional)').closest('li')!;
  expect(within(babuCard as HTMLElement).getByText('Emulsion two coats on putty')).toBeTruthy();
  expect(within(babuCard as HTMLElement).getByText('₹18.00 / sqft')).toBeTruthy();
  expect(within(babuCard as HTMLElement).getByText('Our cost ₹12.00 to ₹15.00')).toBeTruthy();
  expect(within(babuCard as HTMLElement).getByText('Above our cost')).toBeTruthy();
  const anilCard = within(list).getByText('Anil Painting Labour (fictional)').closest('li')!;
  expect(within(anilCard as HTMLElement).queryByText('Above our cost')).toBeNull();
  expectEachMessageOnce(container);
});

it('typed text is shown until cleared', async () => {
  let saved: Record<string, unknown> | null = null;
  server.use(
    http.put(`/api/contractors/${babu}/profile`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...detail, profile: { ...detail.profile, ...saved } });
    }),
  );
  const detail = { id: babu, name: 'Babu Finishing Works (fictional)', profile: { partyId: babu, model: 'labour_only', trades: 'Masonry, Plaster', tradeKeys: [], defaultRetentionBps: 500, tdsSection: null, notes: null } } as unknown as ContractorDetail;
  const { container } = renderWithQuery(<ContractorDrawer contractor={detail} onClose={() => {}} onSaved={() => {}} />);
  const note = await screen.findByText('Typed before: Masonry, Plaster. Pick the trades above.');
  expect(note).toBeTruthy();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Plaster' }));
  await userEvent.click(screen.getByRole('checkbox', { name: 'Brickwork' }));
  await userEvent.click(screen.getByRole('button', { name: 'Clear the typed text' }));
  expect(screen.queryByText('Typed before: Masonry, Plaster. Pick the trades above.')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save profile' }));
  await waitFor(() => expect(saved).not.toBeNull());
  expect(saved).toMatchObject({ trades: null, tradeKeys: ['brickwork', 'plaster'] });
  expectEachMessageOnce(container);
});

it('the typed text stays when not cleared', async () => {
  let saved: Record<string, unknown> | null = null;
  const detail = { id: babu, name: 'Babu Finishing Works (fictional)', profile: { partyId: babu, model: 'labour_only', trades: 'Masonry, Plaster', tradeKeys: ['painting'], defaultRetentionBps: 500, tdsSection: null, notes: null } } as unknown as ContractorDetail;
  server.use(http.put(`/api/contractors/${babu}/profile`, async ({ request }) => {
    saved = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(detail);
  }));
  renderWithQuery(<ContractorDrawer contractor={detail} onClose={() => {}} onSaved={() => {}} />);
  expect((screen.getByRole('checkbox', { name: 'Painting' }) as HTMLInputElement).checked).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Save profile' }));
  await waitFor(() => expect(saved).not.toBeNull());
  expect(saved).toMatchObject({ trades: 'Masonry, Plaster', tradeKeys: ['painting'] });
});

it("a rate card item's trade is suggested from its description and set only when taken", async () => {
  const { RateCardDrawer } = await import('./RateCardDrawer');
  let sent: { items: Array<Record<string, unknown>> } | null = null;
  server.use(
    http.get('/api/norms', () => HttpResponse.json([])),
    http.post('/api/rate-cards', async ({ request }) => {
      sent = (await request.json()) as typeof sent;
      return HttpResponse.json({ id: newId(), contractorId: anil, title: 'Painting rates', validFrom: '2026-12-01', notes: null, active: true, items: [] }, { status: 201 });
    }),
  );
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, user('manager'));
  render(<QueryClientProvider client={qc}><RateCardDrawer contractorId={anil} onClose={() => {}} /></QueryClientProvider>);
  await userEvent.type(screen.getByLabelText('Title'), 'Painting rates');
  await userEvent.type(screen.getByLabelText('Item 1 description'), 'Emulsion two coats');
  await userEvent.type(screen.getByLabelText('Item 1 unit'), 'sqft');
  await userEvent.type(screen.getByLabelText('Item 1 rate'), '12');
  expect((screen.getByLabelText('Item 1 trade') as HTMLSelectElement).value).toBe('');
  await userEvent.click(screen.getByRole('button', { name: 'Looks like Painting: use it' }));
  expect((screen.getByLabelText('Item 1 trade') as HTMLSelectElement).value).toBe('painting');
  await userEvent.click(screen.getByRole('button', { name: 'Save rate card' }));
  await waitFor(() => expect(sent).not.toBeNull());
  expect(sent!.items[0]).toMatchObject({ description: 'Emulsion two coats', trade: 'painting' });
});
