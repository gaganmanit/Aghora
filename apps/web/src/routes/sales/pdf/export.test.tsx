import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { setTokens } from '../../../api';
import { SETTINGS } from '../../../test-fixtures';
import { renderWithQuery } from '../../../test-utils';
import { QuotationPdfButton } from './QuotationPdfButton';
import { sampleDocumentContacts, sampleQuotation } from './quotationPdf.fixture';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });

it('refuses an outdated export when the current quote can no longer be read', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation({ documentContacts: sampleDocumentContacts });
  server.use(
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/quotations/:id', () => HttpResponse.json({ message: 'Quotation is no longer available' }, { status: 404 })),
  );
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    renderWithQuery(<QuotationPdfButton quote={quote} />);
    await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Quotation is no longer available');
    expect(save).not.toHaveBeenCalled();
  } finally {
    save.mockRestore();
  }
});

it('explains a failed company refresh without exporting stale information or recommending a reload', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation();
  server.use(
    http.get('/api/settings', () => HttpResponse.error()),
    http.get('/api/quotations/:id', () => HttpResponse.json(quote)),
  );
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    renderWithQuery(<QuotationPdfButton quote={quote} />);
    await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not refresh company details');
    expect(screen.queryByRole('button', { name: 'Reload quotation' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  } finally {
    save.mockRestore();
  }
});

it.each([false, true])('exports the refreshed saved contacts despite unavailable company settings when the open tab knew about them %s', async known => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation({ documentContacts: known ? sampleDocumentContacts : null });
  const fresh = { ...quote, documentContacts: sampleDocumentContacts, status: 'cancelled' as const, acceptedTier: 'premium' as const };
  server.use(
    http.get('/api/settings', () => new HttpResponse(null, { status: 503 })),
    http.get('/api/quotations/:id', () => HttpResponse.json(fresh)),
  );
  const renderer = await import('./quotationPdf');
  const buildPdf = renderer.buildQuotationPdf;
  const saved: string[] = [];
  const build = vi.spyOn(renderer, 'buildQuotationPdf').mockImplementation((current, settings, today) => {
    const pdf = buildPdf(current, settings, today);
    pdf.save = ((filename: string) => { saved.push(filename); return pdf; }) as typeof pdf.save;
    return pdf;
  });
  renderWithQuery(<QuotationPdfButton quote={quote} />);
  await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(build).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled', acceptedTier: 'premium', documentContacts: sampleDocumentContacts }), expect.anything(), expect.any(String));
});
