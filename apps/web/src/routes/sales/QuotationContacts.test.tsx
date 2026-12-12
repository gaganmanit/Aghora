import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { sampleDocumentContacts, sampleQuotation } from './pdf/quotationPdf.fixture';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  );
});

it.each([false, true])('prints approved contacts when company settings are unavailable %s', async failed => {
  const quote = sampleQuotation({ documentContacts: sampleDocumentContacts, siteLocation: null, status: 'cancelled', acceptedTier: 'premium' });
  server.use(http.get('/api/quotations/:id', () => HttpResponse.json(quote)));
  if (failed) server.use(http.get('/api/settings', () => new HttpResponse(null, { status: 503 })));
  renderApp('/quotations/' + quote.id + '/print');
  const doc = await screen.findByRole('article', { name: 'Construction proposal' });
  for (const text of ['Original buyer', 'Original builder', 'Original office, Bhopal', 'Original site, Bhopal', '9811122233']) expect(doc.textContent).toContain(text);
  expect(doc.textContent).not.toContain('Ravi Sharma');
  expect(within(doc).getAllByText('WITHDRAWN')).toHaveLength(3);
  expect(within(doc).getByText('Selected')).toBeTruthy();
});

it('preserves legacy and draft contact rendering when no approved snapshot exists', async () => {
  const quote = sampleQuotation({ documentContacts: null, status: 'draft' });
  server.use(http.get('/api/quotations/:id', () => HttpResponse.json(quote)));
  renderApp('/quotations/' + quote.id + '/print');
  const doc = await screen.findByRole('article', { name: 'Construction proposal' });
  expect(doc.textContent).toContain('Ravi Sharma');
  expect(doc.textContent).toContain('Aghora Buildcon');
  expect(within(doc).getAllByText('DRAFT – not approved')).toHaveLength(3);
});
