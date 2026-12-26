import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { HandoverDetail } from './types';

// Pass 10, 4.12: the handover page shows hires still on the site (3.2) and the agreed credit (2.2).
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const NOW = '2026-12-22T06:00:00.000Z';
const h = {
  id: newId(), docNo: null, projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', siteAddress: 'Bhopal', clientName: null, clientAddress: null,
  unit: 'Main house', handoverDate: '2026-12-20', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, dlpEndsOn: '2027-12-20', notes: null, status: 'draft', issuedAt: null,
  createdBy: 'x', createdByName: 'Manager', createdByRole: 'manager', createdAt: NOW, updatedAt: NOW, checklist: [], company: { name: 'Aghora Buildcon', address: '', gstin: null },
  snags: { total: 0, closed: 0, pending: [] }, warranties: [], tickets: [], dlpActive: false, history: [], duesAck: null, bookingChoices: [],
  papers: { signedCertificate: null, testRecords: null }, retentionHeld: [],
  clientBalance: { bookingId: newId(), bookingNo: 'BK/26-27/0001', agreedPaise: 196_460_000, extrasAgreedPaise: 0, demandedPaise: 20_060_000, receivedPaise: 20_060_000, notDemandedPaise: 176_400_000, inApprovalPaise: 0, duePaise: 0, creditsWaitingPaise: 3_540_000, creditedPaise: 0 },
  openHires: [{ id: newId(), description: 'Scaffolding (fictional)', partyName: 'Fictional Scaffold Hire', expectedOffHire: '2026-12-01', daysOver: 20 }],
} as unknown as HandoverDetail;

it('still on hire and the agreed credit show on the handover', async () => {
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/handovers/:id', () => HttpResponse.json(h)),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
  );
  const { container } = renderApp(`/handover/${h.id}`);
  const hires = await screen.findByText('Still on hire: 1');
  expect(within(hires.closest('section') ?? container).getByText('Scaffolding (fictional)')).toBeTruthy();
  expect(screen.getByText(/20 days late/)).toBeTruthy();
  expect(screen.getByText('Agreed credit taken off the last demand')).toBeTruthy();
  expect(screen.getByText('₹35,400')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Project file: every record of this site' }).getAttribute('href')).toBe(`/projects/${PROJECT.id}/file`);
  expectEachMessageOnce(container);
});
