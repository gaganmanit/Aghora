import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { ItemDrawer } from './ItemsPage';
import type { Item } from './types';
const server = setupServer();
const owner = user('owner');
const initial: Item & { editRevision: string; unitLocked: boolean } = {
  id: newId(),
  code: 'REVIEW-BAG',
  name: 'Fictional original cement',
  category: 'material',
  uom: 'bag',
  hsnSac: null,
  gstBps: 1800,
  reorderLevel: '10.000',
  active: true,
  createdAt: '2026-12-01',
  editRevision: 'sha256-' + 'a'.repeat(64),
  unitLocked: true,
};
let saved = { ...initial },
  current = owner,
  unavailable = false,
  wrongId = false,
  lostSave = false;
let patches: { body: Record<string, unknown>; revision: string | null; operator: string | null }[] = [];
let delayRead: Promise<void> | null = null;
const close = vi.fn();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'fictional-item-token', refreshToken: 'fictional-item-refresh' });
  saved = { ...initial };
  current = owner;
  unavailable = false;
  wrongId = false;
  lostSave = false;
  patches = [];
  delayRead = null;
  close.mockClear();
  server.use(
    http.get('/api/me', () => HttpResponse.json(current)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/items/:id', async () => {
      const result = { ...saved, id: wrongId ? newId() : saved.id, vendors: [], stock: [] };
      if (delayRead) await delayRead;
      return unavailable
        ? HttpResponse.json({ code: 'TEMPORARY', message: 'Saved item unavailable' }, { status: 503 })
        : HttpResponse.json(result);
    }),
    http.patch('/api/items/:id', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>,
        revision = request.headers.get('if-match'),
        operator = request.headers.get('x-expected-operator-id');
      patches.push({ body, revision, operator });
      if (revision !== JSON.stringify(saved.editRevision))
        return HttpResponse.json({ code: 'ITEM_CHANGED', message: 'This item changed. Check the saved item.' }, { status: 409 });
      saved = { ...saved, ...body, editRevision: 'sha256-' + 'c'.repeat(64) };
      return lostSave
        ? HttpResponse.json({ code: 'TEMPORARY', message: 'Save response interrupted' }, { status: 503 })
        : HttpResponse.json(saved);
    }),
  );
});
function mount() {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, owner);
  const tree = (item = initial) => (
    <QueryClientProvider client={qc}>
      <ItemDrawer item={item} onClose={close} />
    </QueryClientProvider>
  );
  const rendered = render(tree());
  return { qc, ...rendered, tree };
}
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
async function changeGst() {
  await screen.findByRole('option', { name: '12%' });
  await userEvent.selectOptions(screen.getByLabelText('GST rate'), '1200');
}
async function stale() {
  await changeGst();
  saved = { ...saved, name: 'Fictional corrected cement', gstBps: 500, active: false, editRevision: 'sha256-' + 'b'.repeat(64) };
  await save();
  return screen.findByRole('button', { name: 'Check saved item' });
}
it('requires explicit read and adoption after a stale GST edit without reactivating or restoring untouched names', async () => {
  mount();
  await userEvent.type(screen.getByLabelText('HSN/SAC'), '2523');
  const check = await stale();
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', true);
  await userEvent.click(check);
  const review = await screen.findByRole('region', { name: 'Saved item review' });
  expect(within(review).getByText('Fictional corrected cement')).toBeTruthy();
  expect(patches).toHaveLength(1);
  await userEvent.click(within(review).getByRole('button', { name: 'Keep my changes' }));
  expect(screen.getByLabelText('Name')).toHaveProperty('value', saved.name);
  expect(screen.getByLabelText('GST rate')).toHaveProperty('value', '1200');
  expect(screen.getByLabelText('HSN/SAC')).toHaveProperty('value', '2523');
  expect(screen.getByRole('checkbox', { name: /^Active/ })).toHaveProperty('checked', false);
  expect(patches).toHaveLength(1);
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(patches[1]).toEqual({
    body: { hsnSac: '2523', gstBps: 1200 },
    revision: JSON.stringify('sha256-' + 'b'.repeat(64)),
    operator: owner.id,
  });
});
it('keeps local fields through a failed or wrong-item check and does not save on recovery', async () => {
  mount();
  const check = await stale();
  unavailable = true;
  await userEvent.click(check);
  await screen.findByText('Saved item unavailable');
  expect(screen.getByLabelText('GST rate')).toHaveProperty('value', '1200');
  unavailable = false;
  wrongId = true;
  await userEvent.click(check);
  await screen.findByText(/Someone else changed this item/);
  expect(screen.queryByRole('region', { name: 'Saved item review' })).toBeNull();
  wrongId = false;
  await userEvent.click(check);
  await screen.findByRole('region', { name: 'Saved item review' });
  expect(patches).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();
});
it('blocks a changed item prop without retargeting the original open editor', async () => {
  const r = mount();
  await changeGst();
  r.rerender(r.tree({ ...initial, id: newId(), name: 'Different fictional item' }));
  await screen.findByText('This editor belongs to another item');
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', true);
  expect(patches).toHaveLength(0);
  r.rerender(r.tree());
  await userEvent.click(await screen.findByRole('button', { name: 'Check saved item' }));
  const review = await screen.findByRole('region', { name: 'Saved item review' });
  await userEvent.click(within(review).getByRole('button', { name: 'Keep my changes' }));
  expect(screen.getByLabelText('GST rate')).toHaveProperty('value', '1200');
  expect(patches).toHaveLength(0);
});
it('hides an in-flight saved comparison after account changes and requires a fresh check on restoration', async () => {
  const r = mount(),
    check = await stale();
  let release!: () => void;
  delayRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  await userEvent.click(check);
  await act(async () => {
    r.qc.setQueryData(ME_KEY, user('owner'));
  });
  release();
  await screen.findAllByText(/This item was opened by a different login/);
  expect(screen.queryByRole('region', { name: 'Saved item review' })).toBeNull();
  await act(async () => {
    r.qc.setQueryData(ME_KEY, owner);
  });
  delayRead = null;
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Check saved item' }));
  await screen.findByRole('region', { name: 'Saved item review' });
  expect(patches).toHaveLength(1);
});
it('checks the actual signed-in editor before posting rather than trusting a stale cached owner', async () => {
  mount();
  await changeGst();
  current = user('owner');
  await save();
  await screen.findAllByText(/This item was opened by a different login/);
  expect(patches).toHaveLength(0);
  expect(close).not.toHaveBeenCalled();
});
it('reviews a saved-but-interrupted patch without automatically sending it again', async () => {
  mount();
  await changeGst();
  lostSave = true;
  await save();
  const check = await screen.findByRole('button', { name: 'Check saved item' });
  expect(saved.gstBps).toBe(1200);
  lostSave = false;
  await userEvent.click(check);
  const review = await screen.findByRole('region', { name: 'Saved item review' });
  await userEvent.click(within(review).getByRole('button', { name: 'Use saved item' }));
  expect(screen.getByLabelText('GST rate')).toHaveProperty('value', '1200');
  expect(patches).toHaveLength(1);
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(patches).toHaveLength(1);
});
