import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { previousQuarter } from './ReraQuarter';
import type { JvDetail } from './types';

// Pass 9, 2.7: the RERA quarterly list of units booked, with CSV and print.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const projectId = newId();
const jvId = newId();
const parcel = {
  id: jvId, code: 'JV-RERA', name: 'Fictional RERA parcel', village: 'Kolar', tehsil: null, district: 'Bhopal', khasraNos: 'FICTIONAL',
  areaSqft: '20000', shareModel: 'area', ownerShareBps: 4000, depositPaise: 0, advancePaise: 0, agreementDate: null, status: 'active',
  projectId, projectCode: 'GV-Q', projectName: 'Green Valley Phase Q (fictional)', notes: null, createdBy: newId(), createdAt: '2026-12-12T10:00:00Z', updatedAt: '2026-12-12T10:00:00Z',
  landowners: [], tranches: [], approvals: [], landownerAreaSqft: 0, targetAreaSqft: 0, totalSaleableSqft: 0,
} as unknown as JvDetail;
const NOTE = "Units by type for the project's page on the RERA website. Landowners' units are left out; a booking cancelled by the quarter's end is not booked. MP RERA to confirm the form and due date.";
const asked: string[] = [];
const reply = (quarter: string) => ({
  projectCode: 'GV-Q', projectName: 'Green Valley Phase Q (fictional)', reraNo: 'P-BPL-26-1234', quarter,
  from: quarter === '2026-Q3' ? '2026-10-01' : '2026-07-01', to: quarter === '2026-Q3' ? '2026-12-31' : '2026-09-30',
  rows: [
    { unitType: '2 BHK', total: 10, booked: 2, bookedInQuarter: 2, available: 8 },
    { unitType: '3 BHK', total: 2, booked: 1, bookedInQuarter: 0, available: 1 },
  ],
  totals: { total: 12, booked: 3, bookedInQuarter: 2, available: 9 },
  note: NOTE,
});

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  asked.length = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get(`/api/jv/${jvId}`, () => HttpResponse.json(parcel)),
    http.get(`/api/projects/${projectId}/rera-account`, () => HttpResponse.json({ code: 'NOT_A_DEVELOPMENT_PROJECT', message: 'Only a development project has a RERA account.' }, { status: 404 })),
    http.get(`/api/projects/${projectId}/rera-quarter`, ({ request }) => {
      const q = new URL(request.url).searchParams.get('quarter')!;
      asked.push(q);
      return HttpResponse.json(reply(q));
    }),
  );
});

it('the quarter before the current one is shown first', () => {
  expect(previousQuarter('2026-12-23')).toBe('2026-Q2');
  expect(previousQuarter('2027-02-10')).toBe('2026-Q3');
  expect(previousQuarter('2026-05-01')).toBe('2025-Q4');
});

it('lists units by type for a chosen quarter, downloads a CSV and links to the print', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T05:00:00Z') });
  const created: Blob[] = [];
  const createObjectURL = vi.fn((b: Blob) => { created.push(b); return 'blob:rera'; });
  Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    const { container } = renderApp(`/jv/${jvId}`);
    const card = await screen.findByRole('region', { name: 'RERA quarterly list' });
    const table = await within(card).findByRole('table', { name: 'Units booked by type' });
    expect(asked).toEqual(['2026-Q3']);
    const two = within(table).getByRole('row', { name: /2 BHK/ });
    expect(within(two).getAllByRole('cell').map((c) => c.textContent)).toEqual(['2 BHK', '10', '2', '2', '8']);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Print' }).getAttribute('href')).toBe(`/projects/${projectId}/rera-quarter?quarter=2026-Q3`);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(clicks).toHaveBeenCalledTimes(1);
    const csv = await created[0]!.text();
    expect(csv.split('\r\n')).toEqual(['Unit type,Total,Booked at quarter end,Booked in the quarter,Available', '2 BHK,10,2,2,8', '3 BHK,2,1,0,1', 'Total,12,3,2,9']);
    await userEvent.selectOptions(screen.getByLabelText('Quarter'), '2026-Q2');
    await waitFor(() => expect(asked).toEqual(['2026-Q3', '2026-Q2']));
    expectEachMessageOnce(container);
  } finally {
    clicks.mockRestore();
    vi.useRealTimers();
  }
});

it('a turnkey project shows nothing', async () => {
  server.use(http.get(`/api/projects/${projectId}/rera-quarter`, () => HttpResponse.json({ code: 'NOT_A_DEVELOPMENT_PROJECT', message: 'Only a development project has a RERA account.' }, { status: 404 })));
  renderApp(`/jv/${jvId}`);
  expect(await screen.findByText('Fictional RERA parcel')).toBeTruthy();
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole('region', { name: 'RERA quarterly list' })).toBeNull();
});

it('the print page shows the quarter on A4', async () => {
  renderApp(`/projects/${projectId}/rera-quarter?quarter=2026-Q3`);
  const doc = await screen.findByRole('article', { name: 'RERA quarterly list' });
  expect(within(doc).getByRole('heading', { name: 'Units booked: Q3 of 2026-27' })).toBeTruthy();
  expect(within(doc).getByText('1 Oct 2026 to 31 Dec 2026')).toBeTruthy();
  expect(within(doc).getByText(/P-BPL-26-1234/)).toBeTruthy();
  expect(within(doc).getByRole('table', { name: 'Units booked by type' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
});
