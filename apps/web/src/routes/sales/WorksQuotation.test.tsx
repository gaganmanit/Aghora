import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { TradeRate } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow, QuoteDetail, QuoteLine } from './types';

/** Pass 11, 2b.3 and 2b.4: a trade works quotation, its lines from the rate list. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const LEAD: LeadRow = {
  id: newId(), leadNo: 'LD/26-27/00031', name: 'Mrs P. Joshi (fictional)', phone: '9826000202', email: null, location: 'Arera Colony, Bhopal', source: 'referral', channelPartnerId: null,
  channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null, projectId: null,
  projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: NOW, lostReason: null, notes: null,
  createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
};
const rate = (p: Partial<TradeRate>): TradeRate => ({
  id: newId(), trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', costRatePaise: 1800, sellRatePaise: 2800,
  marginBps: 3571, sac: '9954', gstBps: 1800, active: true, updatedAt: NOW, ...p,
});
const PAINT = rate({});
const TIERS = (['essential', 'smart', 'premium'] as const).map((tier, i) => ({ tier, label: tier[0]!.toUpperCase() + tier.slice(1), tagline: null, ratePaise: 145_000 + i * 10_000, specs: [], updatedBy: null, updatedAt: NOW, checkedBy: newId(), checkedAt: NOW }));
const RATES = [PAINT, rate({ trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', costRatePaise: 600_000, sellRatePaise: 750_000, marginBps: 2000 }), rate({ trade: 'demolition', description: 'Old floor (retired)', active: false })];

function serve(role: 'owner' | 'manager' | 'accountant') {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'sales.gst_bps', value: 1800 }, { key: 'sales.manager_discount_limit_bps', value: 300 }])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/leads', () => HttpResponse.json([LEAD])),
    http.get('/api/trade-rates', () => HttpResponse.json(RATES)),
    http.get('/api/quote-tiers', () => HttpResponse.json(TIERS)),
    http.get('/api/sales/people', () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

async function startWorks() {
  const view = renderApp(`/quotations/new?leadId=${LEAD.id}`);
  // The whole-house form is the default; trade works is one choice away.
  expect(await screen.findByLabelText('Smart rate per sq ft')).toBeTruthy();
  await userEvent.click(screen.getByRole('radio', { name: /Trade works/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Add from the rate list' }));
  const picker = await screen.findByRole('dialog', { name: 'Add from the rate list' });
  expect(within(picker).queryByText('Old floor (retired)')).toBeNull();
  await userEvent.click(within(picker).getByRole('button', { name: 'Add Plastic emulsion, 2 coats on putty' }));
  await userEvent.click(within(picker).getByRole('button', { name: 'Done' }));
  return view;
}

describe('a trade works quotation (Pass 11, 2b.3)', () => {
  it('picking painting fills the rate, and an edited rate shows the list rate', async () => {
    serve('accountant');
    let sent: Record<string, any> | null = null;
    server.use(http.post('/api/quotations', async ({ request }) => {
      sent = (await request.json()) as Record<string, any>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    const { container } = await startWorks();
    const rateBox = screen.getByLabelText('Line 1 rate') as HTMLInputElement;
    expect(rateBox.value).toBe('28.00');
    expect(screen.getByText('At list rate')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '1200');
    // 1,200 sq ft × ₹28 = ₹33,600 + 18% = ₹39,648.
    expect(screen.getByLabelText('Line 1 amount').textContent).toBe('₹33,600.00');
    expect(screen.getByLabelText('Quotation total').textContent).toContain('₹39,648.00');
    await userEvent.clear(rateBox);
    await userEvent.type(rateBox, '25');
    fireEvent.blur(rateBox);
    expect(await screen.findByText('List ₹28 · Rate changed on this quote')).toBeTruthy();
    // An accountant reads no cost on the quotation.
    expect(screen.queryByText(/Our cost/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ kind: 'works', leadId: LEAD.id, lines: [{ tradeRateId: PAINT.id, trade: 'painting', unit: 'sqft', qty: '1200', ratePaise: 2500 }] });
    expect(sent!.floors).toBeUndefined();
    expect(sent!.tiers).toBeUndefined();
    expectEachMessageOnce(container);
  });

  it('no lines: the form says to add one', async () => {
    serve('accountant');
    const { container } = renderApp(`/quotations/new?leadId=${LEAD.id}&kind=works`);
    expect((await screen.findByRole('radio', { name: /Trade works/ }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Add at least one line of work');
    expectEachMessageOnce(container);
  });

  it('390 px: lines as cards, no sideways scroll', async () => {
    vi.stubGlobal('innerWidth', 390);
    serve('accountant');
    await startWorks();
    await userEvent.click(screen.getByRole('button', { name: 'Type a line' }));
    const list = screen.getByRole('list', { name: 'Lines of work' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Line 1', 'Line 2']);
    // Each card carries its own quantity, rate and amount; no table and no fixed minimum width.
    for (const [i, card] of cards.entries()) {
      expect(within(card).getByLabelText(`Line ${i + 1} quantity`)).toBeTruthy();
      expect(within(card).getByLabelText(`Line ${i + 1} rate`)).toBeTruthy();
    }
    expect(list.querySelector('table')).toBeNull();
    expect(list.innerHTML).not.toMatch(/min-w-\[/);
    // A typed line chooses its trade and unit.
    expect(within(cards[1]!).getByLabelText('Line 2 trade')).toBeTruthy();
    expect(within(cards[1]!).getByLabelText('Line 2 unit')).toBeTruthy();
  });
});

describe('Pass 11 review M-3 and M-17 on the works form', () => {
  it('one line cut deep names that line for the owner, and a line with another GST is named', async () => {
    serve('accountant');
    const TILES = rate({ trade: 'flooring_tiling', description: 'Vitrified tiles, laying only', costRatePaise: 2500, sellRatePaise: 3500, gstBps: 1200 });
    server.use(http.get('/api/trade-rates', () => HttpResponse.json([...RATES, TILES])));
    const { container } = await startWorks();
    await userEvent.click(screen.getByRole('button', { name: 'Add from the rate list' }));
    const picker = await screen.findByRole('dialog', { name: 'Add from the rate list' });
    await userEvent.click(within(picker).getByRole('button', { name: 'Add Vitrified tiles, laying only' }));
    await userEvent.click(within(picker).getByRole('button', { name: 'Done' }));
    await userEvent.type(screen.getByLabelText('Line 1 quantity'), '1000');
    await userEvent.type(screen.getByLabelText('Line 2 quantity'), '1000');
    // Painting 25% below the list; tiles 20% above it. Overall the cut is small, but line 1 needs the owner.
    const paint = screen.getByLabelText('Line 1 rate') as HTMLInputElement;
    await userEvent.clear(paint);
    await userEvent.type(paint, '21');
    fireEvent.blur(paint);
    const tiles = screen.getByLabelText('Line 2 rate') as HTMLInputElement;
    await userEvent.clear(tiles);
    await userEvent.type(tiles, '42');
    fireEvent.blur(tiles);
    expect(await screen.findByText(/Line 1 is 25% below the list, above the 3% managers may approve, so only the owner can approve it\./)).toBeTruthy();
    expect(screen.getByText('Line 2: the list says 12%, this quotation charges 18%.')).toBeTruthy();
    expectEachMessageOnce(container);
  });
});

describe('a whole-house quotation with trade extras (Pass 11, 2b.5)', () => {
  it('the turnkey form adds an extra from the rate list', async () => {
    serve('manager');
    let sent: Record<string, any> | null = null;
    server.use(http.post('/api/quotations', async ({ request }) => {
      sent = (await request.json()) as Record<string, any>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    renderApp(`/quotations/new?leadId=${LEAD.id}`);
    await screen.findByLabelText('Smart rate per sq ft');
    await userEvent.type(screen.getByLabelText('Floor 1 area'), '1000');
    await userEvent.type(screen.getByLabelText('Floor 2 area'), '800');
    await userEvent.click(screen.getByRole('button', { name: 'Add from the rate list' }));
    const picker = await screen.findByRole('dialog', { name: 'Add from the rate list' });
    await userEvent.click(within(picker).getByRole('button', { name: 'Add Brickwork 9 inch in CM 1:6' }));
    await userEvent.click(within(picker).getByRole('button', { name: 'Done' }));
    // The rate comes from the list; the manager sees our cost, never printed.
    expect(screen.getByDisplayValue('Brickwork 9 inch in CM 1:6')).toBeTruthy();
    expect(screen.getByText('cu m')).toBeTruthy();
    expect(screen.getByText('Our cost ₹6,000 · Margin 20%')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.extras).toEqual([{ tradeRateId: RATES[1]!.id, description: 'Brickwork 9 inch in CM 1:6', qty: '1', unit: 'cu m', ratePaise: 750_000 }]);
  });
});

const line = (p: Partial<QuoteLine>): QuoteLine => ({
  lineNo: 1, tradeRateId: PAINT.id, trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', qty: '1200.000',
  ratePaise: 2800, listRatePaise: 2800, sac: '9954', gstBps: 1800, amountPaise: 3_360_000, ...p,
});
function worksQuote(lines: QuoteLine[]): QuoteDetail {
  return {
    id: newId(), docNo: 'QT/26-27/00041', version: 1, parentId: null, leadId: LEAD.id, quoteDate: '2026-12-25', validUntil: '2027-01-24', plotAreaSqft: null,
    plotDimensions: null, facing: null, siteLocation: 'Arera Colony, Bhopal', builtUpSqft: '0.000', gstBps: 1800, discountBps: 0, terms: null, notes: null,
    status: 'posted', sentAt: null, outcome: null, acceptedTier: null, outcomeAt: null, outcomeNote: null, createdAt: NOW, createdBy: newId(),
    lead: { id: LEAD.id, leadNo: LEAD.leadNo, name: LEAD.name, phone: LEAD.phone, email: null, location: LEAD.location, stage: 'quoted', channelPartnerId: null },
    floors: [], tiers: [], extras: [], stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }],
    kind: 'works', lines, works: { taxablePaise: 3_360_000, cgstPaise: 302_400, sgstPaise: 302_400, roundOffPaise: 0, totalPaise: 3_964_800 },
    versions: [], superseded: false, newerVersionId: null, booking: null, attachments: [], history: [],
  };
}

describe('a works quotation page (Pass 11, 2b.3 and 2b.4)', () => {
  it('shows the lines, the GST total and the schedule, with no tiers', async () => {
    serve('accountant');
    const q = worksQuote([line({})]);
    server.use(http.get(`/api/quotations/${q.id}`, () => HttpResponse.json(q)), http.get('/api/quotations/:id/changes', () => HttpResponse.json([])));
    const { container } = renderApp(`/quotations/${q.id}`);
    const lines = await screen.findByRole('list', { name: 'Lines of work' });
    expect(lines.textContent).toContain('Plastic emulsion, 2 coats on putty');
    expect(lines.textContent).toContain('₹33,600.00');
    expect(screen.getAllByText('₹39,648.00').length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Tier prices' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Agreement' })).toBeNull();
    // Half at the start of work: ₹16,800.
    expect(screen.getAllByText('₹16,800.00').length).toBe(2);
    expectEachMessageOnce(container);
  });

  it('review M-17: a line whose list GST differs is named on the quote', async () => {
    serve('accountant');
    const q = worksQuote([line({}), line({ lineNo: 2, gstBps: 1200, description: 'Vitrified tiles, laying only' })]);
    server.use(http.get(`/api/quotations/${q.id}`, () => HttpResponse.json(q)), http.get('/api/quotations/:id/changes', () => HttpResponse.json([])));
    const { container } = renderApp(`/quotations/${q.id}`);
    expect(await screen.findByText('Line 2: the list says 12%, this quotation charges 18%.')).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('the margin shows to the manager and not to the accountant', async () => {
    const withCost = worksQuote([line({ costRatePaise: 1800, marginBps: 3571 }), line({ lineNo: 2, tradeRateId: null, trade: 'other', description: 'Site cleaning', unit: 'lump_sum', qty: '1.000', ratePaise: 500_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 500_000, costRatePaise: null, marginBps: null })]);
    serve('manager');
    server.use(http.get(`/api/quotations/${withCost.id}`, () => HttpResponse.json(withCost)), http.get('/api/quotations/:id/changes', () => HttpResponse.json([])));
    const first = renderApp(`/quotations/${withCost.id}`);
    expect(await screen.findByText('Our cost ₹18 · Margin 35.7%')).toBeTruthy();
    // ₹33,600 sold, ₹21,600 cost: ₹12,000 (35.7%); the typed line has no cost.
    expect(screen.getByText(/Margin on our cost:/).textContent).toContain('₹12,000 (35.7% of the price)');
    expect(screen.getByText(/Margin on our cost:/).textContent).toContain('cost not entered for 1 line');
    expect(screen.getByText('Not printed')).toBeTruthy();
    first.unmount();

    // The API sends no cost to an accountant, and the page shows none.
    const plain = worksQuote([line({})]);
    serve('accountant');
    server.use(http.get(`/api/quotations/${plain.id}`, () => HttpResponse.json(plain)), http.get('/api/quotations/:id/changes', () => HttpResponse.json([])));
    renderApp(`/quotations/${plain.id}`);
    await screen.findByRole('list', { name: 'Lines of work' });
    expect(screen.queryByText(/Our cost/)).toBeNull();
    expect(screen.queryByText(/Margin on our cost/)).toBeNull();
  });

  it('the print page shows the bill of quantities, without our cost (2b.7)', async () => {
    serve('owner');
    const q = worksQuote([line({ ratePaise: 2_800, listRatePaise: 3_100 })]);
    server.use(http.get(`/api/quotations/${q.id}`, ({ request }) => {
      // The print reads ?print=1, which the API answers without cost.
      expect(new URL(request.url).searchParams.get('print')).toBe('1');
      return HttpResponse.json(q);
    }));
    renderApp(`/quotations/${q.id}/print`);
    const doc = await screen.findByRole('article', { name: 'Quotation for works' });
    const boq = within(doc).getByRole('region', { name: 'Bill of quantities' });
    for (const value of ['Painting', 'Plastic emulsion, 2 coats on putty', '₹28.00', '₹33,600.00', 'Subtotal, Painting', 'CGST 9%', '₹39,648.00']) expect(boq.textContent).toContain(value);
    expect(doc.textContent).not.toMatch(/Built-up|tier|Our cost|margin/i);
    expect(doc.textContent).not.toContain('₹31.00');
    expect(within(doc).getByRole('region', { name: 'Payment stages and terms' }).textContent).toContain('₹16,800.00');
  });
});
