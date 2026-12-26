import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WORKS_HANDOVER_CHECKLIST } from '@aghora/shared';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 12, 3.11: Hand over the job, a works booking's completion note. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const BOOKING = crypto.randomUUID();
const HANDOVER = crypto.randomUUID();
const shorter = 'The quotation WQ-0007 v1 offers 6 months of defect repair. Say why this note gives fewer, in 5 to 300 characters.';

function serve() {
  const posts: unknown[] = [];
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get(`/api/bookings/${BOOKING}/works-handover/default`, () =>
      HttpResponse.json({ bookingId: BOOKING, bookingNo: 'BK-0042', projectId: PROJECT.id, clientName: 'Mrs A. Sharma (fictional)', months: 6, source: 'quotation', quoteNo: 'WQ-0007 v1', checklist: [...DEFAULT_WORKS_HANDOVER_CHECKLIST], handoverId: null }),
    ),
    http.post(`/api/bookings/${BOOKING}/works-handover`, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({ code: 'DLP_SHORTER_REASON', message: shorter }, { status: 422 });
    }),
    http.get(`/api/handovers/${HANDOVER}/works-note`, () =>
      HttpResponse.json({
        id: HANDOVER,
        docNo: null,
        status: 'draft',
        bookingId: BOOKING,
        bookingNo: 'BK-0042',
        company: { name: 'Aghora Buildcon', address: 'Bhopal', gstin: null },
        clientName: 'Mrs A. Sharma (fictional)',
        projectCode: PROJECT.code,
        projectName: PROJECT.name,
        siteAddress: '12 Lake Road (fictional)',
        handoverDate: '2026-12-20',
        receivedBy: 'Mrs A. Sharma (fictional)',
        checklist: DEFAULT_WORKS_HANDOVER_CHECKLIST.map((label) => ({ label, handed: true, note: null })),
        notes: null,
        dlpMonths: 0,
        dlpEndsOn: '2026-12-20',
        defectText: 'No defect repair period.',
        finalFrom: 'measured',
        lines: [{ lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', finalQty: '200.000', from: 'measured' }],
        snagsClosed: [{ docNo: 'SN-0003', location: 'Hall', description: 'Paint patch near the switchboard' }],
        clientMaterialLeft: [{ material: 'Floor tiles 600x600', unit: 'box', qty: '4.000' }],
      }),
    ),
  );
  return posts;
}

describe('Hand over the job (3.11)', () => {
  it('the works note asks for no unit', async () => {
    const posts = serve();
    const { container } = renderApp(`/bookings/${BOOKING}/works-handover`);
    expect(await screen.findByRole('heading', { name: 'Hand over the job' })).toBeTruthy();
    expect(await screen.findByText('From quotation WQ-0007 v1')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText(/Defect repair period/) as HTMLInputElement).value).toBe('6'));
    // No unit and no keys: the booking number stands for the unit.
    expect(screen.queryByLabelText('Unit')).toBeNull();
    expect(screen.queryByText(/keys/i)).toBeNull();
    expect(screen.getByText('BK-0042')).toBeTruthy();
    for (const label of DEFAULT_WORKS_HANDOVER_CHECKLIST) expect(screen.getByLabelText(label)).toBeTruthy();

    const months = screen.getByLabelText(/Defect repair period/);
    await userEvent.clear(months);
    await userEvent.type(months, '3');
    expect(await screen.findByLabelText(/Why fewer months than the quotation/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Received by/), 'Mrs A. Sharma (fictional)');
    await userEvent.type(screen.getByLabelText(/Why fewer months than the quotation/), 'Client asked for less');
    await userEvent.click(screen.getByRole('button', { name: 'Tick all' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save completion note' }));
    expect(await screen.findByText(shorter)).toBeTruthy();
    expect(posts).toHaveLength(1);
    const sent = posts[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('unit');
    expect(sent).toMatchObject({ receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 3, dlpReason: 'Client asked for less' });
    expectEachMessageOnce(container);
  });

  it('the completion note prints the job lines and no money', async () => {
    serve();
    const { container } = renderApp(`/handover/${HANDOVER}/works-note`);
    expect(await screen.findByText('Interior paint')).toBeTruthy();
    expect(screen.getByText('200 sq ft')).toBeTruthy();
    expect(screen.getByText('Quantities as measured, up to the agreed quantity of each line.')).toBeTruthy();
    expect(screen.getByText('No defect repair period.')).toBeTruthy();
    expect(screen.getByText(/Paint patch near the switchboard/)).toBeTruthy();
    expect(screen.getByText('4 box')).toBeTruthy();
    expect(screen.getByText("Client's signature")).toBeTruthy();
    expect(container.textContent).not.toMatch(/₹|rate/i);
  });
});
