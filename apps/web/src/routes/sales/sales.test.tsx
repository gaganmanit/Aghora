import { sampleQuotation } from './pdf/quotationPdf.fixture';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery } from '../../test-utils';
import { todayIst } from '../../workflow';
import { JvForm } from '../jv/JvForm';
import type { JvDetail, Tranche } from '../jv/types';
import { LeadForm } from './LeadForm';
import { PartnerForm } from './PartnerForm';
import { QuotationForm } from './QuotationForm';
import { stagesProblem, toDrafts } from './StagesEditor';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import type { FollowUp, LeadRow, QuoteDetail, QuoteTierLine, RateTier, Receivables } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-12T06:00:00.000Z';
const SALES_SETTINGS = [...SETTINGS, { key: 'sales.manager_discount_limit_bps', value: 300 }, { key: 'sales.commission_bps', value: 100 }];

// Pass 11, 2.2: checked by the owner, so the form shows no first-draft notice (TierNotice.test.tsx covers it).
const TIERS: RateTier[] = [
  { tier: 'essential', label: 'Essential', tagline: null, ratePaise: 145_000, specs: [], updatedBy: null, updatedAt: NOW, checkedBy: newId(), checkedAt: NOW },
  { tier: 'smart', label: 'Smart', tagline: null, ratePaise: 155_000, specs: [], updatedBy: null, updatedAt: NOW, checkedBy: newId(), checkedAt: NOW },
  { tier: 'premium', label: 'Premium', tagline: null, ratePaise: 170_000, specs: [], updatedBy: null, updatedAt: NOW, checkedBy: newId(), checkedAt: NOW },
];

function lead(extra: Partial<LeadRow> = {}): LeadRow {
  return {
    id: newId(), leadNo: 'LD/26-27/00001', name: 'Ravi Sharma', phone: '9826012345', email: null, location: 'Kolar Road', source: 'walk_in', channelPartnerId: null,
    channelPartnerName: null, path: 'turnkey', plotAreaSqft: '1500.000', plotDimensions: '30 x 50', budgetPaise: null, tierInterest: 'smart', projectId: null,
    projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: NOW, lostReason: null, notes: null,
    createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0, ...extra,
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SALES_SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SALES_SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/quote-tiers', () => HttpResponse.json(TIERS)),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/quotations/:id/agreement', () => HttpResponse.json({ basis: 'basis', editable: true, stale: false, revision: 0, draft: null, savedAt: null, savedBy: null, history: [] })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
});

describe('Payment stages', () => {
  it('only a schedule of named stages that totals exactly 100% can be saved', () => {
    expect(stagesProblem(toDrafts([{ name: 'Advance', bps: 4000 }, { name: 'Slab', bps: 6000 }]))).toBeNull();
    expect(stagesProblem(toDrafts([{ name: 'Advance', bps: 4000 }, { name: 'Slab', bps: 5000 }]))).toBe('Stages must total 100% (now 90%)');
    expect(stagesProblem(toDrafts([{ name: ' ', bps: 10000 }]))).toBe('Name every stage');
    expect(stagesProblem(toDrafts([{ name: 'Advance', bps: 10000 }, { name: 'Slab', bps: 0 }]))).toBe('Give every stage a share above 0%');
    expect(stagesProblem([])).toBe('Add at least one stage');
  });
});

