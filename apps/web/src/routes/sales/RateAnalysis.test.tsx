import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { TradeRate } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 13, 2.2: the rate analysis panel and the out-of-date mark. Fictional rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const line = (p: Partial<TradeRate>): TradeRate => ({
  id: newId(), trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', costRatePaise: 1800, sellRatePaise: 2800,
  marginBps: 3571, sac: '9954', gstBps: 1800, active: true, updatedAt: NOW, ...p,
});
const RATES = [
  line({}),
  line({ trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', costRatePaise: 600_000, sellRatePaise: 550_000, marginBps: -909 }),
  line({ trade: 'brickwork', description: 'Brickwork 4.5 inch partition', unit: 'sqft', costRatePaise: null, sellRatePaise: null, marginBps: null }),
];

function serve(role: 'owner' | 'manager' | 'accountant', rates: TradeRate[] = RATES) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/trade-rates', () => HttpResponse.json(rates)),
    http.get('/api/trade-rates/starter', () => HttpResponse.json({ lines: [] })),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const TILE = line({ trade: 'flooring_tiling', description: 'Vitrified tile flooring', costRatePaise: 6_200, sellRatePaise: 9_000, marginBps: 3111, costMayBeOld: true });
const analysis = (p: Record<string, unknown> = {}) => ({
  tradeRateId: TILE.id, description: TILE.description, unit: 'sqft', costRatePaise: 6_200, costWorkedAt: null, labourPerUnitPaise: 1_800, sundriesBps: null, noNorms: false,
  rows: [
    { normId: newId(), name: 'Tile per sq ft', itemId: newId(), itemName: 'Vitrified tile 600 x 600 (fictional)', uom: 'sqft', qtyPerUnit: '1.050', ratePaise: 4_200, priceDate: '2026-12-01', poNo: 'PO/26-27/0007', priceText: 'Last paid 1 Dec 2026', amountPaise: 4_410 },
    { normId: newId(), name: 'Adhesive per sq ft', itemId: newId(), itemName: 'Tile adhesive (fictional)', uom: 'kg', qtyPerUnit: '0.250', ratePaise: 1_400, priceDate: '2026-11-15', poNo: 'PO/26-27/0005', priceText: 'Last paid 15 Nov 2026', amountPaise: 350 },
  ],
  materialPaise: 4_760, labourPaise: 1_800, sundriesPaise: 0, workedPaise: 6_560, status: 'complete', costMayBeOld: true, ...p,
});

describe('rate analysis (Pass 13, 2.2)', () => {
  it('the list marks a cost that may be out of date', async () => {
    serve('accountant', [TILE]);
    renderApp('/trade-rates');
    expect(await screen.findByText('Cost may be out of date')).toBeTruthy();
    // The accountant has no rate analysis.
    expect(screen.queryByRole('button', { name: /Rate analysis of/ })).toBeNull();
  });

  it('the owner sees the worked cost and uses it as the cost rate', async () => {
    serve('owner', [TILE]);
    let used: unknown = null;
    server.use(
      http.get(`/api/trade-rates/${TILE.id}/analysis`, () => HttpResponse.json(analysis())),
      http.post(`/api/trade-rates/${TILE.id}/use-worked-cost`, async ({ request }) => {
        used = await request.json();
        return HttpResponse.json({ ...TILE, costRatePaise: 6_560 });
      }),
    );
    renderApp('/trade-rates');
    await userEvent.click(await screen.findByRole('button', { name: 'Rate analysis of Vitrified tile flooring' }));
    const panel = await screen.findByRole('dialog', { name: 'Rate analysis' });
    const rows = await within(panel).findByRole('list', { name: 'Materials per unit' });
    expect(rows.textContent).toContain('1.05 sqft per sq ft');
    expect(rows.textContent).toContain('₹42.00 per sqft, last paid 1 Dec 2026 (PO/26-27/0007)');
    expect(panel.textContent).toContain('Worked cost per sq ft₹65.60');
    expect(within(panel).getByText('Cost may be out of date')).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Use ₹65.60 as cost rate' }));
    await waitFor(() => expect(used).toEqual({ workedPaise: 6_560 }));
    expectEachMessageOnce(panel);
  });

  it('a norm never bought reads No price yet and the cost is Incomplete', async () => {
    serve('manager', [TILE]);
    const a = analysis({ workedPaise: null, status: 'incomplete', costMayBeOld: false });
    (a.rows as Array<Record<string, unknown>>)[1] = { ...a.rows[1]!, ratePaise: null, priceDate: null, poNo: null, priceText: 'No price yet', amountPaise: null };
    server.use(http.get(`/api/trade-rates/${TILE.id}/analysis`, () => HttpResponse.json(a)));
    renderApp('/trade-rates');
    await userEvent.click(await screen.findByRole('button', { name: 'Rate analysis of Vitrified tile flooring' }));
    const panel = await screen.findByRole('dialog', { name: 'Rate analysis' });
    expect(await within(panel).findByText('No price yet')).toBeTruthy();
    expect(within(panel).getByText('Incomplete')).toBeTruthy();
    // The manager reads it; only the owner changes it.
    expect(within(panel).queryByRole('button', { name: /as cost rate/ })).toBeNull();
    expect(within(panel).queryByLabelText(/Labour per/)).toBeNull();
  });
});
