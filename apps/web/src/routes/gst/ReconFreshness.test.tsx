import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { GST_RECON, GST_SUMMARY } from '../streamd.fixtures';

const server = setupServer();
const first = GST_RECON.items.find(i => i.status === 'amount_mismatch')!;
const revision = 'a'.repeat(64);
const accountant = user('accountant');
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.unstubAllGlobals(); focusManager.setFocused(undefined); });
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/gst/summary', () => HttpResponse.json(GST_SUMMARY)),
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [{ ...first, revision }] })),
    http.get('/api/gst/holds', () => HttpResponse.json([])),
  );
});
const mobile = () => vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
const refreshFocus = async () => { await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); }); };

it.each(['desktop', 'phone'])('shows positive-risk matched invoices with their reason and lets staff reopen them on %s', async device => {
  if (device === 'phone') mobile();
  server.use(http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [{ ...first, revision, status: 'matched', itcAtRiskPaise: 12000, resolution: 'open', detail: 'Matched, but GSTR-2B marks ITC as not available on this invoice' }] })));
  let reads = 0;
  server.use(http.post('/api/gst/reconciliation/:id/resolve', () => { reads++; return HttpResponse.json({ ok: true }); }));
  renderApp('/gst?period=2026-11');
  expect(await screen.findByText(new RegExp(first.invoiceNo))).toBeTruthy();
  expect(screen.getByText(/GSTR-2B marks ITC as not available/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Flag' }));
  const dialog = await screen.findByRole('dialog', { name: 'Flag and hold GST' });
  await userEvent.type(within(dialog).getByRole('textbox'), 'Asked supplier to clarify');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Flag and hold GST' }));
  await waitFor(() => expect(reads).toBe(1));
  server.use(http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [{ ...first, revision, status: 'matched', itcAtRiskPaise: 12000, resolution: 'flagged', detail: 'Credit unavailable' }] })));
  await refreshFocus();
  expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy();
  expect(screen.getByText('GST held')).toBeTruthy();
});

it.each(['accountant', 'manager'] as const)('shows cancelled-source links without actionable amounts to %s even without a portal import', async role => {
  server.use(http.get('/api/me', () => HttpResponse.json(user(role))), http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: { ...GST_RECON.summary, import: null, staleCount: 1 }, items: [{ ...first, stale: true, revision }] })));
  renderApp('/gst?period=2026-11');
  expect(await screen.findByText('Reconciliation needs refreshing')).toBeTruthy();
  const stale = screen.getByRole('region', { name: 'Bills needing reconciliation' });
  expect(within(stale).getByRole('link', { name: first.invoiceNo }).getAttribute('href')).toBe('/bills/' + first.billId);
  expect(within(stale).queryByText(/₹/)).toBeNull();
  expect(screen.queryByText('Nothing to review')).toBeNull();
  expect(screen.queryByText('Refresh reconciliation to see the current bills.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Flag' })).toBeNull();
  expect(!!screen.queryByRole('button', { name: 'Reconcile again' })).toBe(role === 'accountant');
});

it.each([{ code: 'RECON_STALE', status: 409 }, { code: 'RECON_ITEM_NOT_FOUND', status: 404 }])('keeps a conflicting note and prevents another decision after $code when refresh removes the row', async ({ code, status }) => {
  let gone = false;
  const attempts: { body: unknown; revision: string | null }[] = [];
  server.use(
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: { ...GST_RECON.summary, import: gone ? null : GST_RECON.summary.import }, items: gone ? [] : [{ ...first, revision }] })),
    http.post('/api/gst/reconciliation/:id/resolve', async ({ request }) => {
      attempts.push({ body: await request.json(), revision: request.headers.get('if-match') }); gone = true;
      return HttpResponse.json({ code, message: 'The reconciliation changed. Refresh before reviewing it.' }, { status });
    }),
  );
  renderApp('/gst?period=2026-11');
  await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
  const dialog = await screen.findByRole('dialog', { name: 'Accept this difference' });
  await userEvent.type(within(dialog).getByRole('textbox'), 'Discussed the difference with supplier');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Accept this difference' }));
  expect(await within(dialog).findByText(/reconciliation changed/)).toBeTruthy();
  expect(within(dialog).queryByText('Review the latest reconciliation')).toBeNull();
  await screen.findByText(/No GSTR-2B for/);
  expect(screen.getByRole('dialog', { name: 'Accept this difference' })).toBe(dialog);
  expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Discussed the difference with supplier');
  expect((within(dialog).getByRole('button', { name: 'Accept this difference' }) as HTMLButtonElement).disabled).toBe(true);
  expect(attempts).toEqual([{ body: { resolution: 'accepted', note: 'Discussed the difference with supplier' }, revision: JSON.stringify(revision) }]);
});

it('refreshes summary, reconciliation and holds on focus and suppresses stale totals after an outage', async () => {
  let failed = false;
  const reads = { summary: 0, reconciliation: 0, holds: 0 };
  const error = () => HttpResponse.json({ code: 'OFFLINE', message: 'Read interrupted' }, { status: 503 });
  server.use(
    http.get('/api/gst/summary', () => { reads.summary++; return failed ? error() : HttpResponse.json(GST_SUMMARY); }),
    http.get('/api/gst/reconciliation', () => { reads.reconciliation++; return failed ? error() : HttpResponse.json(GST_RECON); }),
    http.get('/api/gst/holds', () => { reads.holds++; return failed ? error() : HttpResponse.json([{ partyId: 'fictional-hold', partyName: 'Previously held supplier', invoices: 1, openPaise: 0, flaggedPaise: 123456 }]); }),
  );
  renderApp('/gst?period=2026-11');
  await screen.findByText('Previously held supplier');
  await screen.findByText('₹2,16,000');
  const initial = { ...reads };
  failed = true;
  await refreshFocus();
  await waitFor(() => expect(reads.summary > initial.summary && reads.reconciliation > initial.reconciliation && reads.holds > initial.holds).toBe(true));
  await screen.findAllByText('Read interrupted');
  expect(screen.queryByText('Previously held supplier')).toBeNull();
  expect(screen.queryByText('₹2,16,000')).toBeNull();
  expect(screen.queryByText('₹0')).toBeNull();
});

it('does not offer Flag on a zero-risk difference', async () => {
  server.use(http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [{ ...first, itcAtRiskPaise: 0 }] })));
  renderApp('/gst?period=2026-11');
  await screen.findByText(first.invoiceNo);
  expect(screen.queryByRole('button', { name: 'Flag' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
});

it('shows the exact paise on a supplier decision, including a GST hold below one rupee', async () => {
  server.use(
    http.get('/api/gst/reconciliation', () => HttpResponse.json({ summary: GST_RECON.summary, items: [
      { ...first, itcAtRiskPaise: 49, portalTaxPaise: 13991, booksTaxPaise: 14040 },
    ] })),
    http.get('/api/gst/holds', () => HttpResponse.json([{ partyId: 'tiny', partyName: 'Small balance', invoices: 1, openPaise: 0, flaggedPaise: 49 }])),
  );
  renderApp('/gst?period=2026-11');
  await screen.findByText(first.invoiceNo);
  await screen.findByText('Small balance');
  expect(screen.getAllByText('₹0.49')).toHaveLength(2);
  expect(screen.getByText('₹140.40')).toBeTruthy();
  expect(screen.getByText('2B ₹139.91')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Flag' }));
  const dialog = await screen.findByRole('dialog', { name: 'Flag and hold GST' });
  expect(within(dialog).getByText(/Hold ₹0.49/)).toBeTruthy();
});
