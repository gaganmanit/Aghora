import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';
import type { QuoteDetail } from './types';

vi.mock('./pdf/quotationPdf', () => ({
  buildQuotationPdf: () => ({ output: () => new Blob(['%PDF fictional'], { type: 'application/pdf' }) }),
  quotationPdfFilename: () => 'Aghora-Buildcon-QT-26-27-0003-v2.pdf',
}));

/** Pass 9, 2.1: send the approved quotation on WhatsApp, with its PDF. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'canShare'); Reflect.deleteProperty(navigator, 'share'); });
afterAll(() => server.close());

const accountant = user('accountant');
const TEXT = 'Dear Ravi Sharma, our quotation QT/26-27/0003 v2 for your 2,000 sq ft house at Kolar Road, Bhopal: Essential ₹1,450, Smart ₹1,550, Premium ₹1,700 per sq ft before GST. Valid till 22 Jan 2027. – Aghora Buildcon';
const open = (over: Partial<QuoteDetail> = {}) =>
  sampleQuotation({ docNo: 'QT/26-27/0003', outcome: null, acceptedTier: null, validUntil: '2099-01-22', sentAt: null, documentContacts: null, ...over } as Partial<QuoteDetail>);

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/quotations/:id/changes', () => HttpResponse.json([])),
    http.get('/api/quotations/:id/share-text', () => HttpResponse.json({ phone: '9826012345', text: TEXT, filename: 'QT-26-27-0003-v2.pdf' })),
  );
});

function phoneShares() {
  const shared: ShareData[] = [];
  Object.assign(navigator, {
    canShare: () => true,
    share: vi.fn(async (d: ShareData) => { shared.push(d); }),
  });
  return shared;
}

describe('send the quotation on WhatsApp', () => {
  it('shares the PDF and marks sent', async () => {
    let current = open();
    let sends = 0;
    server.use(
      http.get('/api/quotations/:id', () => HttpResponse.json(current)),
      http.post('/api/quotations/:id/send', () => {
        sends += 1;
        current = open({ sentAt: '2026-12-23T05:00:00.000Z' });
        return HttpResponse.json(current);
      }),
    );
    const shared = phoneShares();
    const { container } = renderApp(`/quotations/${current.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send on WhatsApp' }));
    await waitFor(() => expect(sends).toBe(1));
    expect(shared).toHaveLength(1);
    expect(shared[0]!.files).toHaveLength(1);
    expect(shared[0]!.files![0]!.type).toBe('application/pdf');
    expect(shared[0]!.files![0]!.name).toBe('QT-26-27-0003-v2.pdf');
    expect(shared[0]!.text).toBe(TEXT);
    expect(await screen.findByRole('button', { name: 'Record acceptance' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('an already sent quotation is not sent twice', async () => {
    const current = open({ sentAt: '2026-12-22T05:00:00.000Z' });
    let sends = 0;
    server.use(
      http.get('/api/quotations/:id', () => HttpResponse.json(current)),
      http.post('/api/quotations/:id/send', () => { sends += 1; return HttpResponse.json(current); }),
    );
    const shared = phoneShares();
    renderApp(`/quotations/${current.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send on WhatsApp' }));
    await waitFor(() => expect(shared).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(sends).toBe(0);
  });

  it('a draft or an expired quotation has no button', async () => {
    for (const q of [open({ status: 'draft', docNo: null }), open({ validUntil: '2020-01-01' })]) {
      server.use(http.get('/api/quotations/:id', () => HttpResponse.json(q)));
      const { unmount } = renderApp(`/quotations/${q.id}`);
      expect(await screen.findByRole('button', { name: 'Download PDF' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send on WhatsApp' })).toBeNull();
      unmount();
    }
  });
});
