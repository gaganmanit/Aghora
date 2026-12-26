import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { turnkeyBooking } from './bookingFixture';
import type { LeadDetail } from './types';

/** Pass 9, 2.2: photos and files of the plot on the lead, and on the booking it became. */
const server = setupServer();
const operator = user('manager');
const id = newId();
const now = '2026-12-23T05:00:00.000Z';
const photo = (filename: string) => ({ id: newId(), filename, mime: 'image/jpeg', size: 1200, uploadedBy: operator.id, at: now });
const base: LeadDetail = {
  id, leadNo: 'LD/26-27/00009', name: 'Mrs A. Sharma', phone: '9826012345', email: null, source: 'walk_in', location: 'Kolar Road',
  channelPartnerId: null, channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null,
  projectId: null, projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: now, lostReason: null,
  notes: null, createdBy: operator.id, createdAt: now, updatedAt: now, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
  followUps: [], activities: [], quotations: [], bookings: [], attachments: [],
};
let lead: LeadDetail;
let uploads: Record<string, string>[];
let fields: Record<string, string> = {};

beforeAll(() => server.listen());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  lead = { ...base, attachments: [photo('road-width.jpg')] };
  uploads = [];
  fields = {};
  const append = FormData.prototype.append;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, name: string, value: string | Blob, filename?: string) {
    fields[name] = typeof value === 'string' ? value : (value as File).name;
    return filename === undefined ? append.call(this, name, value as Blob) : append.call(this, name, value as Blob, filename);
  });
  server.use(
    http.get('/api/me', () => HttpResponse.json(operator)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/files/:id', () => new HttpResponse('x', { headers: { 'content-type': 'image/jpeg' } })),
    http.get(`/api/leads/${id}`, () => HttpResponse.json(lead)),
    http.post('/api/files', () => {
      uploads.push(fields);
      fields = {};
      const added = photo('setback.jpg');
      lead = { ...lead, attachments: [...(lead.attachments ?? []), added] };
      return HttpResponse.json({ ...added, docType: 'lead', docId: id }, { status: 201 });
    }),
    http.post(`/api/leads/${id}/activities`, async ({ request }) => {
      const body = (await request.json()) as { kind: string; body: string };
      lead = { ...lead, stage: 'site_visit', activities: [{ id: newId(), kind: body.kind, body: body.body, refType: null, refId: null, at: now, byName: 'manager' }] as LeadDetail['activities'] };
      return HttpResponse.json(lead, { status: 201 });
    }),
  );
});

it('the lead lists its photos and takes more', async () => {
  const { container } = renderApp(`/leads/${id}`);
  expect(await screen.findByRole('heading', { name: 'Photos and files' })).toBeTruthy();
  expect(await screen.findByRole('img', { name: 'road-width.jpg' })).toBeTruthy();
  const input = screen.getByLabelText('Add a photo or PDF');
  await userEvent.upload(input, new File(['jpeg'], 'setback.jpg', { type: 'image/jpeg' }));
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(uploads[0]).toEqual({ docType: 'lead', docId: id, file: 'setback.jpg' });
  expect(await screen.findByRole('img', { name: 'setback.jpg' })).toBeTruthy();
  expectEachMessageOnce(container);
});

it('logging a site visit offers Add photos', async () => {
  renderApp(`/leads/${id}`);
  await userEvent.click(await screen.findByRole('radio', { name: 'Site visit' }));
  await userEvent.type(screen.getByRole('textbox', { name: 'What happened' }), 'Saw the plot with the client');
  await userEvent.click(screen.getByRole('button', { name: 'Log' }));
  const add = await screen.findByText('Add photos');
  expect(add.closest('label')?.getAttribute('for')).toBe(screen.getByLabelText('Add a photo or PDF').id);
});

it('a lost lead takes no more photos', async () => {
  lead = { ...lead, stage: 'lost', lostReason: 'Budget' };
  renderApp(`/leads/${id}`);
  expect(await screen.findByRole('img', { name: 'road-width.jpg' })).toBeTruthy();
  expect(screen.queryByLabelText('Add a photo or PDF')).toBeNull();
});

it("the booking shows the site visit's photos", async () => {
  const b = turnkeyBooking({ leadAttachments: [photo('road-width.jpg'), photo('setback.jpg')] });
  server.use(http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)));
  renderApp(`/bookings/${b.id}`);
  expect(await screen.findByRole('heading', { name: 'From the site visit: 2 photos' })).toBeTruthy();
  expect(await screen.findByRole('img', { name: 'setback.jpg' })).toBeTruthy();
});
