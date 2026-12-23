import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { FollowUp, LeadDetail } from './types';

/** Pass 9, 2.1: WhatsApp beside Call on the lead and on each follow-up; opening it is logged. */
const server = setupServer();
const operator = user('accountant');
const id = newId();
const now = '2026-12-23T05:00:00.000Z';
const lead: LeadDetail = {
  id, leadNo: 'LD/26-27/00009', name: 'Mrs A. Sharma', phone: '9826012345', email: null, source: 'walk_in', location: 'Kolar Road',
  channelPartnerId: null, channelPartnerName: null, path: 'turnkey', plotAreaSqft: null, plotDimensions: null, budgetPaise: null, tierInterest: null,
  projectId: null, projectCode: null, projectName: null, assignedTo: null, assignedName: null, stage: 'contacted', stageChangedAt: now, lostReason: null,
  notes: null, createdBy: operator.id, createdAt: now, updatedAt: now, nextFollowUp: null, openFollowUps: 0, lastActivityAt: null, quoteCount: 0,
  followUps: [], activities: [], quotations: [], bookings: [], attachments: [],
} as LeadDetail;
const followUp: FollowUp = {
  id: newId(), leadId: id, leadNo: lead.leadNo, leadName: lead.name, phone: lead.phone, stage: 'contacted', dueDate: '2020-01-01',
  purpose: 'Call about the quotation', assignedTo: null, assignedName: null, status: 'open', outcome: null, doneAt: null, overdue: true,
};
let logged: unknown[];

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  logged = [];
  server.use(
    http.get('/api/me', () => HttpResponse.json(operator)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/projects', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/sales/summary', () => HttpResponse.json({ leads: { open: 1, byStage: {} }, followUps: { overdue: 1, dueToday: 0 }, quotes: { sentOpen: 0, sentOpenValuePaise: 0, awaitingApproval: 0, quotesExpiringIn7Days: 0 }, conversionBps: 0 })),
    http.get(`/api/leads/${id}`, () => HttpResponse.json(lead)),
    http.get('/api/follow-ups', () => HttpResponse.json([followUp])),
    http.post(`/api/leads/${id}/activities`, async ({ request }) => {
      logged.push(await request.json());
      return HttpResponse.json(lead, { status: 201 });
    }),
  );
});

it('the lead page opens WhatsApp beside Call and logs it', async () => {
  renderApp(`/leads/${id}`);
  const link = await screen.findByRole('link', { name: 'WhatsApp' });
  expect(link.getAttribute('href')).toBe('https://wa.me/919826012345?text=');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(screen.getByRole('link', { name: 'Call' })).toBeTruthy();
  await userEvent.click(link);
  await waitFor(() => expect(logged).toEqual([{ kind: 'whatsapp', body: 'Opened WhatsApp' }]));
});

it('each follow-up has WhatsApp beside Call', async () => {
  renderApp('/leads/follow-ups');
  const table = await screen.findByRole('table', { name: 'Follow-ups' });
  const link = await within(table).findByRole('link', { name: `WhatsApp ${lead.name}` });
  expect(link.getAttribute('href')).toBe('https://wa.me/919826012345?text=');
  await userEvent.click(link);
  await waitFor(() => expect(logged).toEqual([{ kind: 'whatsapp', body: 'Opened WhatsApp' }]));
});
