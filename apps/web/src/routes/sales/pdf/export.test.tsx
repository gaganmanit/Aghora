import { ERROR_MESSAGES } from '@aghora/shared';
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
    // Pass 11, 3.9: a read that got no answer says "No connection" (api.ts), before the export's own wording.
    expect((await screen.findByRole('alert')).textContent).toContain(ERROR_MESSAGES.NO_CONNECTION);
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

it('blocks a different quotation ID before loading the PDF renderer', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation({ documentContacts: sampleDocumentContacts });
  server.use(http.get('/api/quotations/:id', () => HttpResponse.json({ ...quote, id: quote.leadId })));
  const renderer = await import('./quotationPdf');
  const build = vi.spyOn(renderer, 'buildQuotationPdf').mockImplementation(() => { throw Error('Must not render'); });
  renderWithQuery(<QuotationPdfButton quote={quote} />);
  await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
  expect((await screen.findByRole('alert')).textContent).toContain('unexpected answer about this quotation');
  expect(build).not.toHaveBeenCalled();
});

it.each([false, true])('uses the final status after a slow draft company check, denial %s', async denied => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation({ documentContacts: null, status: 'draft' });
  let checks = 0, final = false;
  server.use(
    http.get('/api/settings', () => {
      if (checks > 0) final = true;
      return HttpResponse.json(SETTINGS);
    }),
    http.get('/api/quotations/:id', () => {
      checks++;
      if (!final) return HttpResponse.json(quote);
      return denied
        ? HttpResponse.json({ message: 'Access withdrawn' }, { status: 403 })
        : HttpResponse.json({ ...quote, status: 'cancelled', documentContacts: sampleDocumentContacts });
    }),
  );
  const renderer = await import('./quotationPdf');
  const buildPdf = renderer.buildQuotationPdf;
  const build = vi.spyOn(renderer, 'buildQuotationPdf').mockImplementation((current, settings, today) => {
    const pdf = buildPdf(current, settings, today);
    pdf.save = (() => pdf) as typeof pdf.save;
    return pdf;
  });
  renderWithQuery(<QuotationPdfButton quote={quote} />);
  await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
  await waitFor(() => expect(build.mock.calls.length || screen.queryByRole('alert')).toBeTruthy());
  if (denied) {
    expect(build).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Access withdrawn');
  } else {
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled', documentContacts: sampleDocumentContacts }), expect.anything(), expect.any(String));
  }
});

it('reads the print copy of the quotation, which never carries our cost', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation({ documentContacts: sampleDocumentContacts });
  const urls: string[] = [];
  server.use(
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/quotations/:id', ({ request }) => { urls.push(new URL(request.url).search); return HttpResponse.json(quote); }),
  );
  const renderer = await import('./quotationPdf');
  const buildPdf = renderer.buildQuotationPdf;
  const saved: string[] = [];
  vi.spyOn(renderer, 'buildQuotationPdf').mockImplementation((current, settings, today) => {
    const pdf = buildPdf(current, settings, today);
    pdf.save = ((filename: string) => { saved.push(filename); return pdf; }) as typeof pdf.save;
    return pdf;
  });
  renderWithQuery(<QuotationPdfButton quote={quote} />);
  await userEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(urls).toEqual(['?print=1']);
});
