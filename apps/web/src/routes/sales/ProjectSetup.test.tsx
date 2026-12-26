import type { ProjectSetup } from '@aghora/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import { sampleQuotation } from './pdf/quotationPdf.fixture';

/** Pass 11, 2.4: converting a quotation ends on the new project's setup list. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const quote = sampleQuotation();
const booking = turnkeyBooking({ quotationId: quote.id });
const SETUP: ProjectSetup = {
  done: 1,
  total: 5,
  steps: [
    { key: 'supervisor', label: 'Assign a site supervisor', done: true, detail: 'Site supervisor: Ramesh (fictional)', link: '/users', money: false },
    { key: 'location', label: "Set the site's location", done: false, detail: 'Set it at the site, from a phone', link: '/masters', money: false },
    { key: 'budget', label: 'Set the budget', done: false, detail: null, link: '/analytics', money: true },
    { key: 'signed_agreement', label: 'File the signed agreement', done: false, detail: null, link: `/bookings/${booking.id}`, money: true },
    { key: 'site_float', label: 'Give the site its first cash', done: false, detail: null, link: '/site-cash', money: true },
  ],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/channel-partners', () => HttpResponse.json([])),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/quotations/:id/changes', () => HttpResponse.json({ against: null, changes: [] })),
    http.get(`/api/quotations/${quote.id}`, () => HttpResponse.json(quote)),
    http.get(`/api/leads/${quote.leadId}`, () => HttpResponse.json({ ...quote.lead, followUps: [], activities: [], quotations: [], bookings: [] })),
    // The agreement is fetched again after the booking is made (the drawer must not lose its result).
    http.get(`/api/quotations/${quote.id}/agreement`, async () => (await delay(30), HttpResponse.json({ basis: 'basis', editable: true, stale: false, revision: 0, draft: null, savedAt: null, savedBy: null, history: [] }))),
    http.post(`/api/leads/${quote.leadId}/convert`, () => HttpResponse.json(booking, { status: 201 })),
    http.get(`/api/projects/${booking.projectId}/setup`, () => HttpResponse.json(SETUP)),
  );
});

describe('the setup list after conversion', () => {
  it('convert ends on the list', async () => {
    const { container } = renderApp(`/quotations/${quote.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Convert to booking' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Create booking' }));
    const list = await within(screen.getByRole('dialog')).findByRole('list', { name: 'Project setup' });
    expect(within(screen.getByRole('dialog')).getByText('Set up: 1 of 5')).toBeTruthy();
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('Assign a site supervisor'),
      expect.stringContaining("Set the site's location"),
      expect.stringContaining('Set the budget'),
      expect.stringContaining('File the signed agreement'),
      expect.stringContaining('Give the site its first cash'),
    ]);
    expect(within(items[0]!).getByText('Done')).toBeTruthy();
    expect(within(items[2]!).getByRole('link', { name: 'Set the budget' }).getAttribute('href')).toBe('/analytics');
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: `Open booking ${booking.bookingNo}` }).getAttribute('href')).toBe(`/bookings/${booking.id}`);
    expectEachMessageOnce(container);
  });
});
