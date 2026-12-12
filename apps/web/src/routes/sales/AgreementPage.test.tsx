import { defaultAgreement, type AgreementState } from '@aghora/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import { sampleQuotation } from './pdf/quotationPdf.fixture';

const server = setupServer();
const q = sampleQuotation({ acceptedTier: 'premium' });
const path = '/quotations/' + q.id + '/agreement';
const initial: AgreementState = {
  editable: true,
  stale: false,
  revision: 0,
  basis: 'basis',
  savedAt: null,
  savedBy: null,
  draft: null,
  history: [],
  currentQuote: q,
  quoteSnapshot: q,
};
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api' + path, () => HttpResponse.json(initial)),
  );
});
const button = (name: string) => screen.getByRole('button', { name });
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

it('negotiates an upgrade against the accepted package and saves custom sections separately', async () => {
  const u = userEvent.setup();
  let payload: unknown;
  server.use(
    http.put('/api' + path, async ({ request }) => {
      const data = (await request.json()) as { draft: AgreementState['draft'] };
      payload = data;
      return HttpResponse.json({ ...initial, draft: data.draft, revision: 1 });
    }),
  );
  renderApp(path);
  await u.click(await screen.findByRole('button', { name: 'Add upgrade' }));
  fill('Description', 'Marble flooring');
  fill('Quantity', '200');
  fill('Unit price', '150');
  fill('Included per unit', '80');
  expect(screen.getByLabelText('Agreement total').textContent).toContain('₹40,34,420.00');
  await u.click(screen.getByRole('tab', { name: /Sections/ }));
  await u.click(button('Add section'));
  fill('Section title', 'Kitchen');
  fill('Section text', 'Include a granite top.');
  await u.click(button('Save agreement'));
  await waitFor(() =>
    expect(payload).toMatchObject({
      basis: 'basis',
      revision: 0,
      draft: {
        tier: 'premium',
        items: [{ kind: 'upgrade', qty: '200', ratePaise: 15000, allowancePaise: 8000 }],
        segments: expect.arrayContaining([{ title: 'Kitchen', text: 'Include a granite top.' }]),
      },
    }),
  );
  expect((await screen.findByRole('button', { name: 'PDF for signing' })).hasAttribute('disabled')).toBe(false);
});

it('keeps edits visible after a conflict and prevents a stale download', async () => {
  const u = userEvent.setup();
  server.use(
    http.put('/api' + path, () => HttpResponse.json({ code: 'AGREEMENT_CONFLICT', message: 'Another revision was saved.' }, { status: 409 })),
  );
  renderApp(path);
  await u.click(await screen.findByRole('button', { name: 'Add service' }));
  fill('Description', 'Landscape design');
  fill('Unit price', '5500');
  await u.click(button('Save agreement'));
  expect(await screen.findByText('Another revision was saved.')).toBeTruthy();
  expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Landscape design');
  expect(screen.queryByRole('button', { name: 'PDF for signing' })).toBeNull();
});

it('displays a booked revision without edit controls', async () => {
  server.use(
    http.get('/api' + path, () =>
      HttpResponse.json({
        ...initial,
        draft: defaultAgreement('premium'),
        revision: 3,
        editable: false,
        currentQuote: { ...q, booking: { id: 'a', bookingNo: 'B1', stage: 'booked' } },
      }),
    ),
  );
  renderApp(path);
  expect(await screen.findByLabelText('Agreement total')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save agreement' })).toBeNull();
});

it('opens a revision outside the latest history window with its original terms', async () => {
  const u = userEvent.setup();
  const current = {
    ...initial,
    draft: defaultAgreement('premium'),
    revision: 52,
    history: [{ revision: 52, savedAt: '2026-12-12', savedBy: 'Owner', taxablePaise: 340500000, tier: 'premium' }],
  };
  const old = defaultAgreement('smart');
  old.segments = [{ title: 'Earlier scope', text: 'Original drawing set' }];
  server.use(
    http.get('/api' + path, ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get('revision') === '1' ? { ...initial, editable: false, draft: old, revision: 1 } : current,
      ),
    ),
  );
  renderApp(path);
  await u.click(await screen.findByRole('tab', { name: 'History' }));
  fill('Earlier revision', '1');
  await u.click(button('Open revision'));
  expect(await screen.findByText('Original drawing set')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'PDF for signing' })).toBeNull();
  await u.click(button('Back to latest revision'));
  expect(button('View revision 52')).toBeTruthy();
});

it('lists saved agreements by customer and opens the matching quotation', async () => {
  const u = userEvent.setup();
  server.use(
    http.get('/api/agreements', () =>
      HttpResponse.json([{ quotationId: q.id, revision: 3, savedAt: '2026-12-12', taxablePaise: 342000000, tier: 'premium' }]),
    ),
    http.get('/api/quotations', () => HttpResponse.json([{ ...q, leadName: q.lead.name, latest: true }])),
  );
  renderApp('/agreements');
  const link = await screen.findByRole('link', { name: 'Revision 3 · Premium' });
  expect(link.getAttribute('href')).toBe(path);
  expect(screen.getAllByText(/₹34,20,000.00/).length).toBeGreaterThan(0);
  await u.click(screen.getByRole('tab', { name: /Saved/ }));
  fill('Search agreements', 'nobody');
  expect(screen.queryByRole('link', { name: 'Revision 3 · Premium' })).toBeNull();
});

it('offers the retained original on the executed agreement, never a newly generated signing copy', async () => {
  const booking = {id:'a', bookingNo:'B1',stage:'booked'};
  server.use(http.get('/api'+path,()=>HttpResponse.json({
    ...initial, draft:defaultAgreement('premium'), revision:2, editable:false, signedCopyOnFile:true,
    currentQuote:{...q,booking},
  })));
  renderApp(path);
  expect(await screen.findByRole('button',{name:'Download signed PDF'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'PDF for signing'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Download draft PDF'})).toBeNull();
});

it('hides signing on a cancelled booking even when the quotation still has an earlier acceptance', async () => {
  server.use(http.get('/api'+path,()=>HttpResponse.json({
    ...initial, draft:defaultAgreement('premium'), revision:2, editable:false,
    currentQuote:{...q,booking:{id:'a',bookingNo:'B1',stage:'cancelled'}},
  })));
  renderApp(path);
  expect(await screen.findByLabelText('Agreement total')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'PDF for signing'})).toBeNull();
});
