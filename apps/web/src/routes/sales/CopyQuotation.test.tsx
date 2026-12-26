import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { LeadRow, QuoteDetail } from './types';

/** Pass 12, 1.3: copy a works quotation to another lead, and "the list now says". Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const lead = (name: string, leadNo: string): LeadRow => ({
  id: newId(), leadNo, name, phone: '9826001301', email: null, location: 'Kolar Road, Bhopal', source: 'referral', channelPartnerId: null,
  channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null, projectId: null,
  projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: NOW, lostReason: null, notes: null,
  createdBy: newId(), createdAt: NOW, updatedAt: NOW, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
});
const SOURCE_LEAD = lead('Mrs A. Sharma (fictional)', 'LD/26-27/00061');
const OTHER_LEAD = lead('Mr B. Verma (fictional)', 'LD/26-27/00062');
const PAINT_RATE = newId();

function worksQuote(l: LeadRow, patch: Partial<QuoteDetail> = {}): QuoteDetail {
  return {
    id: newId(), docNo: 'QT/26-27/00061', version: 1, parentId: null, leadId: l.id, quoteDate: '2026-12-25', validUntil: '2099-01-24', plotAreaSqft: null,
    plotDimensions: null, facing: null, siteLocation: 'Kolar Road, Bhopal', builtUpSqft: '0.000', gstBps: 1800, discountBps: 0, terms: null, notes: null,
    status: 'posted', sentAt: NOW, outcome: null, acceptedTier: null, outcomeAt: null, outcomeNote: null, createdAt: NOW, updatedAt: NOW, createdBy: newId(),
    lead: { id: l.id, leadNo: l.leadNo, name: l.name, phone: l.phone, email: null, location: l.location, stage: 'contacted', channelPartnerId: null },
    floors: [], tiers: [], extras: [], stages: [{ name: 'On completion', bps: 10000 }],
    kind: 'works',
    lines: [
      { lineNo: 1, tradeRateId: PAINT_RATE, trade: 'painting', description: 'Plastic emulsion, 2 coats', unit: 'sqft', qty: '1450.000', ratePaise: 2_800, listRatePaise: 2_800, sac: '9954', gstBps: 1800, amountPaise: 4_060_000, listNow: null },
      { lineNo: 2, tradeRateId: null, trade: 'other', description: 'Site cleaning', unit: 'lump_sum', qty: '1.000', ratePaise: 500_000, listRatePaise: null, sac: null, gstBps: null, amountPaise: 500_000, listNow: null },
    ],
    works: { taxablePaise: 4_560_000, cgstPaise: 410_400, sgstPaise: 410_400, roundOffPaise: 0, totalPaise: 5_380_800 },
    versions: [], superseded: false, newerVersionId: null, booking: null, attachments: [], history: [], ...patch,
  } as QuoteDetail;
}

function serve(me: ReturnType<typeof user>, ...quotes: QuoteDetail[]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'sales.gst_bps', value: 1800 }])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/leads', () => HttpResponse.json([SOURCE_LEAD, OTHER_LEAD])),
    http.get('/api/trade-rates', () => HttpResponse.json([])),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get('/api/quotations/:id/changes', () => HttpResponse.json({ against: null, changes: [] })),
    ...quotes.map((q) => http.get(`/api/quotations/${q.id}`, () => HttpResponse.json(q))),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('copy a works quotation (1.3)', () => {
  it('copy opens the new draft and names the changed lines', async () => {
    const source = worksQuote(SOURCE_LEAD);
    const copy = worksQuote(OTHER_LEAD, {
      docNo: null, status: 'draft', sentAt: null,
      lines: [
        { ...source.lines![0]!, ratePaise: 3_000, listRatePaise: 3_000, amountPaise: 4_350_000 },
        source.lines![1]!,
      ],
    });
    serve(user('accountant'), source, copy);
    let sent: unknown = null;
    server.use(http.post(`/api/quotations/${source.id}/copy`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({
        ...copy,
        lines: [{ ...copy.lines![0]!, copiedRatePaise: 2_800, keptAsTyped: false }, { ...copy.lines![1]!, copiedRatePaise: null, keptAsTyped: false }],
        copiedFrom: { id: source.id, docNo: source.docNo, version: 1 },
      }, { status: 201 });
    }));
    const { container } = renderApp(`/quotations/${source.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Copy to another lead' }));
    const dialog = await screen.findByRole('dialog', { name: 'Copy to another lead' });
    // The source's own lead is not offered.
    const select = within(dialog).getByLabelText('Lead') as HTMLSelectElement;
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
    expect(within(select).queryByText(/Mrs A. Sharma/)).toBeNull();
    await userEvent.selectOptions(select, OTHER_LEAD.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(sent).toEqual({ leadId: OTHER_LEAD.id }));
    expect(await screen.findByText('Copied from QT/26-27/00061')).toBeTruthy();
    const changed = screen.getByRole('list', { name: 'Lines changed since the source' });
    expect(within(changed).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Line 1, Painting: Rate changed from ₹28 to ₹30 since the source quotation']);
    expect(screen.getByRole('heading', { name: 'Draft quotation' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('Use list rate fills the rate', async () => {
    const me = user('accountant');
    const draft = worksQuote(SOURCE_LEAD, { docNo: null, status: 'draft', sentAt: null, createdBy: me.id });
    draft.lines![0] = { ...draft.lines![0]!, listNow: { sellRatePaise: 3_000, active: true } };
    serve(me, draft);
    const { container } = renderApp(`/quotations/${draft.id}`);
    // The page says so; nothing changes until the user takes the list rate.
    expect(await screen.findByText('The list now says ₹30 (this quote ₹28)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
    const rate = (await screen.findByLabelText('Line 1 rate')) as HTMLInputElement;
    expect(rate.value).toBe('28.00');
    await userEvent.click(screen.getByRole('button', { name: 'Use list rate' }));
    fireEvent.blur(rate);
    await waitFor(() => expect((screen.getByLabelText('Line 1 rate') as HTMLInputElement).value).toBe('30.00'));
    expect(screen.queryByText('The list now says ₹30 (this quote ₹28)')).toBeNull();
    expectEachMessageOnce(container);
  });
});
