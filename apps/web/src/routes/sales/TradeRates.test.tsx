import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { TradeRate } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 2b.1: the trade rate list, grouped by trade with our cost and the margin. Fictional rates. */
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

describe('the trade rate list (Pass 11, 2b.1)', () => {
  it('lines are grouped by trade with margin', async () => {
    serve('accountant');
    const { container } = renderApp('/trade-rates');
    const brickwork = (await screen.findByRole('heading', { name: 'Brickwork' })).closest('section') ?? document.body;
    // Trades keep the list's order: brickwork comes before painting.
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings.indexOf('Brickwork')).toBeLessThan(headings.indexOf('Painting'));
    expect(within(brickwork as HTMLElement).getByText(/Below our cost/)).toBeTruthy();
    expect(within(brickwork as HTMLElement).getByText('Rate not entered')).toBeTruthy();
    expect(screen.getByText('Margin 35.7%')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit Plastic emulsion, 2 coats on putty' })).toBeTruthy();
    expect(screen.getByText(/GST rates and SAC codes: CA to confirm/)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a manager sees no Edit', async () => {
    serve('manager');
    renderApp('/trade-rates');
    expect(await screen.findByText('Margin 35.7%')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a line' })).toBeNull();
  });

  it('the starter list shows its lines without prices', async () => {
    serve('owner', []);
    server.use(http.get('/api/trade-rates/starter', () => HttpResponse.json({ lines: [
      { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', alreadyThere: false },
      { trade: 'plaster', description: 'Internal plaster 12 mm in CM 1:6', unit: 'sqft', alreadyThere: true },
    ] })));
    renderApp('/trade-rates');
    (await screen.findByRole('button', { name: 'Load starter list' })).click();
    expect(await screen.findByText('Painting · per sq ft')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add 1 line' })).toBeTruthy();
    expect(screen.getByText(/SAC 9954 on each line/)).toBeTruthy();
  });

  it('an empty list says how to start', async () => {
    serve('owner', []);
    const { container } = renderApp('/trade-rates');
    expect(await screen.findByText('No trade rates yet')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Load starter list' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Import CSV' })).toHaveLength(1);
    expectEachMessageOnce(container);
  });
});
