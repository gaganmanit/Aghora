import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { setTokens } from '../../../api';
import { SETTINGS } from '../../../test-fixtures';
import { renderWithQuery } from '../../../test-utils';
import { QuotationPdfButton } from './QuotationPdfButton';
import { sampleQuotation } from './quotationPdf.fixture';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

it('refuses an outdated export when the current quote can no longer be read', async () => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  const quote = sampleQuotation();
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
