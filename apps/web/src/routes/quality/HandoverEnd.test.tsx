import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import type { HandoverDetail } from './types';

// Pass 10, 4.5 (research QA3): the end of the defect repair period on the handover page.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const NOW = '2026-12-22T06:00:00.000Z';
const plus = (days: number) => new Date(Date.parse(`${todayIst()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const handover = (over: Partial<HandoverDetail> = {}) =>
  ({
    id: newId(), docNo: 'HC/26-27/0001', projectId: PROJECT.id, projectCode: 'P001', projectName: 'Shivaji Nagar Villa', siteAddress: 'Bhopal', clientName: null, clientAddress: null,
    unit: 'Main house', handoverDate: '2026-01-01', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, dlpEndsOn: plus(10), notes: null, status: 'posted', issuedAt: NOW,
    createdBy: 'x', createdByName: 'Manager', createdByRole: 'manager', createdAt: NOW, updatedAt: NOW, checklist: [], company: { name: 'Aghora Buildcon', address: '', gstin: null },
    snags: { total: 0, closed: 0, pending: [] }, warranties: [], tickets: [], dlpActive: true, history: [], clientBalance: null, duesAck: null,
    papers: { signedCertificate: null, testRecords: null }, retentionHeld: [{ partyId: newId(), partyName: 'Verma Constructions (fictional)', heldPaise: 5_000_000, dueOn: null }],
    ...over,
  }) as HandoverDetail;

function serve(role: 'manager' | 'supervisor', h: HandoverDetail) {
  const posts: unknown[] = [];
  let current = h;
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/handovers/:id', () => HttpResponse.json(current)),
    http.get('/api/dms/documents', () => HttpResponse.json([])),
    http.post('/api/handovers/:id/end-inspection', async ({ request }) => {
      const body = (await request.json()) as { inspectedOn: string; note: string };
      posts.push(body);
      current = { ...h, dlpEndInspectedOn: body.inspectedOn, dlpEndNote: body.note };
      return HttpResponse.json(current);
    }),
  );
  return posts;
}

describe('end of the defect repair period', () => {
  it('the office records the end inspection and sees retention held', async () => {
    const h = handover();
    const posts = serve('manager', h);
    const { container } = renderApp(`/handover/${h.id}`);
    expect(await screen.findByText('End of the defect repair period')).toBeTruthy();
    expect(screen.getByText('Verma Constructions (fictional)')).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/What was found/), 'Nothing open (fictional)');
    await userEvent.click(screen.getByRole('button', { name: 'Record end inspection' }));
    await waitFor(() => expect(posts).toEqual([{ inspectedOn: todayIst(), note: 'Nothing open (fictional)' }]));
    expect(await screen.findByText(/Inspected with the client on/)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a supervisor sees no retention', async () => {
    serve('supervisor', handover({ retentionHeld: undefined }));
    renderApp(`/handover/${newId()}`);
    expect(await screen.findByText('End of the defect repair period')).toBeTruthy();
    expect(screen.queryByText('Retention still held on this site')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record end inspection' })).toBeNull();
  });
});
