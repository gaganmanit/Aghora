import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { QuoteRow } from './types';

/** Pass 11, 2b.8: the quotation list says which quotations are trade works, with their total. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const NOW = '2026-12-25T06:00:00.000Z';
const row = (p: Partial<QuoteRow>): QuoteRow => ({
  id: newId(), docNo: 'QT/26-27/00061', version: 1, status: 'posted', outcome: null, acceptedTier: null, leadId: newId(), leadNo: 'LD/26-27/00061',
  leadName: 'Mrs N. Agarwal (fictional)', location: 'Shahpura, Bhopal', quoteDate: '2026-12-25', validUntil: '2099-01-24', builtUpSqft: '0.000',
  discountBps: 0, sentAt: NOW, createdBy: newId(), createdAt: NOW, latest: true, tiers: {} as QuoteRow['tiers'], ...p,
});
const ROWS = [
  row({ kind: 'works', worksTotalPaise: 5_852_800 }),
  row({ docNo: 'QT/26-27/00062', leadName: 'Mr O. Malhotra (fictional)', kind: 'turnkey', builtUpSqft: '2000.000', tiers: { essential: 34_000_000, smart: 36_500_000, premium: 40_000_000 } }),
];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/quotations', () => HttpResponse.json(ROWS)),
    http.get('/api/quote-tiers', () => HttpResponse.json([])),
  );
});

describe('the quotation list (Pass 11, 2b.8)', () => {
  it('a works quotation reads Trade works with its total', async () => {
    const { container } = renderApp('/quotations');
    const name = await screen.findAllByText('Mrs N. Agarwal (fictional)');
    const works = name[0]!.closest('tr') ?? name[0]!.closest('li') ?? document.body;
    expect(within(works as HTMLElement).getAllByText(/Trade works/).length).toBeGreaterThan(0);
    // ₹58,528 reads ₹58,528 in the compact form.
    expect((works as HTMLElement).textContent).toContain('₹58,528');
    expect((works as HTMLElement).textContent).not.toContain('sq ft');
    const turnkey = screen.getAllByText('Mr O. Malhotra (fictional)')[0]!.closest('tr') ?? document.body;
    expect((turnkey as HTMLElement).textContent).toContain('2,000 sq ft');
    expect((turnkey as HTMLElement).textContent).not.toContain('Trade works');
    expectEachMessageOnce(container);
  });
});
