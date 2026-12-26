import { act, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { makeRouter } from '../../router';
import { docKey } from './types';
import type { HandoverDetail } from './types';

const server = setupServer();
const NOW = '2026-12-12T06:00:00.000Z';
const LATER = '2026-12-12T07:00:00.000Z';
type Certificate = HandoverDetail & { updatedAt?: string; certificateSnapshot?: {
  version: 1; projectCode: string; projectName: string; siteAddress: string | null; clientName: string | null; clientAddress: string | null;
  company: HandoverDetail['company']; warranties: HandoverDetail['warranties']; closedSnags: number;
} | null };
let h: Certificate;
let reads: number;
let onRead: (() => Response | Promise<Response>) | undefined;
let printed: string[];
let qc: QueryClient;
function renderApp(path: string) {
  qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [path] }));
  return render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
}
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); setTokens({ accessToken: 't', refreshToken: 'r' });
  reads = 0; onRead = undefined; printed = [];
  h = {
    id: newId(), docNo: 'HC/26-27/0001', projectId: PROJECT.id, projectCode: 'LIVE', projectName: 'Current Project', siteAddress: 'Current site', clientName: 'Current client', clientAddress: 'Current client address',
    unit: 'Villa 4', handoverDate: '2026-12-10', receivedBy: 'Buyer Representative', dlpMonths: 12, dlpEndsOn: '2027-12-09', notes: null, status: 'posted', issuedAt: NOW, createdBy: 'me', createdAt: NOW, updatedAt: NOW,
    checklist: [{ label: 'Keys', handed: true, note: null }], company: { name: 'Current Company', address: 'Current office', gstin: 'CURRENT-GST' },
    snags: { total: 19, closed: 3, pending: [] }, warranties: [{ id: newId(), item: 'Current warranty', category: 'waterproofing', vendorName: 'Current vendor', startDate: '2026-11-01', endsOn: '2031-10-31', reference: 'CURRENT-REF' }],
    tickets: [], dlpActive: true, history: [], certificateSnapshot: { version: 1, projectCode: 'SAVED', projectName: 'Captured Project', siteAddress: 'Captured site', clientName: 'Captured client', clientAddress: 'Captured client address',
      company: { name: 'Captured Company', address: 'Captured office', gstin: 'CAPTURED-GST' }, warranties: [], closedSnags: 2 },
  };
  vi.spyOn(window, 'print').mockImplementation(() => { printed.push(screen.getByRole('article', { name: 'Handover certificate' }).textContent ?? ''); });
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(s => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/handovers/:id', () => { reads++; return onRead ? onRead() : HttpResponse.json(h); }),
  );
});
async function open() { renderApp(`/handover/${h.id}/certificate`); return within(await screen.findByRole('article', { name: 'Handover certificate' })); }

