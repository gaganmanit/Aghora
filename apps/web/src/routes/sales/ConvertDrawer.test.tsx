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

describe('Interrupted quotation conversion', () => {
  const active = { id: '00000000-0000-4000-8000-000000000091', bookingNo: 'BK/26-27/0091', stage: 'pre_booking' };
  it.each(['connection', 'ALREADY_BOOKED', 'upstream'])('checks the exact quotation after %s and never replays a successful booking', async kind => {
    const { dialog } = await openConversion();
    server.use(
      http.post('/api/leads/' + quote.leadId + '/convert', async ({ request }) => {
        posted.push(await request.json() as Record<string, unknown>);
        if (kind === 'connection') return HttpResponse.error();
        if (kind === 'upstream') return new HttpResponse(null, { status: 502 });
        return HttpResponse.json({ code: 'ALREADY_BOOKED', message: 'Already booked' }, { status: 409 });
      }),
      http.get('/api/quotations/' + quote.id, () => HttpResponse.json({ ...quote, booking: active })),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    const link = await within(dialog).findByRole('link', { name: 'Open booking ' + active.bookingNo });
    expect(link.getAttribute('href')).toBe('/bookings/' + active.id);
    expect(within(dialog).queryByRole('button', { name: 'Create booking' })).toBeNull();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ quotationId: quote.id, agreementDate: null });
  });

  it.each([
    ['withdrawn', { status: 'cancelled' }, 'This quotation was withdrawn.'],
    ['lost', { lead: { ...quote.lead, stage: 'lost' } }, 'This lead was marked lost.'],
    ['superseded', { superseded: true }, 'A newer quotation replaced this version.'],
    ['tier changed', { acceptedTier: 'premium' }, 'The accepted package has changed.'],
  ] as const)('keeps entries but prevents a retry after the latest lookup shows %s', async (_, changes, reason) => {
    const { dialog } = await openConversion();
    server.use(
      http.post('/api/leads/' + quote.leadId + '/convert', async ({ request }) => {
        posted.push(await request.json() as Record<string, unknown>);
        return new HttpResponse(null, { status: 408 });
      }),
      http.get('/api/quotations/' + quote.id, () => HttpResponse.json({ ...quote, ...changes })),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    await within(dialog).findByText(reason);
    expect(within(dialog).queryByRole('button', { name: 'Create booking' })).toBeNull();
    expect(within(dialog).getByLabelText(/Site address/)).toHaveProperty('value', 'Negotiated project site');
    expect(posted).toHaveLength(1);
  });

  it('keeps entered work when the check fails, ignores a cancelled booking and requires an explicit retry', async () => {
    const { dialog } = await openConversion();
    const code = within(dialog).getByLabelText(/Project code/);
    await userEvent.clear(code);
    await userEvent.type(code, 'NEW-625');
    server.use(
      http.post('/api/leads/' + quote.leadId + '/convert', async ({ request }) => {
        posted.push(await request.json() as Record<string, unknown>);
        return HttpResponse.error();
      }),
      http.get('/api/quotations/' + quote.id, () => new HttpResponse(null, { status: 503 })),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    const retry = await within(dialog).findByRole('button', { name: 'Check booking again' });
    expect(within(dialog).queryByRole('button', { name: 'Create booking' })).toBeNull();
    server.use(http.get('/api/quotations/' + quote.id, () => HttpResponse.json({ ...quote, booking: { ...active, stage: 'cancelled' } })));
    await userEvent.click(retry);
    expect(await within(dialog).findByRole('button', { name: 'Create booking' })).toHaveProperty('disabled', false);
    expect(within(dialog).queryByRole('link', { name: /Open booking/ })).toBeNull();
    expect(code).toHaveProperty('value', 'NEW-625');
    expect(posted).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({ project: { code: 'NEW-625' } });
  });
});

const approvedContact = { name: 'Fictional Approved Buyer', phone: '9811111111', email: null, location: 'Approved client location' };
const currentContact = { name: 'Fictional Current Contact', phone: '9822222222', email: 'current@example.com', location: 'Current CRM location' };
function contactQuote(patch: Partial<typeof quote> = {}) {
  return sampleQuotation({ ...quote, lead: { ...quote.lead, ...currentContact }, siteLocation: null,
    documentContacts: { client: approvedContact, company: { companyName: 'Aghora Buildcon', companyAddress: 'Fictional office', companyGstin: null } }, ...patch });
}
function contactHandlers(current = contactQuote(), agreement: object = noNegotiation) {
  server.use(http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(current)),
    http.get(`/api/leads/${quote.leadId}`, () => HttpResponse.json({ ...current.lead, followUps: [], activities: [], quotations: [], bookings: [] })),
    http.get(`/api/quotations/${quote.id}/agreement`, () => HttpResponse.json(agreement)));
}

