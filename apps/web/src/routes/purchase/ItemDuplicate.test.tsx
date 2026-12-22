import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { ItemDrawer } from './ItemsPage';

const server = setupServer();
const DUP = 'PPC Cement 50kg has nearly the same name. Use that item, or create this one only if it is different.';
let bodies: Array<Record<string, unknown>> = [];
const close = vi.fn();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'fictional-token', refreshToken: 'fictional-refresh' });
  bodies = [];
  close.mockClear();
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner', '00000000-0000-4000-8000-000000000001'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/items', () => HttpResponse.json([])),
    http.post('/api/items', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      if (!body.confirmDuplicate)
        return HttpResponse.json({ code: 'ITEM_POSSIBLE_DUPLICATE', message: DUP, details: { matches: [{ id: 'i1', code: 'CEM-PPC', name: 'PPC Cement 50kg' }] } }, { status: 409 });
      return HttpResponse.json({ id: 'i2', ...body, active: true, createdAt: '2026-12-22' }, { status: 201 });
    }),
  );
});

async function fill() {
  renderWithQuery(<ItemDrawer onClose={close} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add item' })).toHaveProperty('disabled', false));
  await userEvent.type(screen.getByLabelText('Name'), 'PPC cement, 50 kg');
  await userEvent.type(screen.getByLabelText(/^Code/), 'CEM-PPC-2');
  await userEvent.type(screen.getByLabelText(/^Unit/), 'bag');
  await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
}

it('warns about a likely duplicate item once and creates it anyway when asked', async () => {
  await fill();
  const dialog = await screen.findByRole('dialog', { name: 'This may be an item you already have' });
  expect(within(dialog).getByText(DUP)).toBeTruthy();
  expectEachMessageOnce(document.body);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Create anyway' }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({ name: 'PPC cement, 50 kg', confirmDuplicate: true });
});

it('goes back to the drawer and keeps the entries', async () => {
  await fill();
  const dialog = await screen.findByRole('dialog', { name: 'This may be an item you already have' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
  expect(screen.queryByRole('dialog', { name: 'This may be an item you already have' })).toBeNull();
  expect(screen.queryByText(DUP)).toBeNull();
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'PPC cement, 50 kg');
  expect(bodies).toHaveLength(1);
});