it.each(['posted', 'cancelled'] as const)('uses captured identity and empty warranties for %s certificates', async status => {
  h.status = status; const doc = await open();
  expect(doc.getAllByText('Captured Company').length).toBeGreaterThan(0);
  expect(doc.getByText('Captured Project (SAVED)')).toBeTruthy();
  expect(doc.getByText('Captured site')).toBeTruthy();
  expect(doc.getByText('For Captured client')).toBeTruthy();
  expect(doc.queryByText(/Current/)).toBeNull();
  expect(doc.getByText(/2 snags were closed before issue/)).toBeTruthy();
  expect(doc.queryByText(/joint inspection/)).toBeNull();
  if (status === 'cancelled') expect(doc.getByText('WITHDRAWN')).toBeTruthy();
});
it('preserves captured null and empty fields without live fallbacks', async () => {
  Object.assign(h.certificateSnapshot!, { siteAddress: null, clientName: null, clientAddress: null, company: { name: 'Captured Company', address: '', gstin: null }, warranties: [], closedSnags: 0 });
  const doc = await open();
  expect(doc.queryByText(/Current/)).toBeNull();
  expect(doc.queryByText(/snags were closed/)).toBeNull();
});
it('renders captured warranties instead of the live register', async () => {
  h.certificateSnapshot!.warranties = [{ ...h.warranties[0]!, item: 'Captured warranty', vendorName: 'Captured vendor', reference: null }];
  const doc = await open(); expect(doc.getByText('Captured warranty')).toBeTruthy(); expect(doc.queryByText('Current warranty')).toBeNull();
});
it.each([null, undefined])('preserves legacy issued details without inventing historical snag counts (%s)', async snapshot => {
  h.certificateSnapshot = snapshot; const doc = await open(); expect(doc.getAllByText('Current Company').length).toBeGreaterThan(0); expect(doc.getByText('Current warranty')).toBeTruthy();
  expect(doc.queryByText(/joint inspection|snags were closed/)).toBeNull();
});
it.each(['draft', 'submitted'] as const)('keeps %s preview neutral and uses current register data', async status => {
  h.status = status; h.docNo = null; const doc = await open();
  expect(doc.getByText('DRAFT – not issued')).toBeTruthy(); expect(doc.getAllByText('Current Company').length).toBeGreaterThan(0);
  expect(doc.queryByText(/This certifies|were rectified|snags were closed|was handed over/)).toBeNull();
});
it('fetches the current document before printing and includes refreshed draft identities and warranties', async () => {
  h.status = 'draft'; h.docNo = null; await open(); const before = reads;
  h = { ...h, company: { ...h.company, name: 'Refreshed draft company' }, warranties: [] };
  await userEvent.click(screen.getByRole('button', { name: 'Print' }));
  await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1)); expect(reads).toBe(before + 1);
  expect(printed[0]).toContain('Refreshed draft company'); expect(printed[0]).not.toContain('Current warranty');
});
it.each(['status', 'updatedAt', 'docNo'] as const)('refreshes changed %s and requires a deliberate second Print', async field => {
  await open(); h = { ...h, [field]: field === 'status' ? 'cancelled' : field === 'updatedAt' ? LATER : 'HC/26-27/0002' };
  await userEvent.click(screen.getByRole('button', { name: 'Print' }));
  await screen.findByRole('alert'); expect(window.print).not.toHaveBeenCalled();
  if (field === 'status') expect(screen.getByText('WITHDRAWN')).toBeTruthy();
  if (field === 'docNo') expect(screen.getByText('HC/26-27/0002')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
});
it('rejects a readback for another document without replacing the displayed certificate', async () => {
  await open(); onRead = () => HttpResponse.json({ ...h, id: newId(), docNo: 'WRONG-DOCUMENT' });
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await screen.findByRole('alert');
  expect(window.print).not.toHaveBeenCalled(); expect(screen.queryByText('WRONG-DOCUMENT')).toBeNull(); expect(screen.getByText(h.docNo!)).toBeTruthy();
});
it.each([403, 500])('does not print after failed fresh read (%s)', async status => {
  await open(); onRead = () => HttpResponse.json({ error: { code: 'READ_FAILED', message: 'Cannot refresh certificate' } }, { status });
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await screen.findByRole('alert'); expect(window.print).not.toHaveBeenCalled();
});
it('prevents duplicate prints while the fresh read is pending', async () => {
  await open(); let finish!: (response: Response) => void; const before = reads;
  onRead = () => new Promise<Response>(resolve => { finish = resolve; });
  const button = screen.getByRole('button', { name: 'Print' });
  act(() => { button.click(); button.click(); });
  await waitFor(() => expect(reads).toBe(before + 1));
  await act(async () => { finish(HttpResponse.json(h)); });
  await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
});
it('does not print after leaving the preview during its fresh read', async () => {
  const view = renderApp(`/handover/${h.id}/certificate`); await screen.findByRole('article', { name: 'Handover certificate' });
  let finish!: (response: Response) => void; onRead = () => new Promise<Response>(resolve => { finish = resolve; }); const before = reads;
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await waitFor(() => expect(reads).toBe(before + 1)); view.unmount();
  await act(async () => { finish(HttpResponse.json(h)); }); expect(window.print).not.toHaveBeenCalled();
});

it('retains a newer visible status when an older in-flight print read completes', async () => {
  await open(); const earlier = h; let finish!: (response: Response) => void; const before = reads;
  onRead = () => new Promise<Response>(resolve => { finish = resolve; });
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await waitFor(() => expect(reads).toBe(before + 1));
  act(() => { qc.setQueryData(docKey('handover', h.id), { ...h, status: 'cancelled', updatedAt: LATER }); });
  await screen.findByText('WITHDRAWN');
  await act(async () => { finish(HttpResponse.json(earlier)); });
  await screen.findByRole('alert'); expect(window.print).not.toHaveBeenCalled(); expect(screen.getByText('WITHDRAWN')).toBeTruthy();
});
it('does not print when no document revision can be confirmed', async () => {
  h.updatedAt = undefined; await open(); await userEvent.click(screen.getByRole('button', { name: 'Print' }));
  await screen.findByRole('alert'); expect(window.print).not.toHaveBeenCalled();
});
it('does not display or print an initial response for another certificate', async () => {
  onRead = () => HttpResponse.json({ ...h, id: newId() }); renderApp(`/handover/${h.id}/certificate`);
  await screen.findByText('The requested certificate could not be loaded.'); expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
});

it.each([null, 'HC/26-27/0001'])('labels an unissued discarded handover without a possession or issue claim (%s)', async docNo => {
  h = { ...h, status: 'cancelled', docNo, issuedAt: null, certificateSnapshot: null };
  const doc = await open(); expect(doc.getByText('DISCARDED')).toBeTruthy(); expect(doc.getByText('Status: Discarded')).toBeTruthy();
  expect(doc.queryByText(/was handed over|before issue|Withdrawn|WITHDRAWN/)).toBeNull();
  expect(doc.getByText(/Proposed handover/)).toBeTruthy();
});
it('describes a genuine withdrawn certificate as withdrawn while preserving its captured record', async () => {
  h.status = 'cancelled'; const doc = await open();
  expect(doc.getByText(/This certificate has been withdrawn/)).toBeTruthy();
  expect(doc.getByText(/The issued record states that possession/)).toBeTruthy();
  expect(doc.getByText('Captured Project (SAVED)')).toBeTruthy();
});
it.each([401, 403, 404])('removes cached certificate and Print after a definitive %s and stays hidden on remount', async status => {
  const view = renderApp(`/handover/${h.id}/certificate`); await screen.findByRole('article', { name: 'Handover certificate' });
  const previousQc = qc;
  server.use(http.post('/api/auth/refresh', () => HttpResponse.json({ accessToken: 'new-t', refreshToken: 'new-r' })));
  onRead = () => HttpResponse.json({ code: 'DENIED', message: 'Certificate is unavailable' }, { status });
  await userEvent.click(screen.getByRole('button', { name: 'Print' }));
  await waitFor(() => expect(screen.queryByRole('article', { name: 'Handover certificate' })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Print' })).toBeNull(); expect(window.print).not.toHaveBeenCalled();
  expect(previousQc.getQueryData(docKey('handover', h.id))).toBeUndefined();
  view.unmount();
  // Retain the same app query client so this detects cache reuse, not merely fresh mount state.
  setTokens({ accessToken: 'remount-t', refreshToken: 'remount-r' });
  const router = makeRouter(previousQc, createMemoryHistory({ initialEntries: [`/handover/${h.id}/certificate`] }));
  render(<QueryClientProvider client={previousQc}><RouterProvider router={router} /></QueryClientProvider>);
  expect(screen.queryByRole('article', { name: 'Handover certificate' })).toBeNull();
  if (status === 401) await screen.findByRole('heading', { name: 'Sign in' });
  else await screen.findByRole('alert');
  expect(screen.queryByRole('article', { name: 'Handover certificate' })).toBeNull();
});
it('keeps retry available after a transient 503 and prints only after a successful refresh', async () => {
  await open(); onRead = () => HttpResponse.json({ code: 'UNAVAILABLE' }, { status: 503 });
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await screen.findByRole('alert');
  expect(screen.getByRole('article', { name: 'Handover certificate' })).toBeTruthy(); expect(window.print).not.toHaveBeenCalled();
  onRead = undefined; await userEvent.click(screen.getByRole('button', { name: 'Print' })); await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
});

it('purges the cached certificate when denial arrives after leaving the preview', async () => {
  const view = renderApp(`/handover/${h.id}/certificate`); await screen.findByRole('article', { name: 'Handover certificate' });
  let finish!: (response: Response) => void; const before = reads; onRead = () => new Promise<Response>(resolve => { finish = resolve; });
  await userEvent.click(screen.getByRole('button', { name: 'Print' })); await waitFor(() => expect(reads).toBe(before + 1)); view.unmount();
  await act(async () => { finish(HttpResponse.json({ code: 'FORBIDDEN' }, { status: 403 })); });
  expect(qc.getQueryData(docKey('handover', h.id))).toBeUndefined(); expect(window.print).not.toHaveBeenCalled();
});
it('retains full unbroken warranty text for the responsive certificate layout', async () => {
  const reference = 'REFERENCE'.repeat(40); const endDate = 'UNBROKENENDDATE'.repeat(20);
  h.certificateSnapshot!.warranties = [{ ...h.warranties[0]!, reference, endsOn: endDate }];
  const doc = await open(); expect(doc.getByText(reference)).toBeTruthy(); expect(doc.getByText(endDate)).toBeTruthy();
  if (process.env.HANDOVER_VISUAL_HTML) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(process.env.HANDOVER_VISUAL_HTML, screen.getByRole('article', { name: 'Handover certificate' }).outerHTML);
  }
});
