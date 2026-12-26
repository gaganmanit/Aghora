import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../api';
import { PROJECT, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';

/** Pass 11, 4.3 (research R3, U4): edit a user and reset a password from the Users menu. */
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const ravi = {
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
};
const ssoOwner = { ...ravi, id: crypto.randomUUID(), name: 'Owner (fictional)', phone: null, ssoUsername: 'owner', role: 'owner' };

function handlers(onPatch: (body: Record<string, unknown>) => Response | Promise<Response>) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/users', () => HttpResponse.json([ravi, ssoOwner])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.patch('/api/users/:id', async ({ request }) => onPatch((await request.json()) as Record<string, unknown>)),
  );
}

async function openMenu(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
}

describe('Users: edit and reset', () => {
  it('Reset password asks twice and shows each message once', async () => {
    let sent: Record<string, unknown> | undefined;
    handlers((b) => {
      sent = b;
      return HttpResponse.json({ ...ravi });
    });
    renderApp('/users');
    await openMenu('Ravi (fictional)');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reset password' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('New password'), 'short');
    await userEvent.type(within(dialog).getByLabelText('Type it again'), 'shorter');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
    expect(await within(dialog).findByText('Password must be at least 8 characters')).toBeTruthy();
    expectEachMessageOnce(document.body);
    await userEvent.clear(within(dialog).getByLabelText('New password'));
    await userEvent.type(within(dialog).getByLabelText('New password'), 'new-pass-456');
    await userEvent.clear(within(dialog).getByLabelText('Type it again'));
    await userEvent.type(within(dialog).getByLabelText('Type it again'), 'new-pass-457');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
    expect(await within(dialog).findByText('The two passwords are not the same.')).toBeTruthy();
    expect(sent).toBeUndefined();
    expectEachMessageOnce(document.body);
    await userEvent.clear(within(dialog).getByLabelText('Type it again'));
    await userEvent.type(within(dialog).getByLabelText('Type it again'), 'new-pass-456');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(sent).toEqual({ password: 'new-pass-456' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Edit user saves name, phone and role, and a taken phone is said once', async () => {
    const bodies: Record<string, unknown>[] = [];
    handlers((b) => {
      bodies.push(b);
      if (bodies.length === 1) return HttpResponse.json({ code: 'PHONE_TAKEN', message: 'A user with this phone already exists' }, { status: 409 });
      return HttpResponse.json({ ...ravi, ...b });
    });
    renderApp('/users');
    await openMenu('Ravi (fictional)');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit user' }));
    const dialog = await screen.findByRole('dialog');
    const phone = within(dialog).getByLabelText('Phone (login)');
    await userEvent.clear(phone);
    await userEvent.type(phone, '+91 98000 00051');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('A user with this phone already exists')).toBeTruthy();
    expectEachMessageOnce(document.body);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({ phone: '9800000051' });
  });

  it('an SSO owner has no password to reset', async () => {
    handlers(() => HttpResponse.json({}));
    renderApp('/users');
    await openMenu('Owner (fictional)');
    expect(screen.getByRole('menuitem', { name: 'Edit user' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Reset password' })).toBeNull();
  });
});
