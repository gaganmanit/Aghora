import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';
import type { QuoteDetail } from './types';

/** Pass 11, 2.1: the firm's address and GSTIN before a quotation goes out. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accountant = user('accountant');
const manager = user('manager');
const draft = (over: Partial<QuoteDetail> = {}) =>
  sampleQuotation({ docNo: null, version: 1, status: 'draft', outcome: null, acceptedTier: null, validUntil: '2099-01-22', sentAt: null, documentContacts: null, createdBy: accountant.id, ...over } as Partial<QuoteDetail>);

function serve(me: ReturnType<typeof user>) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/quotations/:id/changes', () => HttpResponse.json({ against: null, changes: [] })),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('the firm on a quotation', () => {
  it('submit lists what is missing with a Settings link, once', async () => {
    serve(accountant);
    let current = draft();
    server.use(
      http.get('/api/quotations/:id', () => HttpResponse.json(current)),
      http.post('/api/quotations/:id/submit', () => {
        current = draft({ status: 'submitted', companyMissing: ['COMPANY_ADDRESS_MISSING', 'COMPANY_GSTIN_MISSING'] });
        return HttpResponse.json({ ...current, warnings: current.companyMissing });
      }),
    );
    const { container } = renderApp(`/quotations/${current.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send for approval' }));
    const confirmSubmit = screen.queryByRole('dialog');
    if (confirmSubmit) await userEvent.click(within(confirmSubmit).getByRole('button', { name: /send for approval|submit/i }));
    const notice = await screen.findByText('Settings > Company is missing what goes on this quotation');
    const box = notice.closest('div.rounded-lg') as HTMLElement;
    expect(within(box).getByText(/The firm's address: not entered/)).toBeTruthy();
    expect(within(box).getByText(/The firm's GSTIN: not entered, and this quotation adds GST/)).toBeTruthy();
    expect(within(box).getByRole('link', { name: 'Open Settings > Company' }).getAttribute('href')).toBe('/settings#settings-company');
    // The maker cannot confirm; that is the approver's.
    expect(screen.queryByRole('button', { name: 'Confirm it goes out without a GSTIN' })).toBeNull();
    expect(screen.getAllByText(/The firm's address: not entered/)).toHaveLength(1);
    expectEachMessageOnce(container);
  });

  it('the approver confirms the missing GSTIN, and it is recorded', async () => {
    serve(manager);
    let current = draft({ status: 'submitted', companyMissing: ['COMPANY_GSTIN_MISSING'] });
    let confirms = 0;
    server.use(
      http.get('/api/quotations/:id', () => HttpResponse.json(current)),
      http.post('/api/quotations/:id/confirm-no-gstin', () => {
        confirms += 1;
        current = { ...current, gstinMissingOkBy: manager.id, gstinMissingOkAt: '2026-12-25T06:00:00.000Z' };
        return HttpResponse.json(current);
      }),
    );
    const { container } = renderApp(`/quotations/${current.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm it goes out without a GSTIN' }));
    await waitFor(() => expect(confirms).toBe(1));
    expect(await screen.findByText(/Confirmed to go out without one on 25 Dec 2026/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm it goes out without a GSTIN' })).toBeNull();
    expectEachMessageOnce(container);
  });

  it('nothing is shown when Settings have both', async () => {
    serve(accountant);
    const current = draft({ companyMissing: [] });
    server.use(http.get('/api/quotations/:id', () => HttpResponse.json(current)));
    renderApp(`/quotations/${current.id}`);
    await screen.findByRole('button', { name: 'Send for approval' });
    expect(screen.queryByText('Settings > Company is missing what goes on this quotation')).toBeNull();
  });
});
