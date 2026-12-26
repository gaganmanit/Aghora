import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';

/** Pass 11, 4.2 (research R2, U5, U10): the new supervisor gets a site, and the office sees who has signed in. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const row = (over: Record<string, unknown>) => ({
  id: crypto.randomUUID(),
  name: 'Ravi (fictional)',
  phone: '9800000050',
  ssoUsername: null,
  email: null,
  role: 'supervisor',
  active: true,
  totpEnabled: false,
  projectIds: [],
  lastSignInAt: null,
  createdAt: '2026-12-20T05:00:00.000Z',
  ...over,
});

function handlers(users: unknown[], onCreate?: (body: unknown) => void) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/users', () => HttpResponse.json(users)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.post('/api/users', async ({ request }) => {
      const body = await request.json();
      onCreate?.(body);
      return HttpResponse.json(row({ ...(body as object), id: crypto.randomUUID() }), { status: 201 });
    }),
  );
}

describe('Users: a new supervisor', () => {
  it('the new supervisor form assigns projects', async () => {
    let sent: Record<string, unknown> | undefined;
    handlers([], (b) => (sent = b as Record<string, unknown>));
    renderApp('/users');
    await userEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Ravi (fictional)');
    await userEvent.type(within(dialog).getByLabelText('Phone (login)'), '+91 98000 00050');
    await userEvent.type(within(dialog).getByLabelText('Password'), 'user-pass-123');
    // The role starts as supervisor, so the sites show.
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Shivaji Nagar Villa/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create user' }));
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent).toMatchObject({ role: 'supervisor', projectIds: [PROJECT.id] });
    expectEachMessageOnce(document.body);
  });

  it('an office role does not pick sites', async () => {
    handlers([]);
    renderApp('/users');
    await userEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: /Shivaji Nagar Villa/ })).toBeTruthy();
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'accountant');
    expect(within(dialog).queryByRole('checkbox', { name: /Shivaji Nagar Villa/ })).toBeNull();
  });

  it('Never signed in shows', async () => {
    handlers([row({ name: 'Ravi (fictional)' }), row({ name: 'Sunil (fictional)', phone: '9800000051', lastSignInAt: '2026-12-24T06:30:00.000Z' })]);
    renderApp('/users');
    expect(await screen.findByText('Never signed in')).toBeTruthy();
    expect(screen.getByText('Last signed in 24 Dec 2026')).toBeTruthy();
  });
});
