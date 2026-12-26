import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { TradeRate } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow } from './types';

/** Pass 12, 1.2: length, breadth and height under a works line. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const LEAD: LeadRow = {
  id: newId(), leadNo: 'LD/26-27/00041', name: 'Mrs A. Sharma (fictional)', phone: '9826001201', email: null, location: 'Kolar Road, Bhopal', source: 'referral', channelPartnerId: null,
  channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null, projectId: null,
  projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: NOW, lostReason: null, notes: null,
  createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
};
const PAINT: TradeRate = {
  id: newId(), trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', costRatePaise: 1800, sellRatePaise: 2800,
  marginBps: 3571, sac: '9954', gstBps: 1800, active: true, updatedAt: NOW,
};
const TIERS = (['essential', 'smart', 'premium'] as const).map((tier, i) => ({ tier, label: tier, tagline: null, ratePaise: 145_000 + i * 10_000, specs: [], updatedBy: null, updatedAt: NOW, checkedBy: newId(), checkedAt: NOW }));

function serve() {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'sales.gst_bps', value: 1800 }])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/leads', () => HttpResponse.json([LEAD])),
    http.get('/api/trade-rates', () => HttpResponse.json([PAINT])),
    http.get('/api/quote-tiers', () => HttpResponse.json(TIERS)),
    http.get('/api/sales/people', () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

async function startWithPaint() {
  const view = renderApp(`/quotations/new?leadId=${LEAD.id}&kind=works`);
  await userEvent.click(await screen.findByRole('button', { name: 'Add from the rate list' }));
  const picker = await screen.findByRole('dialog', { name: 'Add from the rate list' });
  await userEvent.click(within(picker).getByRole('button', { name: `Add ${PAINT.description}` }));
  await userEvent.click(within(picker).getByRole('button', { name: 'Done' }));
  await userEvent.click(screen.getByRole('button', { name: 'Measure line 1' }));
  return view;
}

async function fillRow(row: number, place: string, length: string, height: string) {
  await userEvent.type(screen.getByLabelText(`Line 1 row ${row} place`), place);
  await userEvent.type(screen.getByLabelText(`Line 1 row ${row} length`), length);
  await userEvent.type(screen.getByLabelText(`Line 1 row ${row} height`), height);
}

describe('measurement rows under a works line (1.2)', () => {
  it("the total fills the line's quantity", async () => {
    serve();
    let sent: Record<string, any> | null = null;
    server.use(http.post('/api/quotations', async ({ request }) => {
      sent = (await request.json()) as Record<string, any>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    const { container } = await startWithPaint();
    await fillRow(1, 'Hall, north wall', '10', '10');
    await userEvent.click(screen.getByRole('button', { name: 'Add a row to line 1' }));
    await fillRow(2, 'Hall, east wall', '10', '10');
    await userEvent.click(screen.getByRole('button', { name: 'Add a row to line 1' }));
    await fillRow(3, 'Hall, door', '3', '7');
    await userEvent.click(screen.getByLabelText('Line 1 row 3 is a deduction'));
    expect(screen.getByLabelText('Line 1 measured total').textContent).toBe('179 sq ft');
    expect((screen.getByLabelText('Line 1 quantity') as HTMLInputElement).value).toBe('179');
    // 179 sq ft × ₹28 = ₹5,012.
    expect(screen.getByLabelText('Line 1 amount').textContent).toBe('₹5,012.00');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.lines[0]).toMatchObject({
      qty: '179',
      measures: [
        { place: 'Hall, north wall', length: '10', height: '10', deduction: false },
        { place: 'Hall, east wall', length: '10', height: '10', deduction: false },
        { place: 'Hall, door', length: '3', height: '7', deduction: true },
      ],
    });
    expectEachMessageOnce(container);
  });

  it('a row missing its second dimension says so once', async () => {
    serve();
    const { container } = await startWithPaint();
    await userEvent.type(screen.getByLabelText('Line 1 row 1 length'), '10');
    expect(screen.getByText('Enter the breadth (or the height, for a wall)')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('390 px: rows as cards', async () => {
    vi.stubGlobal('innerWidth', 390);
    serve();
    await startWithPaint();
    await userEvent.click(screen.getByRole('button', { name: 'Add a row to line 1' }));
    const rows = screen.getByRole('list', { name: 'Rows of line 1' });
    const cards = within(rows).getAllByRole('listitem');
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Row 1', 'Row 2']);
    for (const [i, card] of cards.entries()) expect(within(card).getByLabelText(`Line 1 row ${i + 1} length`)).toBeTruthy();
    expect(rows.querySelector('table')).toBeNull();
    expect(rows.innerHTML).not.toMatch(/min-w-\[/);
  });
});
