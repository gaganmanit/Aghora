import { defaultAgreement, type AgreementState } from '@aghora/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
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
  expectEachMessageOnce(document.body);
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


const comparedWording = 'Vitrified tiles up to ₹120 per sq ft.\nSkirting up to ₹80 per running ft, subject to the selected brand.';
const comparedQuote = () => sampleQuotation({ acceptedTier: 'premium', tiers: q.tiers.map(tier => ({ ...tier, specs: [{ label: 'Flooring and skirting', value: tier.tier === 'premium' ? comparedWording : 'Smart package wording up to ₹65 per sq ft.' }] })) });
const comparedDraft = (tier: 'smart' | 'premium' = 'premium') => {
  const draft = defaultAgreement(tier);
  draft.items = [{ kind: 'upgrade', description: 'Negotiated flooring', qty: '2.375', unit: 'sq ft', ratePaise: 15025, allowancePaise: 8075 }];
  return draft;
};
const comparison = () => screen.getByRole('region', { name: 'Package wording for upgrade 1' });

it('opens exact package wording beside a manually entered allowance without inference or save changes', async () => {
  const draft = comparedDraft(), quoted = comparedQuote();
  let state = { ...initial, currentQuote: quoted, quoteSnapshot: quoted, revision: 3, draft };
  const writes: unknown[] = [];
  server.use(http.get('/api' + path, () => HttpResponse.json(state)), http.put('/api' + path, async ({ request }) => {
    const data = await request.json() as { draft: typeof draft }; writes.push(data);
    state = { ...state, revision: 4, draft: data.draft }; return HttpResponse.json(state);
  }));
  const first = renderApp(path);
  await screen.findByLabelText('Included per unit');
  const total = screen.getByLabelText('Agreement total').textContent;
  await userEvent.click(screen.getByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText(comparedWording.replace(/\n/g, ' ')).textContent).toBe(comparedWording);
  expect(within(comparison()).getByText('₹80.75 per sq ft before GST')).toBeTruthy();
  expect(within(comparison()).getByText(/QT\/26-27\/00007/)).toBeTruthy();
  expect(within(comparison()).getByText('Premium')).toBeTruthy();
  expect(screen.getByLabelText('Included per unit')).toHaveProperty('value', '80.75');
  expect(screen.getByLabelText('Agreement total').textContent).toBe(total);
  expect(button('Save agreement')).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByText('Compare package wording', { exact: true }));
  expect(writes).toHaveLength(0);
  await userEvent.type(screen.getByLabelText('Description'), ' agreed');
  await userEvent.click(button('Save agreement'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ revision: 3, basis: 'basis', draft: { items: [{ ...draft.items[0], description: 'Negotiated flooring agreed' }] } });
  first.unmount(); renderApp(path);
  await userEvent.click(await screen.findByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText('₹80.75 per sq ft before GST')).toBeTruthy();
  expect(screen.getByLabelText('Included per unit')).toHaveProperty('value', '80.75');
  expect(button('Save agreement')).toHaveProperty('disabled', true);
});

it('keeps the first price keystroke after adding an upgrade and opening its comparison', async () => {
  const quoted = comparedQuote();
  server.use(http.get('/api' + path, () => HttpResponse.json({ ...initial, currentQuote: quoted, quoteSnapshot: quoted })));
  renderApp(path);
  await userEvent.click(await screen.findByRole('button', { name: 'Add upgrade' }));
  await userEvent.keyboard('First-key flooring');
  expect(screen.getByLabelText('Description')).toHaveProperty('value', 'First-key flooring');
  await userEvent.click(screen.getByText('Compare package wording', { exact: true }));
  await userEvent.click(screen.getByLabelText('Unit price'));
  await userEvent.keyboard('150.25');
  await userEvent.click(screen.getByLabelText('Included per unit'));
  await userEvent.keyboard('80.75');
  expect(screen.getByLabelText('Unit price')).toHaveProperty('value', '150.25');
  expect(screen.getByLabelText('Included per unit')).toHaveProperty('value', '80.75');
  expect(within(comparison()).getByText('₹80.75 per sq ft before GST')).toBeTruthy();
});

it('switches only the displayed package reference when the existing negotiation package picker changes', async () => {
  const quoted = { ...comparedQuote(), acceptedTier: null, outcome: null };
  server.use(http.get('/api' + path, () => HttpResponse.json({ ...initial, currentQuote: quoted, quoteSnapshot: quoted, draft: comparedDraft('smart'), revision: 2 })));
  renderApp(path);
  await userEvent.click(await screen.findByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText('Smart package wording up to ₹65 per sq ft.')).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText('Package for negotiation'), 'premium');
  expect(within(comparison()).getByText(comparedWording.replace(/\n/g, ' ')).textContent).toBe(comparedWording);
  expect(within(comparison()).queryByText('Smart package wording up to ₹65 per sq ft.')).toBeNull();
  expect(screen.getByLabelText('Included per unit')).toHaveProperty('value', '80.75');
  expect(screen.getByLabelText('Quantity')).toHaveProperty('value', '2.375');
  expect(screen.getByLabelText('Unit price')).toHaveProperty('value', '150.25');
});

