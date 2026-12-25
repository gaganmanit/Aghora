import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow, QuoteDetail } from './types';

/** Pass 11, 2b.6: a trade works quotation accepted whole and converted at its total. Fictional names and rates. */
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

describe('converting a trade works quotation (Pass 11, 2b.6)', () => {
  it('the drawer shows the works total as the contract value', async () => {
    const quote = worksQuote();
    serve('owner', quote);
    let sent: Record<string, unknown> | null = null;
    server.use(http.post(`/api/leads/${LEAD_ID}/convert`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    renderApp(`/quotations/${quote.id}`);
    expect(await screen.findByText('Client accepted the trade works, ₹2,95,000.00')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    const drawer = await screen.findByRole('dialog');
    expect(drawer.textContent).toContain('Trade works of QT/26-27/00051');
    const value = within(drawer).getByLabelText(/Contract value/) as HTMLInputElement;
    expect(value.value).toBe('250000.00');
    expect(within(drawer).getByText('As quoted: trade works')).toBeTruthy();
    // 40% of ₹2,50,000 at the start of work.
    expect(drawer.textContent).toContain('₹1,00,000.00');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ quotationId: quote.id, agreementValuePaise: 25_000_000 });
    expect(sent!).not.toHaveProperty('tier');
    expect(sent!.agreementRevision).toBeUndefined();
    expectEachMessageOnce(drawer);
  });

  it('acceptance takes the whole list, with no tier', async () => {
    const quote = worksQuote({ outcome: null, outcomeAt: null });
    serve('accountant', quote);
    let sent: Record<string, unknown> | null = null;
    server.use(http.post(`/api/quotations/${quote.id}/accept`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
    }));
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Record acceptance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Did the client accept the quotation?' });
    expect(dialog.textContent).toContain('The client accepts the whole priced list: 3 lines, ₹2,95,000.00 with GST.');
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toEqual({ note: null });
  });
});

describe('converting a works job (Pass 12, 2.6)', () => {
  const SUP = { ...user('supervisor'), name: 'Ramesh (fictional supervisor)' };
  const OTHER = { ...user('supervisor'), name: 'Suresh (fictional supervisor)' };
  const sharmaQuote = () =>
    worksQuote({
      lead: { id: LEAD_ID, leadNo: LEAD.leadNo, name: 'Mrs A. Sharma', phone: LEAD.phone, email: null, location: LEAD.location, stage: 'negotiation', channelPartnerId: null },
      lines: [
        { lineNo: 1, tradeRateId: null, trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000.000', ratePaise: 1_200, listRatePaise: null, sac: null, gstBps: null, amountPaise: 1_200_000 },
        { lineNo: 2, tradeRateId: null, trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', qty: '600.000', ratePaise: 4_500, listRatePaise: null, sac: null, gstBps: null, amountPaise: 2_700_000 },
      ],
      works: { taxablePaise: 3_900_000, cgstPaise: 351_000, sgstPaise: 351_000, roundOffPaise: 0, totalPaise: 4_602_000 },
    });
  function serveCodes(quote: QuoteDetail, role: 'owner' | 'manager') {
    serve(role, quote);
    let asked: string | null = null;
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.get(`/api/leads/${LEAD_ID}`, () => HttpResponse.json({ ...LEAD, name: 'Mrs A. Sharma', followUps: [], activities: [], quotations: [], bookings: [] })),
      http.get('/api/project-codes/next', ({ request }) => {
        asked = new URL(request.url).searchParams.get('base');
        return HttpResponse.json({ code: 'TK-SHARMA-2', usualSupervisorId: SUP.id });
      }),
      http.get('/api/users', () => HttpResponse.json([{ ...OTHER, projectIds: [] }, { ...SUP, projectIds: [] }, { ...user('accountant'), projectIds: [] }])),
      http.post(`/api/leads/${LEAD_ID}/convert`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
      }),
    );
    return { asked: () => asked, sent: () => sent };
  }
  const openDrawer = async (quote: QuoteDetail) => {
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    return screen.findByRole('dialog');
  };

  it('the drawer proposes TK-SHARMA-2 and the trade name', async () => {
    const quote = sharmaQuote();
    const io = serveCodes(quote, 'owner');
    const drawer = await openDrawer(quote);
    const code = within(drawer).getByLabelText(/Project code/) as HTMLInputElement;
    await waitFor(() => expect(code.value).toBe('TK-SHARMA-2'));
    expect(io.asked()).toBe('TK-SHARMA');
    expect((within(drawer).getByLabelText(/Project name/) as HTMLInputElement).value).toBe('Sharma: painting, flooring');
    const sup = within(drawer).getByLabelText('Assign supervisor') as HTMLSelectElement;
    await waitFor(() => expect(sup.value).toBe(SUP.id));
    expect(within(sup).getAllByRole('option').map((o) => o.textContent)).toEqual(['None for now', 'Ramesh (fictional supervisor)', 'Suresh (fictional supervisor)']);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(io.sent()).not.toBeNull());
    expect(io.sent()).toMatchObject({ project: { code: 'TK-SHARMA-2', name: 'Sharma: painting, flooring' }, supervisorUserId: SUP.id });
    expectEachMessageOnce(drawer);
  });

  it('only the owner assigns the supervisor', async () => {
    const quote = sharmaQuote();
    const io = serveCodes(quote, 'manager');
    const drawer = await openDrawer(quote);
    await waitFor(() => expect((within(drawer).getByLabelText(/Project code/) as HTMLInputElement).value).toBe('TK-SHARMA-2'));
    expect(within(drawer).queryByLabelText('Assign supervisor')).toBeNull();
    expect(within(drawer).getByText('Ask the owner to assign a supervisor. The project’s setup list shows it until then.')).toBeTruthy();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(io.sent()).not.toBeNull());
    expect(io.sent()!).not.toHaveProperty('supervisorUserId');
  });
});
