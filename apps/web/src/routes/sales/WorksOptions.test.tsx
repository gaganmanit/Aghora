import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow, QuoteDetail } from './types';

/** Pass 13, 2.1: optional lines on a works quotation, shown apart and ticked at booking. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const LEAD_ID = newId();
const LEAD: LeadRow = {
  id: LEAD_ID, leadNo: 'LD/26-27/00051', name: 'Mr H. Tiwari (fictional)', phone: '9826000401', email: null, location: 'Kolar Road, Bhopal', source: 'referral', channelPartnerId: null,
  channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null, projectId: null,
  projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'negotiation', stageChangedAt: NOW, lostReason: null, notes: null,
  createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 1,
};

function worksQuote(patch: Partial<QuoteDetail> = {}): QuoteDetail {
  return {
    id: newId(), docNo: 'QT/26-27/00051', version: 1, parentId: null, leadId: LEAD_ID, quoteDate: '2026-12-25', validUntil: '2099-01-24', plotAreaSqft: null,
    plotDimensions: null, facing: null, siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '0.000', gstBps: 1800, discountBps: 0, terms: null, notes: null,
    status: 'posted', sentAt: NOW, outcome: 'accepted', acceptedTier: null, outcomeAt: NOW, outcomeNote: null, createdAt: NOW, createdBy: newId(),
    lead: { id: LEAD_ID, leadNo: LEAD.leadNo, name: LEAD.name, phone: LEAD.phone, email: null, location: LEAD.location, stage: 'negotiation', channelPartnerId: null },
    floors: [], tiers: [], extras: [], stages: [{ name: 'Start of work', bps: 4000 }, { name: 'Walls plastered', bps: 3000 }, { name: 'On completion', bps: 3000 }],
    kind: 'works',
    lines: [
      { lineNo: 1, tradeRateId: null, trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10.000', ratePaise: 750_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 7_500_000 },
      { lineNo: 2, tradeRateId: null, trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '2500.000', ratePaise: 3_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 7_500_000 },
      { lineNo: 3, tradeRateId: null, trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', qty: '4000.000', ratePaise: 2_500, listRatePaise: null, sac: null, gstBps: null, amountPaise: 10_000_000 },
    ],
    works: { taxablePaise: 25_000_000, cgstPaise: 2_250_000, sgstPaise: 2_250_000, roundOffPaise: 0, totalPaise: 29_500_000 },
    versions: [], superseded: false, newerVersionId: null, booking: null, attachments: [], history: [], ...patch,
  };
}

function serve(role: 'owner' | 'manager' | 'accountant', quote: QuoteDetail) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'sales.gst_bps', value: 1800 }])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(quote)),
    http.get('/api/quotations/:id/changes', () => HttpResponse.json([])),
    http.get(`/api/leads/${LEAD_ID}`, () => HttpResponse.json({ ...LEAD, followUps: [], activities: [], quotations: [], bookings: [] })),
    // A works quotation has no in-app agreement: the drawer must not ask for one.
    http.get('/api/quotations/:id/agreement', () => HttpResponse.json({ code: 'AGREEMENT_TURNKEY_ONLY', message: 'Not for works' }, { status: 422 })),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});


const OPTION_ID = newId();
const withOption = (patch: Partial<QuoteDetail> = {}) =>
  worksQuote({
    lines: [
      { id: newId(), lineNo: 1, tradeRateId: null, trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '1000.000', ratePaise: 4_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 4_000_000, optional: false },
      { id: OPTION_ID, lineNo: 2, tradeRateId: null, trade: 'waterproofing', description: 'Waterproofing coat on the terrace', unit: 'sqft', qty: '300.000', ratePaise: 2_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 600_000, optional: true },
    ],
    works: { taxablePaise: 4_000_000, cgstPaise: 360_000, sgstPaise: 360_000, roundOffPaise: 0, totalPaise: 4_720_000, optionalPaise: 600_000 },
    ...patch,
  });

describe('optional lines (Pass 13, 2.1)', () => {
  it('the quotation shows the option apart from the total', async () => {
    const quote = withOption();
    serve('owner', quote);
    renderApp(`/quotations/${quote.id}`);
    const list = await screen.findByRole('list', { name: 'Lines of work' });
    expect(list.textContent).toContain('Optional, not in the total');
    expect(document.body.textContent).toContain('Optional, not in the total₹6,000.00 + GST');
  });

  it('ticking the option at booking adds it to the contract value', async () => {
    const quote = withOption();
    serve('owner', quote);
    let sent: Record<string, unknown> | null = null;
    server.use(http.post(`/api/leads/${LEAD_ID}/convert`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    const drawer = await screen.findByRole('dialog');
    const value = within(drawer).getByLabelText(/Contract value/) as HTMLInputElement;
    expect(value.value).toBe('40000.00');
    await userEvent.click(within(drawer).getByRole('checkbox', { name: /Waterproofing coat on the terrace/ }));
    expect(value.value).toBe('46000.00');
    expect(within(drawer).getByText('As quoted: trade works with 1 option')).toBeTruthy();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ agreementValuePaise: 4_600_000, chosenOptionalLineIds: [OPTION_ID] });
    expectEachMessageOnce(drawer);
  });

  it('without a tick the option stays out', async () => {
    const quote = withOption();
    serve('owner', quote);
    let sent: Record<string, unknown> | null = null;
    server.use(http.post(`/api/leads/${LEAD_ID}/convert`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    const drawer = await screen.findByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ agreementValuePaise: 4_000_000 });
    expect(sent!).not.toHaveProperty('chosenOptionalLineIds');
  });
});