describe('Approved customer suggestions for conversion', () => {
  it('uses the exact issued contact for acceptance and initial client/project fields while distinguishing current CRM details', async () => {
    contactHandlers(); const { dialog } = await openConversion(), d = within(dialog);
    expect(d.getByText(/accepted by Fictional Approved Buyer/)).toBeTruthy();
    expect(d.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', approvedContact.name);
    expect(d.getByLabelText('Phone')).toHaveProperty('value', approvedContact.phone);
    expect(d.getByLabelText('Address')).toHaveProperty('value', approvedContact.location);
    expect(d.getByLabelText(/Project code/)).toHaveProperty('value', 'TK-BUYER');
    expect(d.getByLabelText(/Project name/)).toHaveProperty('value', 'Buyer Residence');
    expect(d.getByLabelText(/Site address/)).toHaveProperty('value', approvedContact.location);
    expect(d.getByText('Approved quotation contacts')).toBeTruthy();
    expect(d.getByText(/Fictional Current Contact/)).toBeTruthy();
    await userEvent.click(d.getByRole('button', { name: 'Create booking' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ quotationId: quote.id, client: { name: approvedContact.name, phone: approvedContact.phone, address: approvedContact.location },
      project: { code: 'TK-BUYER', name: 'Buyer Residence', siteAddress: approvedContact.location }, agreementDate: null });
  });

  it('preserves a captured null location without falling back to a later CRM address', async () => {
    const current = contactQuote(); current.documentContacts!.client = { ...approvedContact, location: null };
    contactHandlers(current); const { dialog } = await openConversion(), d = within(dialog);
    expect(d.getByLabelText('Address')).toHaveProperty('value', '');
    expect(d.getByLabelText(/Site address/)).toHaveProperty('value', '');
    expect(d.getByLabelText('Phone')).toHaveProperty('value', approvedContact.phone);
    expect(d.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', approvedContact.name);
  });

  it('keeps explicitly negotiated client and site addresses and all quoted payment amounts', async () => {
    contactHandlers(contactQuote(), negotiation); const { dialog, value } = await openConversion(), d = within(dialog);
    expect(d.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', approvedContact.name);
    expect(d.getByLabelText('Address')).toHaveProperty('value', '12 Lake Road');
    expect(d.getByLabelText(/Site address/)).toHaveProperty('value', 'Negotiated project site');
    expect(value).toHaveProperty('value', ((base + 1000000) / 100).toFixed(2));
    await userEvent.click(d.getByRole('button', { name: 'Create booking' }));await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ agreementRevision: 3, agreementValuePaise: base + 1000000, client: { name: approvedContact.name, address: '12 Lake Road' }, project: { siteAddress: 'Negotiated project site' } });
  });

  it('retains deliberate name, phone, project and site edits through an interrupted submission and explicit booking lookup', async () => {
    contactHandlers(); const { dialog } = await openConversion(), d = within(dialog);
    for (const [label, value] of [['Name as on the agreement', 'Fictional reviewed booking name'], ['Phone', '9833333333'], ['Project code', 'REVIEWED-BOOKING'], ['Project name', 'Reviewed residence'], ['Site address', 'Reviewed site']]) {
      const input = d.getByLabelText(new RegExp(label!));await userEvent.clear(input);await userEvent.type(input, value!);
    }
    server.use(http.post(`/api/leads/${quote.leadId}/convert`, async ({ request }) => { posted.push(await request.json() as Record<string, unknown>);return new HttpResponse(null, { status: 503 }); }),
      http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(contactQuote({ lead: { ...quote.lead, name: 'Another current CRM contact' } }))));
    await userEvent.click(d.getByRole('button', { name: 'Create booking' }));await d.findByText('No active booking found');
    expect(d.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', 'Fictional reviewed booking name');
    expect(d.getByLabelText('Phone')).toHaveProperty('value', '9833333333');expect(d.getByLabelText(/Project code/)).toHaveProperty('value', 'REVIEWED-BOOKING');
    expect(d.getByLabelText(/Project name/)).toHaveProperty('value', 'Reviewed residence');expect(d.getByLabelText(/Site address/)).toHaveProperty('value', 'Reviewed site');
    expect(d.getByText(/accepted by Fictional Approved Buyer/)).toBeTruthy();expect(posted).toHaveLength(1);
  });

  it('preserves deliberate existing-client selection instead of replacing it with a contact suggestion', async () => {
    const partyId = '00000000-0000-4000-8000-000000000099';contactHandlers();server.use(http.get('/api/parties', () => HttpResponse.json([{ id: partyId, type: 'client', active: true, name: 'Fictional existing accounting client' }])));
    const { dialog } = await openConversion(), d = within(dialog);
    await userEvent.click(d.getByRole('tab', { name: 'Existing client' }));await userEvent.selectOptions(d.getByRole('combobox', { name: 'Client' }), partyId);
    await userEvent.click(d.getByRole('button', { name: 'Create booking' }));await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ client: { partyId }, project: { code: 'TK-BUYER' }, agreementDate: null });expect(d.getByText(/accepted by Fictional Approved Buyer/)).toBeTruthy();
  });

  it('keeps rebooking in existing-client mode with an empty project code and approved customer description', async () => {
    contactHandlers(contactQuote({ booking: { id: '00000000-0000-4000-8000-000000000098', bookingNo: 'FIC-CANCELLED', stage: 'cancelled' } }));
    const { dialog } = await openConversion(), d = within(dialog);
    expect(d.getByRole('tab', { name: 'Existing client' }).getAttribute('aria-selected')).toBe('true');
    expect(d.getByLabelText(/Project code/)).toHaveProperty('value', '');expect(d.getByLabelText(/Project name/)).toHaveProperty('value', 'Buyer Residence');
    expect(d.getByText('New pre-booking')).toBeTruthy();expect(d.getByText(/accepted by Fictional Approved Buyer/)).toBeTruthy();expect(posted).toHaveLength(0);
  });

  it('keeps legacy no-snapshot suggestions from the current lead without asserting historic contacts', async () => {
    contactHandlers(contactQuote({ documentContacts: null })); const { dialog } = await openConversion(), d = within(dialog);
    expect(d.getByLabelText(/Name as on the agreement/)).toHaveProperty('value', currentContact.name);
    expect(d.getByLabelText('Phone')).toHaveProperty('value', currentContact.phone);expect(d.getByLabelText('Address')).toHaveProperty('value', currentContact.location);
    expect(d.getByLabelText(/Site address/)).toHaveProperty('value', currentContact.location);
    expect(d.getByText(/accepted by Fictional Current Contact/)).toBeTruthy();expect(d.queryByText('Approved quotation contacts')).toBeNull();
  });
});
