import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { sampleDocumentContacts, sampleQuotation } from './pdf/quotationPdf.fixture';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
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

const printButton = () => screen.getByRole('button', { name: 'Print preview' });
const proposal = () => screen.findByRole('article', { name: 'Construction proposal' });
const printing = () => vi.spyOn(window, 'print').mockImplementation(() => {});
const original = () => sampleQuotation({ documentContacts: sampleDocumentContacts, outcome: null, acceptedTier: null, validUntil: '2099-12-01' });

it.each([
  ['WITHDRAWN', { status: 'cancelled' }],
  ['SUPERSEDED', { superseded: true }],
  ['EXPIRED', { validUntil: '2020-01-01' }],
  ['DECLINED', { outcome: 'declined' }],
] as const)('requires a second deliberate click after a change to %s, then prints only the updated quotation', async (mark, patch) => {
  const quote = original(), print = printing();
  let changed = false, reads = 0;
  server.use(http.get('/api/quotations/:id', () => { reads++; return HttpResponse.json(changed ? { ...quote, ...patch } : quote); }));
  renderApp('/quotations/' + quote.id + '/print');
  await proposal();
  changed = true;
  await userEvent.click(printButton());
  await screen.findByText(/review the updated preview/i);
  expect(print).not.toHaveBeenCalled();
  expect(within(await proposal()).getAllByText(mark)).toHaveLength(3);
  expect(reads).toBe(2);
  await userEvent.click(printButton());
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(reads).toBe(3);
});

it.each([403, 404, 503])('blocks stale printing when a fresh quotation returns %s and checks again on retry', async status => {
  const quote = original(), print = printing();
  let fail = false;
  server.use(http.get('/api/quotations/:id', () => fail
    ? HttpResponse.json({ message: 'Preview unavailable' }, { status })
    : HttpResponse.json(quote)));
  renderApp('/quotations/' + quote.id + '/print');
  await proposal();
  fail = true;
  await userEvent.click(printButton());
  const retry = await screen.findByRole('button', { name: 'Retry preview' });
  expect(screen.queryByRole('article')).toBeNull();
  expect(print).not.toHaveBeenCalled();
  fail = false;
  await userEvent.click(retry);
  await proposal();
  expect(print).not.toHaveBeenCalled();
});

it('never prints a different returned document, even when the request succeeded', async () => {
  const quote = original(), print = printing();
  let changed = false;
  server.use(http.get('/api/quotations/:id', () => HttpResponse.json(changed ? { ...quote, id: quote.leadId } : quote)));
  renderApp('/quotations/' + quote.id + '/print');
  await proposal();
  changed = true;
  await userEvent.click(printButton());
  await screen.findByRole('button', { name: 'Retry preview' });
  expect(screen.queryByRole('article')).toBeNull();
  expect(print).not.toHaveBeenCalled();
});

it('refreshes draft company details and requires review before printing changed details', async () => {
  const quote = sampleQuotation({ status: 'draft', documentContacts: null }), print = printing();
  let name = 'Original company';
  server.use(http.get('/api/quotations/:id', () => HttpResponse.json(quote)),
    http.get('/api/settings', () => HttpResponse.json([{ key: 'company.name', value: name }])));
  renderApp('/quotations/' + quote.id + '/print');
  expect((await proposal()).textContent).toContain(name);
  name = 'Updated company';
  await userEvent.click(printButton());
  await screen.findByText(/review the updated preview/i);
  expect((await proposal()).textContent).toContain(name);
  expect(print).not.toHaveBeenCalled();
  await userEvent.click(printButton());
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});
