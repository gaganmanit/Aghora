import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 11, 1.4: an empty item list offers the starter list from the screen. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const STARTERS = [
  { code: 'CEM-OPC53', name: 'OPC 53 grade cement', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 2800, alreadyThere: false },
  { code: 'STL-TMT8', name: 'TMT bar 8 mm', category: 'material', uom: 'kg', hsnSac: '7214', gstBps: 1800, alreadyThere: true },
];
let items: unknown[] = [];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  items = [];
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/items', () => HttpResponse.json(items)),
    http.get('/api/items/starter', () => HttpResponse.json({ items: STARTERS })),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
  );
});

describe('starter item list', () => {
  it('an empty list offers the starter list, not a command', async () => {
    let pressed = 0;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.post('/api/items/starter', () => {
        pressed += 1;
        items = [{ id: '00000000-0000-4000-8000-0000000000c1', code: 'CEM-OPC53', name: 'OPC 53 grade cement', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 2800, reorderLevel: null, active: true }];
        return HttpResponse.json({ added: 1 });
      }),
    );
    renderApp('/items');
    expect(await screen.findByText('No items yet. Load the starter list (cement, steel, sand and more), or add the materials you buy.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/seed-items/);
    await userEvent.click(screen.getByRole('button', { name: 'Load starter list' }));
    const dialog = await screen.findByRole('dialog', { name: 'Load the starter list' });
    expect(within(dialog).getByText('OPC 53 grade cement')).toBeTruthy();
    expect(within(dialog).getByText(/bag · 28% GST/)).toBeTruthy();
    expect(within(dialog).getByText('Already there')).toBeTruthy();
    expect(within(dialog).getByText('GST rates: CA to confirm.')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 item' }));
    await waitFor(() => expect(pressed).toBe(1));
    expect(await screen.findByText('OPC 53 grade cement')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('each message once', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.post('/api/items/starter', () => HttpResponse.json({ code: 'FORBIDDEN', message: 'You do not have permission to do this.' }, { status: 403 })),
    );
    renderApp('/items');
    await userEvent.click(await screen.findByRole('button', { name: 'Load starter list' }));
    const dialog = await screen.findByRole('dialog', { name: 'Load the starter list' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 item' }));
    expect(await within(dialog).findByText('You do not have permission to do this.')).toBeTruthy();
    expectEachMessageOnce(document.body);
  });

  it('a manager is not offered the starter list', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
    renderApp('/items');
    expect(await screen.findByText(/No items yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load starter list' })).toBeNull();
  });
});
