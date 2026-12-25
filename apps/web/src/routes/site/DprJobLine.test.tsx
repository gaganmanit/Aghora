import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

/** Pass 12, 1.7: a daily report's work row picked from the job's lines. Fictional names. */
const today = todayIst();
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const PAINT = newId();
const context = {
  projectId: PROJECT.id,
  date: today,
  existing: null,
  direct: [],
  received: [],
  issued: [],
  issuedByContractor: [],
  openHindrances: [],
  woItems: [],
  previous: null,
  jobLines: [
    { id: PAINT, bookingNo: 'BK/26-27/00012', lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', unitLabel: 'sq ft' },
    { id: newId(), bookingNo: 'BK/26-27/00012', lineNo: 2, trade: 'flooring_tiling', description: 'Vitrified tiles, laying only', unit: 'sqft', unitLabel: 'sq ft' },
  ],
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get(`/api/projects/${PROJECT.id}/dpr-context/:date`, () => HttpResponse.json(context)),
    http.get('/api/contractors', () => HttpResponse.json([])),
    http.get('/api/norms', () => HttpResponse.json([])),
  );
});

describe("a daily report row from the job's lines (Pass 12, 1.7)", () => {
  it("Pick from the job's lines fills the row", async () => {
    vi.stubGlobal('innerWidth', 390);
    let sent: Record<string, any> | null = null;
    server.use(
      http.post('/api/dpr', async ({ request }) => {
        sent = (await request.json()) as Record<string, any>;
        return HttpResponse.json({ code: 'VALIDATION', message: 'Stop here' }, { status: 422 });
      }),
    );
    const { container } = renderApp(`/dpr/new?projectId=${PROJECT.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Add work done' }));
    const pick = screen.getByLabelText("Pick from the job's lines") as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Not on a job line', 'Line 1 · Painting: Interior paint (sq ft)', 'Line 2 · Flooring and tiling: Vitrified tiles, laying only (sq ft)']);
    await userEvent.selectOptions(pick, PAINT);
    expect((screen.getByLabelText('What was done') as HTMLInputElement).value).toBe('Painting: Interior paint');
    const unit = screen.getByLabelText('Unit') as HTMLInputElement;
    expect(unit.value).toBe('sq ft');
    expect(unit.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Quantity'), '300');
    // A rough figure: the row says it is not the measurement.
    expect(screen.getByText('A rough figure for the Job screen. Only a measurement is billed.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.work).toEqual([expect.objectContaining({ activity: 'Painting: Interior paint', qty: '300', uom: 'sq ft', jobLineId: PAINT })]);
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });
});
