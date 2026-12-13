import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { renderWithQuery } from '../../test-utils';
import { ItemDrawer } from './ItemsPage';
import type { Item } from './types';

const server = setupServer();
const item: Item = {
  id: newId(),
  code: 'BAG-1',
  name: 'Fictional supply',
  category: 'material',
  uom: 'bag',
  gstBps: 1800,
  hsnSac: null,
  reorderLevel: null,
  active: true,
  createdAt: '2026-12-01',
};
let patches: Record<string, unknown>[] = [];
let savedUnit = 'bag';
let locked = true;
let unavailable = false;
const close = vi.fn();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'fictional-token', refreshToken: 'fictional-refresh' });
  patches = [];
  savedUnit = 'bag';
  locked = true;
  unavailable = false;
  close.mockClear();
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner', '00000000-0000-4000-8000-000000000001'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/items/:id', () =>
      unavailable
        ? HttpResponse.json({ code: 'TEMPORARY', message: 'Saved unit unavailable' }, { status: 503 })
        : HttpResponse.json({ ...item, uom: savedUnit, unitLocked: locked, vendors: [], stock: [] }),
    ),
    http.patch('/api/items/:id', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      if (locked && body.uom !== undefined && body.uom !== savedUnit)
        return HttpResponse.json(
          {
            code: 'ITEM_UNIT_IN_USE',
            message: 'Records already use ' + savedUnit,
          },
          { status: 409 },
        );
      return HttpResponse.json({ ...item, uom: savedUnit, ...body });
    }),
  );
});
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

it('protects the saved unit while other fields of a referenced item remain editable', async () => {
  const linked = { ...item, unitLocked: true };
  renderWithQuery(<ItemDrawer item={linked} onClose={close} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', false));
  expect(screen.getByLabelText('Unit')).toHaveProperty('disabled', true);
  expect(screen.getByText(/Create another item for a different unit/)).toBeTruthy();
  await userEvent.type(screen.getByLabelText('Name'), ' updated');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(patches).toEqual([{ name: 'Fictional supply updated' }]);
});

it('uses only a fresh unit on explicit recovery without discarding other edits or overwriting stale fields', async () => {
  renderWithQuery(<ItemDrawer item={item} onClose={close} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', false));
  const unit = screen.getByLabelText('Unit');
  await userEvent.clear(unit);
  await userEvent.type(unit, 'kg');
  await userEvent.type(screen.getByLabelText('Name'), ' updated');
  savedUnit = 'box';
  await save();
  const retry = await screen.findByRole('button', { name: 'Use saved unit' });
  expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', true);
  unavailable = true;
  await userEvent.click(retry);
  await waitFor(() => expect(retry).toHaveProperty('disabled', false));
  expect(unit).toHaveProperty('value', 'kg');
  expect(close).not.toHaveBeenCalled();
  unavailable = false;
  await userEvent.click(retry);
  await waitFor(() => expect(unit).toHaveProperty('value', 'box'));
  expect(unit).toHaveProperty('disabled', true);
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Fictional supply updated');
  expect(patches).toHaveLength(1);
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(patches[1]).toEqual({ name: 'Fictional supply updated' });
});

it('allows a unit correction for an unused item', async () => {
  locked = false;
  renderWithQuery(<ItemDrawer item={item} onClose={close} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', false));
  const unit = screen.getByLabelText('Unit');
  await userEvent.clear(unit);
  await userEvent.type(unit, 'box');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(patches).toEqual([{ uom: 'box' }]);
});
