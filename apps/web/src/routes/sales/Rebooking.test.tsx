import { render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { makeRouter } from '../../router';
import { testQueryClient } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';
import type { LeadDetail, QuoteDetail } from './types';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function records() {
  const q = sampleQuotation({
    booking: { id: newId(), bookingNo: 'BK/26-27/001', stage: 'cancelled' },
  });
  q.lead.stage = 'won';
  const lead: LeadDetail = {
    ...q.lead, path: 'turnkey', source: 'walk_in', channelPartnerName: null,
    plotAreaSqft: q.plotAreaSqft, plotDimensions: q.plotDimensions, budgetPaise: null, tierInterest: 'smart',
    projectId: null, projectCode: null, projectName: null, assignedTo: null, assignedName: null,
    stageChangedAt: q.createdAt, lostReason: null, notes: null, createdBy: q.createdBy, createdAt: q.createdAt,
    updatedAt: q.createdAt, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null,
    quoteCount: 1, followUps: [], activities: [],
    quotations: [{ ...q, tiers: { essential: q.tiers[0]!.totalPaise, smart: q.tiers[1]!.totalPaise, premium: q.tiers[2]!.totalPaise } }],
    bookings: [{ ...q.booking!, kind: 'turnkey', agreementValuePaise: q.tiers[1]!.taxablePaise, bookingDate: q.quoteDate }],
  };
  return { q, lead };
}

function serve(q: QuoteDetail, lead: LeadDetail) {
  server.use(
    http.get('/api/quotations/' + q.id, () => HttpResponse.json(q)),
    http.get('/api/leads/' + lead.id, () => HttpResponse.json(lead)),
  );
}

async function open(route: 'quotation' | 'lead', q: QuoteDetail, lead: LeadDetail) {
  const qc = testQueryClient();
  const path = route === 'quotation' ? '/quotations/' + q.id : '/leads/' + lead.id;
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByRole('heading', { name: route === 'quotation' ? `Quotation ${q.docNo} v${q.version}` : lead.name });
  await waitFor(() => expect(qc.isFetching()).toBe(0));
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/sales/people', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/quotations/:id/agreement', () => HttpResponse.json({ basis: 'retained', revision: 0, draft: null, stale: false, history: [], editable: false, savedAt: null, savedBy: null })),
  );
});

it.each(['quotation', 'lead'] as const)('opens a replacement booking from the %s after the old booking was cancelled', async (route) => {
  const { q, lead } = records();
  serve(q, lead);
  await open(route, q, lead);
  const convert = await screen.findByRole('button', { name: 'Convert to booking' });
  await waitFor(() => expect(convert).toHaveProperty('disabled', false));
  if (route === 'quotation') {
    expect(screen.getByText('Cancelled booking', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: q.booking!.bookingNo })).toHaveProperty('href', expect.stringContaining('/bookings/' + q.booking!.id));
    expect(screen.queryByText(/Booked as/)).toBeNull();
  }
  await userEvent.click(convert);
  expect(await screen.findByRole('dialog', { name: 'Convert to a booking' })).toBeTruthy();
});

const blocked = ['withdrawn quote', 'lost lead', 'superseded quote', 'declined quote', 'missing acceptance', 'active booking', 'another active booking'] as const;
it.each((['quotation', 'lead'] as const).flatMap((route) => blocked.map((reason) => [route, reason] as const)))
  ('does not offer conversion on the %s for %s', async (route, reason) => {
    const { q, lead } = records();
    if (reason === 'withdrawn quote') q.status = 'cancelled';
    if (reason === 'lost lead') lead.stage = q.lead.stage = 'lost';
    if (reason === 'superseded quote') q.superseded = true;
    if (reason === 'declined quote') q.outcome = 'declined';
    if (reason === 'missing acceptance') { q.acceptedTier = null; q.outcome = null; }
    if (reason === 'active booking') q.booking!.stage = lead.bookings[0]!.stage = 'pre_booking';
    if (reason === 'another active booking') lead.bookings.push({ ...lead.bookings[0]!, id: newId(), bookingNo: 'BK/26-27/002', stage: 'booked' });
    lead.quotations[0] = { ...lead.quotations[0]!, status: q.status, outcome: q.outcome, acceptedTier: q.acceptedTier };
    serve(q, lead);
    await open(route, q, lead);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Convert to booking' })).toBeNull());
  });

it('does not let a fresh lost-lead response reopen a conversion from an older quotation view', async () => {
  const { q, lead } = records();
  lead.stage = 'lost';
  serve(q, lead);
  await open('quotation', q, lead);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Convert to booking' })).toBeNull());
});

it('recovers on the lead and keeps the booking link after the operator closes the drawer', async () => {
  const { q, lead } = records();
  const booked = { ...lead.bookings[0]!, id: newId(), bookingNo: 'BK/26-27/003', stage: 'pre_booking' as const };
  q.booking = null;
  lead.bookings = [];
  let posts = 0;
  server.use(http.post('/api/leads/' + lead.id + '/convert', () => {
    posts++;
    q.booking = booked;
    lead.bookings = [booked];
    return HttpResponse.error();
  }));
  serve(q, lead);
  await open('lead', q, lead);
  await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Create booking' }));
  expect(await screen.findByRole('link', { name: 'Open booking ' + booked.bookingNo })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText(booked.bookingNo)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Convert to booking' })).toBeNull();
  expect(posts).toBe(1);
});
