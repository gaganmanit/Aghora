import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_HANDOVER_CHECKLIST } from '@aghora/shared';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { HandoverDetail } from './types';

// Pass 10, 4.3 (research QA2, U6): a new handover's checklist starts with nothing ticked, with
// Tick all; the papers show Filed or Missing.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function serve(role: 'owner' | 'manager' = 'manager', h?: HandoverDetail) {
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/handovers/dlp-default', () => HttpResponse.json({ months: 12, source: 'setting', agreementNo: null, minimum: null })),
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: newId(), title: 'Pressure test (fictional)', folder: 'Handover' }])),
    ...(h ? [http.get('/api/handovers/:id', () => HttpResponse.json(h))] : []),
  );
}

describe('handover checklist', () => {
  it('new handover has nothing ticked', async () => {
    serve();
    const { container } = renderApp('/handover/new');
    const first = await screen.findByRole('checkbox', { name: DEFAULT_HANDOVER_CHECKLIST[0] });
    expect((first as HTMLInputElement).checked).toBe(false);
    for (const label of DEFAULT_HANDOVER_CHECKLIST) expect((screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked).toBe(false);
    expectEachMessageOnce(container);
  });

  it('Tick all ticks every line', async () => {
    serve();
    renderApp('/handover/new');
    await userEvent.click(await screen.findByRole('button', { name: 'Tick all' }));
    await waitFor(() => {
      for (const label of DEFAULT_HANDOVER_CHECKLIST) expect((screen.getByRole('checkbox', { name: label }) as HTMLInputElement).checked).toBe(true);
    });
  });

  it('papers show filed and missing', async () => {
    const NOW = '2026-12-22T06:00:00.000Z';
    const docId = newId();
    serve('manager', {
      id: newId(), docNo: 'HC/26-27/0001', projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', siteAddress: 'Bhopal', clientName: null, clientAddress: null,
      unit: 'Main house', handoverDate: '2026-12-22', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, dlpEndsOn: '2027-12-21', notes: null, status: 'posted', issuedAt: NOW,
      createdBy: 'x', createdByName: 'Manager', createdByRole: 'manager', createdAt: NOW, updatedAt: NOW, checklist: [], company: { name: 'Aghora Buildcon', address: '', gstin: null },
      snags: { total: 0, closed: 0, pending: [] }, warranties: [], tickets: [], dlpActive: true, history: [], clientBalance: null, duesAck: null,
      papers: { signedCertificate: { documentId: docId, title: 'Signed certificate scan (fictional)', fileId: newId(), archived: false }, testRecords: null },
    } as HandoverDetail);
    const { container } = renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('Signed certificate scan (fictional)')).toBeTruthy();
    expect(screen.getByText('Missing')).toBeTruthy();
    expect(await screen.findByRole('option', { name: /Pressure test/ })).toBeTruthy();
    expectEachMessageOnce(container);
  });
});