it('compares historical allowances with that revision snapshot and returns to the latest source', async () => {
  const latest = { ...comparedQuote(), version: 7 };
  const original = sampleQuotation({ version: 2, tiers: q.tiers.map(tier => ({ ...tier, specs: [{ label: 'Original floor', value: 'Original Smart floor allowance wording ₹45 per sq ft.' }] })) });
  const olderDraft = comparedDraft('smart'); olderDraft.items[0]!.allowancePaise = 4500;
  const state = { ...initial, revision: 5, draft: comparedDraft(), currentQuote: latest, quoteSnapshot: latest,
    history: [{ revision: 5, savedAt: '2026-12-13', savedBy: 'Owner', taxablePaise: 340500000, tier: 'premium' }, { revision: 1, savedAt: '2026-12-12', savedBy: 'Owner', taxablePaise: 300000000, tier: 'smart' }] };
  server.use(http.get('/api' + path, ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('revision') === '1'
    ? { ...state, revision: 1, editable: false, draft: olderDraft, currentQuote: latest, quoteSnapshot: original } : state)));
  renderApp(path);
  await userEvent.click(await screen.findByRole('tab', { name: 'History' }));
  await userEvent.click(button('View revision 1'));
  await userEvent.click(await screen.findByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText('Original Smart floor allowance wording ₹45 per sq ft.')).toBeTruthy();
  expect(within(comparison()).getByText('₹45.00 per sq ft before GST')).toBeTruthy();
  expect(within(comparison()).getByText(/Version 2/)).toBeTruthy();
  expect(within(comparison()).queryByText(comparedWording.replace(/\n/g, ' '))).toBeNull();
  expect(screen.queryByLabelText('Included per unit')).toBeNull();
  await userEvent.click(button('Back to latest revision'));
  await userEvent.click(screen.getByRole('tab', { name: 'Pricing' }));
  await userEvent.click(screen.getByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText(/Version 7/)).toBeTruthy();
  expect(within(comparison()).getByText('₹80.75 per sq ft before GST')).toBeTruthy();
  expect(within(comparison()).queryByText('Original Smart floor allowance wording ₹45 per sq ft.')).toBeNull();
});

it('keeps the pinned reference and entered allowance through a delayed conflicting save', async () => {
  const quoted = comparedQuote(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  server.use(http.get('/api' + path, () => HttpResponse.json({ ...initial, revision: 3, draft: comparedDraft(), currentQuote: quoted, quoteSnapshot: quoted })),
    http.put('/api' + path, async () => { await gate; return HttpResponse.json({ code: 'AGREEMENT_CONFLICT', message: 'Another revision was saved.' }, { status: 409 }); }));
  renderApp(path);
  await screen.findByLabelText('Included per unit');
  await userEvent.type(screen.getByLabelText('Description'), ' changed');
  await userEvent.click(button('Save agreement'));
  await userEvent.click(screen.getByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText('₹80.75 per sq ft before GST')).toBeTruthy();
  release(); await screen.findByText('Another revision was saved.');
  expect(screen.getByLabelText('Included per unit')).toHaveProperty('value', '80.75');
  expect(within(comparison()).getByText(comparedWording.replace(/\n/g, ' ')).textContent).toBe(comparedWording);
});

it('uses a booked agreement snapshot for the comparison without restoring edit controls', async () => {
  const snapshot = comparedQuote(), latest = sampleQuotation({ tiers: q.tiers.map(tier => ({ ...tier, specs: [{ label: 'Changed wording', value: 'New current wording ₹999 per unit.' }] })) });
  server.use(http.get('/api' + path, () => HttpResponse.json({ ...initial, revision: 3, draft: comparedDraft(), editable: false, currentQuote: { ...latest, booking: { id: 'a', bookingNo: 'B1', stage: 'booked' } }, quoteSnapshot: snapshot })));
  renderApp(path);
  await userEvent.click(await screen.findByText('Compare package wording', { exact: true }));
  expect(within(comparison()).getByText(comparedWording.replace(/\n/g, ' ')).textContent).toBe(comparedWording);
  expect(within(comparison()).queryByText('New current wording ₹999 per unit.')).toBeNull();
  expect(screen.queryByLabelText('Included per unit')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save agreement' })).toBeNull();
});

it('review M-11: a works agreement reads Trade works, and an open works quote is not listed', async () => {
  const works = { ...q, id: 'works-signed', docNo: 'QT/26-27/0091', kind: 'works', leadName: 'Mrs W. Works (fictional)', latest: true };
  const open = { ...q, id: 'works-open', docNo: 'QT/26-27/0092', kind: 'works', leadName: 'Mr O. Open (fictional)', latest: true };
  server.use(
    http.get('/api/agreements', () => HttpResponse.json([{ quotationId: works.id, revision: 0, savedAt: '2026-12-20', taxablePaise: 25_000_000, tier: null, signedCopyOnFile: true }])),
    http.get('/api/quotations', () => HttpResponse.json([works, open])),
  );
  const { container } = renderApp('/agreements');
  expect(await screen.findByText('Signed copy · Trade works')).toBeTruthy();
  expect(container.textContent).not.toContain('undefined');
  expect(screen.queryByText('Mr O. Open (fictional)')).toBeNull();
});
