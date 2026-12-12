import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';

const server = setupServer();
const quote = sampleQuotation();
const base = quote.tiers.find(t => t.tier === 'smart')!.taxablePaise;
const negotiation = {
  basis: 'basis', editable: true, stale: false, revision: 3,
  savedAt: '2026-12-12T10:00:00.000Z', savedBy: 'owner user', history: [],
  draft: {
    tier: 'smart', details: { clientAddress: '12 Lake Road', site: 'Negotiated project site', date: '' },
    segments: [{ title: 'Scope', text: 'Build as agreed.' }],
    items: [
      { kind: 'upgrade', description: 'Imported tiles', qty: '100', unit: 'sq ft', ratePaise: 15000, allowancePaise: 6500 },
      { kind: 'service', description: 'Landscape design', qty: '1', unit: 'job', ratePaise: 200000, allowancePaise: 0 },
      { kind: 'credit', description: 'Omitted fitting', qty: '2', unit: 'no', ratePaise: 25000, allowancePaise: 0 },
    ],
  },
};
const noNegotiation = { ...negotiation, revision: 0, draft: null };
let posted: Record<string, unknown>[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(quote)),
    http.get(`/api/leads/${quote.leadId}`, () => HttpResponse.json({ ...quote.lead, followUps: [], activities: [], quotations: [], bookings: [] })),
    http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json(negotiation)),
    http.post(`/api/leads/${quote.leadId}/convert`, async ({ request }) => {
      posted.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ message: 'Stop after request verification' }, { status: 400 });
    }),
  );
});

async function openConversion() {
  renderApp(`/quotations/${quote.id}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
  const value = await screen.findByLabelText(/Contract value \(before GST\)/);
  return { value, dialog: screen.getByRole('dialog') };
}

describe('Negotiated agreement booking', () => {
  it('uses the upgrade difference, services and credits in the fixed price and submits the saved revision', async () => {
    const { value, dialog } = await openConversion();
    expect(value).toHaveProperty('value', ((base + 100 * (15000 - 6500) + 200000 - 2 * 25000) / 100).toFixed(2));
    expect(value).toHaveProperty('readOnly', true);
    expect(within(dialog).queryByLabelText('Construction agreement signed')).toBeNull();
    expect(within(dialog).getByLabelText(/Site address/)).toHaveProperty('value', 'Negotiated project site');
    expect(within(dialog).getByLabelText('Address')).toHaveProperty('value', '12 Lake Road');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ agreementRevision: 3, agreementValuePaise: base + 1000000, agreementDate: null });
  });

  it.each([
    { ...negotiation, stale: true },
    { ...negotiation, draft: { ...negotiation.draft, tier: 'premium' } },
  ])('requires review of an outdated or differently selected package', async state => {
    server.use(http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json(state)));
    const { dialog } = await openConversion();
    expect(within(dialog).getByRole('button', { name: 'Create booking' })).toHaveProperty('disabled', true);
    expect(within(dialog).getByRole('link', { name: 'Review agreement' }).getAttribute('href')).toBe(`/quotations/${quote.id}/agreement`);
    expect(posted).toHaveLength(0);
  });

  it('waits for an agreement check and provides retry if it fails', async () => {
    server.use(http.get(`/api/quotations/${quote.id}/agreement`, async () => {
      await delay(150);
      return HttpResponse.json({ code: 'CHECK_FAILED', message: 'Agreement could not be loaded' }, { status: 503 });
    }));
    renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    expect(screen.queryByRole('button', { name: 'Create booking' })).toBeNull();
    expect(await screen.findByText('Agreement could not be loaded')).toBeTruthy();
    server.use(http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json(negotiation)));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText(/Contract value \(before GST\)/)).toHaveProperty('readOnly', true);
    expect(posted).toHaveLength(0);
  });

  it('preserves an editable quote value and always starts unsigned without a negotiated agreement', async () => {
    server.use(http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json(noNegotiation)));
    const { value, dialog } = await openConversion();
    expect(value).toHaveProperty('readOnly', false);
    expect(value).toHaveProperty('value', (base / 100).toFixed(2));
    expect(within(dialog).queryByLabelText('Construction agreement signed')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).not.toHaveProperty('agreementRevision');
    expect(posted[0]).toMatchObject({agreementDate:null});
  });

  it('blocks conversion when the fresh check fails even if an older agreement is cached', async () => {
    const { dialog } = await openConversion();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    server.use(http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'Agreement check unavailable' }, { status: 503 })));
    await userEvent.click(screen.getByRole('button', { name: 'Convert to booking' }));
    expect(await screen.findByText('Agreement check unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create booking' })).toBeNull();
    expect(posted).toHaveLength(0);
  });
});