describe('Quotation form', () => {
  it('uses lead interest for the preview and updates the total and payment schedule when a tier is picked', async () => {
    const l = lead({ tierInterest: 'premium' });
    server.use(http.get('/api/leads', () => HttpResponse.json([l])));
    renderWithQuery(<QuotationForm leadId={l.id} onSaved={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText('Floor 1 area'), '1200');
    await userEvent.type(screen.getByLabelText('Floor 2 area'), '800');
    expect(screen.getByRole('radio', { name: 'Premium' })).toHaveProperty('checked', true);
    for (const [name, total, advance] of [
      ['Premium', '₹40,12,000.00', '₹3,40,000.00'],
      ['Essential', '₹34,22,000.00', '₹2,90,000.00'],
      ['Smart', '₹36,58,000.00', '₹3,10,000.00'],
      ['Premium', '₹40,12,000.00', '₹3,40,000.00'],
    ] as const) {
      await userEvent.click(screen.getByText(name));
      expect((screen.getByRole('radio', { name }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByLabelText('Selected tier total').textContent).toContain(total);
      expect(screen.getByLabelText('Stage 1 name').closest('li')?.textContent).toContain(advance);
    }
    expect(screen.getByLabelText('Smart rate per sq ft')).toHaveProperty('value', '1550.00');
  });

  it('shows the exact difference for custom Premium rates and never labels an empty rate as list price', async () => {
    const l = lead({ tierInterest: 'premium' });
    server.use(http.get('/api/leads', () => HttpResponse.json([l])));
    renderWithQuery(<QuotationForm leadId={l.id} onSaved={vi.fn()} />);
    const rate = await screen.findByLabelText('Premium rate per sq ft');
    expect(screen.getAllByText('At list rate')).toHaveLength(3);
    await userEvent.clear(rate);
    expect(screen.getAllByText('At list rate')).toHaveLength(2);
    await userEvent.type(rate, '1750');
    expect(screen.getByText('₹50.00/sq ft above list')).toBeTruthy();
    expect(screen.queryByText('Owner approval needed')).toBeNull();
    await userEvent.clear(rate);
    await userEvent.type(rate, '1699.99');
    expect(screen.getByText('₹0.01/sq ft below list')).toBeTruthy();
    await userEvent.clear(rate);
    await userEvent.type(rate, '1700');
    expect(screen.getAllByText('At list rate')).toHaveLength(3);
  });

  it('shows changed GST, list rate and specifications before saving, without changing the negotiated price', async () => {
    const l = lead({ tierInterest: 'premium' });
    const q = sampleQuotation({ status: 'draft', docNo: null, outcome: null, acceptedTier: null, leadId: l.id, updatedAt: NOW, notes: 'Keep the tiles' });
    const saved = vi.fn();
    const edits: unknown[] = [];
    server.use(
      http.get('/api/leads', () => HttpResponse.json([l])),
      http.get('/api/settings', () => HttpResponse.json([...SALES_SETTINGS, { key: 'sales.gst_bps', value: 1200 }])),
      http.get('/api/quote-tiers', () => HttpResponse.json(TIERS.map((t) => ({ ...t, specs: [{ label: 'Flooring', value: 'Tile allowance ₹135' }] })))),
      http.patch('/api/quotations/:id', async ({ request }) => {
        edits.push(await request.json());
        return HttpResponse.json(q);
      }),
    );
    renderWithQuery(<QuotationForm quote={q} onSaved={saved} />);
    await screen.findByText('Review pricing changes');
    const review = screen.getByRole('region', { name: 'Review pricing changes' });
    expect(review.textContent).toContain('₹1,750');
    expect(review.textContent).toContain('₹1,700');
    expect(review.textContent).toContain('18%');
    expect(review.textContent).toContain('12%');
    expect(review.textContent).toContain('Tile allowance ₹135');
    expect(screen.getByLabelText('Selected tier total').textContent).toContain('₹40,17,900.00');
    await userEvent.type(screen.getByLabelText('Note for the approver'), ' and fittings');
    await userEvent.click(screen.getByRole('button', { name: 'Apply to preview' }));
    expect(screen.getByLabelText('Selected tier total').textContent).toContain('₹38,13,600.00');
    expect(screen.getByLabelText('Premium rate per sq ft')).toHaveProperty('value', '1700.00');
    expect(edits).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(edits).toMatchObject([{ notes: 'Keep the tiles and fittings', expectedUpdatedAt: NOW, pricingBasis: { gstBps: 1200 },
      extras: [{ description: 'Rainwater harvesting provision', qty: '1', unit: 'job', ratePaise: 500_000 }] }]);
  });

  it('keeps an open new quotation through a failed pricing refresh and retries without a second save', async () => {
    const l = lead();
    let changed = false, unavailable = true;
    const bodies: unknown[] = [];
    server.use(
      http.get('/api/leads', () => HttpResponse.json([l])),
      http.get('/api/settings', () => {
        if (changed && unavailable) return new HttpResponse(null, { status: 503 });
        return HttpResponse.json([...SALES_SETTINGS, { key: 'sales.gst_bps', value: changed ? 1200 : 1800 }]);
      }),
      http.post('/api/quotations', async ({ request }) => {
        bodies.push(await request.json());
        changed = true;
        return HttpResponse.json({ code: 'QUOTE_PRICING_CHANGED', message: 'Review new GST' }, { status: 409 });
      }),
    );
    renderWithQuery(<QuotationForm leadId={l.id} onSaved={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText('Floor 1 area'), '1200');
    await userEvent.type(screen.getByLabelText('Floor 2 area'), '1000');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    const retry = await screen.findByRole('button', { name: 'Retry pricing check' });
    expect(bodies).toMatchObject([{ pricingBasis: { gstBps: 1800 } }]);
    expect(screen.getByLabelText('Floor 1 area')).toHaveProperty('value', '1200');
    unavailable = false;
    await userEvent.click(retry);
    await userEvent.click(await screen.findByRole('button', { name: 'Apply to preview' }));
    expect(screen.getByLabelText('Selected tier total').textContent).toContain('₹38,19,200.00');
    expect(bodies).toHaveLength(1);
  });

  it('keeps a competing draft edit open with a link to inspect the saved copy', async () => {
    const l = lead();
    const q = sampleQuotation({ status: 'draft', leadId: l.id, updatedAt: NOW, notes: '', outcome: null, acceptedTier: null });
    const writes: unknown[] = [];
    server.use(
      http.get('/api/leads', () => HttpResponse.json([l])),
      http.get('/api/quote-tiers', () => HttpResponse.json(q.tiers.map((t) => ({ ...t, ratePaise: t.listRatePaise })))),
      http.patch('/api/quotations/:id', async ({ request }) => {
        writes.push(await request.json());
        return HttpResponse.json({ code: 'QUOTE_DRAFT_CHANGED', message: 'Another tab saved the draft.' }, { status: 409 });
      }),
    );
    renderWithQuery(<QuotationForm quote={q} onSaved={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText('Note for the approver'), 'Compare both changes');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    const link = await screen.findByRole('link', { name: 'Open saved draft' });
    expect(link.getAttribute('href')).toBe('/quotations/' + q.id);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByLabelText('Note for the approver')).toHaveProperty('value', 'Compare both changes');
    expect(writes).toMatchObject([{ expectedUpdatedAt: NOW }]);
  });

  it('points out a missing floor name instead of leaving the draft silently unsaved', async () => {
    const l = lead();
    server.use(http.get('/api/leads', () => HttpResponse.json([l])));
    renderWithQuery(<QuotationForm leadId={l.id} onSaved={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText('Floor 1 area'), '900');
    await userEvent.type(screen.getByLabelText('Floor 2 area'), '700');
    await userEvent.clear(screen.getByLabelText('Floor 2 name'));
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter a floor name');
  });

  it('prices all three tiers from the rate card and will not save until the stages total 100%', async () => {
    const l = lead();
    const bodies: Record<string, unknown>[] = [];
    const saved = vi.fn();
    server.use(
      http.get('/api/leads', () => HttpResponse.json([l])),
      http.post('/api/quotations', async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    renderWithQuery(<QuotationForm leadId={l.id} onSaved={saved} />);

    await userEvent.type(await screen.findByLabelText('Floor 1 area'), '1200');
    await userEvent.type(screen.getByLabelText('Floor 2 area'), '1000');
    // 2,200 sq ft x ₹1,550 = ₹34,10,000 + 18% GST = ₹40,23,800 for Smart.
    expect(screen.getAllByText('₹40,23,800.00').length).toBeGreaterThan(0);

    // A quoted Smart rate 5% under list is beyond the manager's 3% and needs the owner.
    const smart = screen.getByLabelText('Smart rate per sq ft');
    await userEvent.clear(smart);
    await userEvent.type(smart, '1472.50');
    expect(screen.getByText('5% below list · owner approves')).toBeTruthy();

    // Break the schedule: the advance drops to 5%, so stages total 95%.
    const advance = screen.getByLabelText('Stage 1 share');
    await userEvent.clear(advance);
    await userEvent.type(advance, '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('alert').textContent).toBe('Stages must total 100% (now 95%)');
    expect(bodies).toHaveLength(0);

    await userEvent.clear(advance);
    await userEvent.type(advance, '10');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    const body = bodies[0]!;
    expect(body).toMatchObject({
      leadId: l.id,
      plotAreaSqft: '1500',
      plotDimensions: '30 x 50',
      siteLocation: 'Kolar Road',
      floors: [
        { name: 'Ground floor', areaSqft: '1200' },
        { name: 'First floor', areaSqft: '1000' },
      ],
      tiers: [
        { tier: 'essential', ratePaise: 145_000 },
        { tier: 'smart', ratePaise: 147_250 },
        { tier: 'premium', ratePaise: 170_000 },
      ],
    });
    const stages = body.stages as { name: string; bps: number }[];
    expect(stages.reduce((s, x) => s + x.bps, 0)).toBe(10_000);
    expect(stages[0]).toEqual({ name: 'Advance', bps: 1000 });
  });

  it('asks for the lead and a floor area before saving', async () => {
    const posted = vi.fn();
    server.use(
      http.get('/api/leads', () => HttpResponse.json([lead()])),
      http.post('/api/quotations', () => {
        posted();
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    renderWithQuery(<QuotationForm onSaved={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
    expect(screen.getByText('Choose the lead')).toBeTruthy();
    expect(posted).not.toHaveBeenCalled();
  });

  it('replaces the previous lead’s site, area, dimensions and interest together', async () => {
    const first = lead();
    const next = lead({ name: 'Second client', location: 'Bawadia Kalan', plotAreaSqft: '1850.000', plotDimensions: null, tierInterest: 'essential' });
    server.use(http.get('/api/leads', () => HttpResponse.json([first, next])));
    renderWithQuery(<QuotationForm leadId={first.id} onSaved={vi.fn()} />);
    const select = await screen.findByRole('combobox', { name: /Lead/ });
    expect(screen.getByLabelText('Site')).toHaveProperty('value', 'Kolar Road');
    await userEvent.selectOptions(select, next.id);
    expect(screen.getByLabelText('Site')).toHaveProperty('value', 'Bawadia Kalan');
    expect(screen.getByLabelText('Size')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Plot area (sq ft)')).toHaveProperty('value', '1850');
    expect(screen.getByRole('radio', { name: 'Essential' })).toHaveProperty('checked', true);
  });

  it('offers only open turnkey leads', async () => {
    server.use(
      http.get('/api/leads', () =>
        HttpResponse.json([
          lead({ name: 'Open turnkey' }),
          lead({ id: newId(), name: 'Unit buyer', path: 'unit' }),
          lead({ id: newId(), name: 'Already lost', stage: 'lost' }),
        ]),
      ),
    );
    renderWithQuery(<QuotationForm onSaved={vi.fn()} />);
    const select = await screen.findByRole('combobox', { name: /Lead/ });
    const names = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['Choose a lead', 'Open turnkey · LD/26-27/00001']);
  });
});

describe('Lead form', () => {
  beforeEach(() => { server.use(http.get('/api/me', () => HttpResponse.json(user('accountant')))); });
  it('requires a name and phone, and a channel partner when the lead came through one', async () => {
    const posted = vi.fn();
    server.use(
      http.post('/api/leads', () => {
        posted();
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    renderWithQuery(<LeadForm onClose={vi.fn()} onSaved={vi.fn()} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'channel_partner');
    await userEvent.click(screen.getByRole('button', { name: 'Add lead' }));
    expect(await screen.findByText('Choose the channel partner who brought the lead')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: /Name/ }).getAttribute('aria-invalid')).toBe('true');
    expect(posted).not.toHaveBeenCalled();
  });

  it('sends a turnkey lead with its plot', async () => {
    const bodies: unknown[] = [];
    const saved = vi.fn();
    server.use(
      http.post('/api/leads', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...lead(), followUps: [], activities: [], quotations: [], bookings: [] }, { status: 201 });
      }),
    );
    renderWithQuery(<LeadForm onClose={vi.fn()} onSaved={saved} />);
    await userEvent.type(screen.getByRole('textbox', { name: /Name/ }), 'Meena Verma');
    await userEvent.type(screen.getByRole('textbox', { name: /Phone/ }), '98260 11111');
    await userEvent.type(screen.getByRole('textbox', { name: /Plot area/ }), '1200');
    await userEvent.click(screen.getByRole('button', { name: 'Add lead' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({ name: 'Meena Verma', phone: '9826011111', path: 'turnkey', source: 'walk_in', plotAreaSqft: '1200', projectId: null, channelPartnerId: null });
  });
});

describe('Channel partner form', () => {
  it('uses the standard commission unless the partner has their own rate', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post('/api/channel-partners', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    const saved = vi.fn();
    renderWithQuery(<PartnerForm onClose={vi.fn()} onSaved={saved} />);
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'Sunil Agarwal');
    await userEvent.type(screen.getByRole('textbox', { name: /Phone/ }), '9893012345');
    await userEvent.click(screen.getByRole('button', { name: /Add partner|Save/ }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({ name: 'Sunil Agarwal', phone: '9893012345', commissionBps: null, bank: null, active: true });
  });
});

describe('JV parcel form', () => {
  it('will not create a parcel until the landowners’ shares total 100%', async () => {
    const bodies: Record<string, unknown>[] = [];
    const saved = vi.fn();
    server.use(
      http.post('/api/jv', async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }),
    );
    renderWithQuery(<JvForm onClose={vi.fn()} onSaved={saved} />);
    await userEvent.type(screen.getByRole('textbox', { name: /Parcel name/ }), 'Kolar Road JV');
    await userEvent.type(screen.getByRole('textbox', { name: /Village/ }), 'Kolar');
    await userEvent.type(screen.getByRole('textbox', { name: /District/ }), 'Bhopal');
    await userEvent.type(screen.getByRole('textbox', { name: /Khasra/ }), '112/1, 112/2');
    await userEvent.type(screen.getByRole('textbox', { name: /Area/ }), '139392');
    expect(screen.getByText('3.2 acres')).toBeTruthy();

    await userEvent.type(screen.getByRole('textbox', { name: 'Landowner 1' }), 'Ramesh Patel');
    await userEvent.click(screen.getByRole('button', { name: 'Add landowner' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Landowner 2' }), 'Suresh Patel');
    const shares = screen.getAllByRole('textbox', { name: 'Share' });
    await userEvent.clear(shares[0]!);
    await userEvent.type(shares[0]!, '60');
    await userEvent.type(shares[1]!, '30');
    expect(screen.getByText('Total 90%')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Create parcel' }));
    expect(await screen.findByText('Landowners\' shares must total 100% (now 90%)')).toBeTruthy();
    expect(bodies).toHaveLength(0);

    await userEvent.clear(shares[1]!);
    await userEvent.type(shares[1]!, '40');
    await userEvent.click(screen.getByRole('button', { name: 'Create parcel' }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(bodies[0]).toMatchObject({
      name: 'Kolar Road JV',
      areaSqft: '139392',
      shareModel: 'area',
      ownerShareBps: 4000,
      landowners: [
        { name: 'Ramesh Patel', shareBps: 6000 },
        { name: 'Suresh Patel', shareBps: 4000 },
      ],
      tranches: [],
    });
  });

  it('suggests a tranche schedule gated on approvals from the agreed deposit and advance', async () => {
    renderWithQuery(<JvForm onClose={vi.fn()} onSaved={vi.fn()} />);
    const suggest = screen.getByRole('button', { name: 'Suggest a schedule' });
    expect((suggest as HTMLButtonElement).disabled).toBe(true);
    const deposit = screen.getByRole('textbox', { name: /Refundable deposit/ });
    const advance = screen.getByRole('textbox', { name: /Land advance/ });
    // Half-typed amounts must not break the live totals.
    await userEvent.clear(deposit);
    await userEvent.type(deposit, '5.0.0');
    await userEvent.clear(deposit);
    await userEvent.type(deposit, '500000');
    await userEvent.clear(advance);
    await userEvent.type(advance, '2000000');
    await userEvent.click(suggest);
    expect(screen.getByDisplayValue('Security deposit on signing')).toBeTruthy();
    expect(screen.getByDisplayValue('Advance on diversion order')).toBeTruthy();
    expect(screen.getByDisplayValue('Advance on T&CP layout approval')).toBeTruthy();
    expect(screen.getByText(/Deposit ₹5,00,000.00 of ₹5,00,000.00 · advance ₹20,00,000.00 of ₹20,00,000.00/)).toBeTruthy();
  });
});

describe('Sales screens', () => {
  it('receivables show each client in age buckets with a ledger link', async () => {
    const partyId = newId();
    const data: Receivables = {
      asOf: todayIst(),
      clients: [
        {
          partyId, name: 'Anita Joshi', phone: '9826099999', current: 0, d0_30: 25_000_000, d31_60: 0, d61_90: 10_000_000, d90_plus: 0,
          totalPaise: 35_000_000, unappliedPaise: 0, oldestDate: '2026-09-01', advancePaise: 0, bookingNos: ['BK/26-27/00001'],
        } as unknown as Receivables['clients'][number],
      ],
      totals: { current: 0, d0_30: 25_000_000, d31_60: 0, d61_90: 10_000_000, d90_plus: 0, totalPaise: 35_000_000, unappliedPaise: 0, advancePaise: 0 } as unknown as Receivables['totals'],
    };
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
      http.get('/api/sales/receivables', () => HttpResponse.json(data)),
    );
    renderApp('/receivables');
    const table = await screen.findByRole('table', { name: /Receivables|Clients/ });
    const row = within(table).getByRole('row', { name: /Anita Joshi/ });
    expect(row.textContent).toContain('₹2,50,000');
    expect(row.textContent).toContain('₹1,00,000');
    expect(row.textContent).toContain('₹3,50,000');
    expect((await within(row).findByRole('link', { name: /Ledger/ })).getAttribute('href')).toContain(`partyId=${partyId}`);
  });

  it('follow-ups open on the overdue list and say how late each call is', async () => {
    const due = new Date(`${todayIst()}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() - 3);
    const f: FollowUp = {
      id: newId(), leadId: newId(), leadNo: 'LD/26-27/00004', leadName: 'Kavita Rao', phone: '9826033333', stage: 'contacted', dueDate: due.toISOString().slice(0, 10),
      purpose: 'Share the Smart tier proposal', assignedTo: null, assignedName: null, status: 'open', outcome: null, doneAt: null, overdue: true,
    };
    const views: string[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get('/api/follow-ups', ({ request }) => {
        views.push(new URL(request.url).searchParams.get('view')!);
        return HttpResponse.json([f]);
      }),
    );
    renderApp('/leads/follow-ups');
    expect((await screen.findAllByText('3 days late')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Share the Smart tier proposal').length).toBeGreaterThan(0);
    expect(views).toContain('overdue');
  });
});

describe('JV parcel page', () => {
  it('flags an overdue tranche and keeps Pay locked until its approvals are signed off', async () => {
    const jvId = newId();
    const approvalId = newId();
    const tranche = (extra: Partial<Tranche>): Tranche => ({
      id: newId(), agreementId: jvId, lineNo: 1, name: 'Security deposit on signing', kind: 'deposit', amountPaise: 50_000_000, dueDate: '2026-11-01',
      requires: [], paidPaise: 0, pendingPaise: 0, payments: [], state: 'overdue', blockedBy: [], ...extra,
    });
    const jv: JvDetail = {
      id: jvId, code: 'JV-001', name: 'Kolar Road JV', village: 'Kolar', tehsil: 'Huzur', district: 'Bhopal', khasraNos: '112/1', areaSqft: '139392.000',
      shareModel: 'area', ownerShareBps: 4000, depositPaise: 50_000_000, advancePaise: 200_000_000, agreementDate: '2026-10-01', status: 'active',
      projectId: null, projectCode: null, projectName: null, notes: null, createdBy: newId(), createdAt: NOW, updatedAt: NOW,
      landowners: [{ id: newId(), lineNo: 1, name: 'Ramesh Patel', phone: null, pan: null, address: null, shareBps: 10000 }],
      tranches: [
        tranche({}),
        tranche({ lineNo: 2, name: 'Advance on diversion order', kind: 'advance', amountPaise: 100_000_000, dueDate: '2027-01-01', state: 'due', requires: ['diversion'], blockedBy: ['diversion'] }),
      ],
      approvals: [
        {
          id: approvalId, agreementId: jvId, kind: 'diversion', label: 'Diversion order', authorityStatus: 'applied', authority: 'SDM Huzur', refNo: null, appliedOn: '2026-10-15',
          grantedOn: null, validUntil: null, notes: null, status: 'draft', docNo: null, updatedAt: NOW, fileCount: 0, daysLeft: null, expired: false, expiring: false,
        },
      ],
    };
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get(`/api/jv/${jvId}`, () => HttpResponse.json(jv)),
    );
    renderApp(`/jv/${jvId}`);
    expect(await screen.findByText('1 tranche overdue')).toBeTruthy();
    const pays = screen.getAllByRole('button', { name: 'Pay' }) as HTMLButtonElement[];
    expect(pays.map((b) => b.disabled)).toEqual([false, true]);
    expect(screen.getByText('Waiting on sign-off:')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Diversion order/ }).some((a) => a.getAttribute('href') === `/jv/approvals/${approvalId}`)).toBe(true);
  });
});

describe('Client proposal', () => {
  it('keeps the old version separate when opening and revisiting a new revision', async () => {
    const first = sampleQuotation({ id: newId(), version: 1, acceptedTier: null, outcome: null });
    const revision = sampleQuotation({ id: newId(), version: 2, status: 'draft', acceptedTier: null, outcome: null });
    revision.versions = [first, revision].map(({ id, version, status, outcome, quoteDate, createdAt }) =>
      ({ id, version, status, outcome, quoteDate, createdAt }));
    let revised = false;
    let reads = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get(`/api/quotations/${first.id}`, () => {
        reads++;
        return HttpResponse.json(revised ? { ...first, superseded: true, newerVersionId: revision.id } : first);
      }),
      http.post(`/api/quotations/${first.id}/revise`, () => {
        revised = true;
        return HttpResponse.json(revision, { status: 201 });
      }),
      http.get(`/api/quotations/${revision.id}`, () => HttpResponse.json(revision)),
    );
    renderApp(`/quotations/${first.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Revise' }));
    await screen.findByRole('link', { name: /Version 1/ });
    expect(reads).toBe(2);
    await userEvent.click(screen.getByRole('link', { name: /Version 1/ }));
    expect(await screen.findByText('A newer version exists')).toBeTruthy();
  });

  it('shows a sent version as sent and an expired one as expired in the Versions list', async () => {
    const sent = sampleQuotation({ id: newId(), version: 1, acceptedTier: null, outcome: null, sentAt: '2026-11-02T05:00:00Z', validUntil: '2026-12-01' });
    const current = sampleQuotation({ id: newId(), version: 2, acceptedTier: null, outcome: null, sentAt: '2026-12-20T05:00:00Z', validUntil: '2099-12-31' });
    current.versions = [sent, current].map(({ id, version, status, outcome, quoteDate, createdAt, sentAt, validUntil }) =>
      ({ id, version, status, outcome, quoteDate, createdAt, sentAt, validUntil }));
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get(`/api/quotations/${current.id}`, () => HttpResponse.json(current)),
    );
    renderApp(`/quotations/${current.id}`);
    const v1 = await screen.findByRole('link', { name: /Version 1/ });
    const v2 = screen.getByRole('link', { name: /Version 2/ });
    expect(v1.textContent).toContain('Expired');
    expect(v2.textContent).toContain('Sent');
    expect(v2.textContent).not.toContain('not sent');
  });

  it('prints cover, all three tiers side by side, specifications, the stage split and the standard terms', async () => {
    const id = newId();
    const tierLine = (tier: QuoteTierLine['tier'], label: string, ratePaise: number): QuoteTierLine => {
      const constructionPaise = ratePaise * 2000;
      const tax = Math.round(constructionPaise * 0.09);
      return {
        tier, label, tagline: null, listRatePaise: ratePaise, ratePaise, specs: [{ label: 'Cement', value: `${label} cement` }],
        constructionPaise, extrasPaise: 0, taxablePaise: constructionPaise, cgstPaise: tax, sgstPaise: tax, roundOffPaise: 0, totalPaise: constructionPaise + 2 * tax,
      };
    };
    const quote: QuoteDetail = {
      id, docNo: 'QT/26-27/00007', version: 1, parentId: null, leadId: newId(), quoteDate: '2026-12-12', validUntil: '2027-01-11', plotAreaSqft: '1500.000',
      plotDimensions: '30 x 50', facing: 'East', siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '2000.000', gstBps: 1800, discountBps: 0, terms: null, notes: null,
      status: 'posted', sentAt: NOW, outcome: null, acceptedTier: null, outcomeAt: null, outcomeNote: null, createdAt: NOW, createdBy: newId(),
      lead: { id: newId(), leadNo: 'LD/26-27/00001', name: 'Ravi Sharma', phone: '9826012345', email: null, location: 'Kolar Road', stage: 'quoted', channelPartnerId: null },
      floors: [{ name: 'Ground floor', areaSqft: '1000.000' }, { name: 'First floor', areaSqft: '1000.000' }],
      tiers: [tierLine('essential', 'Essential', 145_000), tierLine('smart', 'Smart', 155_000), tierLine('premium', 'Premium', 170_000)],
      extras: [], stages: [...DEFAULT_PAYMENT_STAGES], versions: [], superseded: false, newerVersionId: null, booking: null, attachments: [], history: [],
    };
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/quotations/${id}`, () => HttpResponse.json(quote)),
    );
    renderApp(`/quotations/${id}/print`);
    const doc = await screen.findByRole('article', { name: 'Construction proposal' });
    const cover = within(doc).getByRole('region', { name: 'Cover' });
    expect(cover.textContent).toContain('Ravi Sharma');
    expect(cover.textContent).toContain('QT/26-27/00007');
    // ₹1,450 × 2,000 sq ft = ₹29,00,000 + 18% = ₹34,22,000; Smart ₹36,58,000; Premium ₹40,12,000.
    for (const total of ['₹34,22,000', '₹36,58,000', '₹40,12,000']) expect(doc.textContent).toContain(total);
    expect(doc.textContent).toContain('Smart cement');
    // Advance 10% of the Smart contract value (₹31,00,000) is ₹3,10,000.
    expect(doc.textContent).toContain('₹3,10,000.00');
    const terms = within(doc).getByRole('region', { name: 'Payment stages and terms' });
    expect(within(terms).getByRole('heading', { name: 'Terms' })).toBeTruthy();
    expect(terms.textContent).toContain('civil labour contract');
    expect(doc.textContent).not.toMatch(/theka/i);
  });
});

describe('Converting a won lead', () => {
  function wonQuote() {
    const id = newId();
    const leadId = newId();
    const constructionPaise = 155_000 * 2000;
    const tax = Math.round(constructionPaise * 0.09);
    const smart: QuoteTierLine = {
      tier: 'smart', label: 'Smart', tagline: null, listRatePaise: 155_000, ratePaise: 155_000, specs: [], constructionPaise, extrasPaise: 0,
      taxablePaise: constructionPaise, cgstPaise: tax, sgstPaise: tax, roundOffPaise: 0, totalPaise: constructionPaise + 2 * tax,
    };
    const quote: QuoteDetail = {
      id, docNo: 'QT/26-27/00008', version: 1, parentId: null, leadId, quoteDate: '2026-12-12', validUntil: '2027-01-11', plotAreaSqft: '1500.000',
      plotDimensions: '30 x 50', facing: 'East', siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '2000.000', gstBps: 1800, discountBps: 0, terms: null, notes: null,
      status: 'posted', sentAt: NOW, outcome: 'accepted', acceptedTier: 'smart', outcomeAt: NOW, outcomeNote: null, createdAt: NOW, createdBy: newId(),
      lead: { id: leadId, leadNo: 'LD/26-27/00001', name: 'Ravi Sharma', phone: '9826012345', email: null, location: 'Kolar Road', stage: 'won', channelPartnerId: null },
      floors: [{ name: 'Ground floor', areaSqft: '2000.000' }], tiers: [smart], extras: [], stages: [...DEFAULT_PAYMENT_STAGES], versions: [], superseded: false,
      newerVersionId: null, booking: null, attachments: [], history: [],
    };
    const leadDetail = { ...lead({ id: leadId, stage: 'won' }), followUps: [], activities: [], quotations: [], bookings: [] };
    return { quote, leadDetail };
  }

  it('an accountant can only save a pre-booking; the agreement is executed by an approver', async () => {
    const { quote, leadDetail } = wonQuote();
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(quote)),
      http.get(`/api/leads/${leadDetail.id}`, () => HttpResponse.json(leadDetail)),
      http.post(`/api/leads/${leadDetail.id}/convert`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ message: 'stop here' }, { status: 400 });
      }),
    );
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    const drawer = await screen.findByRole('dialog');
    await within(drawer).findByRole('button', { name: 'Create booking' });
    expect(within(drawer).queryByLabelText('Construction agreement signed')).toBeNull();
    expect(drawer.textContent).toContain('An owner or manager records the agreement');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.agreementDate).toBeNull();
  });

  it('a manager also starts with an unsigned pre-booking', async () => {
    const { quote, leadDetail } = wonQuote();
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
      http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(quote)),
      http.get(`/api/leads/${leadDetail.id}`, () => HttpResponse.json(leadDetail)),
    );
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    const drawer = await screen.findByRole('dialog');
    await within(drawer).findByRole('button', {name:'Create booking'});
    expect(within(drawer).queryByLabelText('Construction agreement signed')).toBeNull();
    expect(drawer.textContent).toContain('after both parties sign');
  });
});
