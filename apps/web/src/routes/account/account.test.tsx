import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTokens, setTokens } from '../../api';
import { user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'refresh-1' });
});

function serveMe(role: 'owner' | 'manager', totpEnabled = false) {
  let me = { ...user(role), totpEnabled };
  server.use(http.get('/api/me', () => HttpResponse.json(me)));
  return (patch: Partial<typeof me>) => (me = { ...me, ...patch });
}

describe('My account', () => {
  it('blocks the password change when the confirmation differs', async () => {
    serveMe('manager');
    let posted = false;
    server.use(http.post('/api/auth/password', () => ((posted = true), HttpResponse.json({ revoked: 0 }))));
    renderApp('/account');
    await userEvent.type(await screen.findByLabelText('Current password'), 'old-password-1');
    await userEvent.type(screen.getByLabelText('New password'), 'new-password-2');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'new-password-3');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The two passwords do not match')).toBeTruthy();
    expect(posted).toBe(false);
  });

  it('changes the password and shows API errors', async () => {
    serveMe('manager');
    const bodies: unknown[] = [];
    server.use(
      http.post('/api/auth/password', async ({ request }) => {
        bodies.push(await request.json());
        return bodies.length === 1
          ? HttpResponse.json({ code: 'INVALID_CREDENTIALS', message: 'Your password is not correct' }, { status: 401 })
          : HttpResponse.json({ revoked: 1 });
      }),
    );
    renderApp('/account');
    const fill = async () => {
      await userEvent.type(await screen.findByLabelText('Current password'), 'old-password-1');
      await userEvent.type(screen.getByLabelText('New password'), 'new-password-2');
      await userEvent.type(screen.getByLabelText('Confirm new password'), 'new-password-2');
      await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    };
    await fill();
    expect(await screen.findByText('Your password is not correct')).toBeTruthy();
    await userEvent.clear(screen.getByLabelText('Current password'));
    await userEvent.clear(screen.getByLabelText('New password'));
    await userEvent.clear(screen.getByLabelText('Confirm new password'));
    await fill();
    expect(await screen.findByText(/Password changed/)).toBeTruthy();
    expect(screen.getByText(/within 15 minutes/)).toBeTruthy();
    expect(bodies[1]).toEqual({ currentPassword: 'old-password-1', newPassword: 'new-password-2' });
  });

  it('refreshes an expired access token, retries the password change and stays signed in', async () => {
    serveMe('manager');
    const auth: Array<string | null> = [];
    let refreshes = 0;
    server.use(
      http.post('/api/auth/password', ({ request }) => {
        auth.push(request.headers.get('authorization'));
        return auth.length === 1
          ? HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Sign in required' }, { status: 401 })
          : HttpResponse.json({ revoked: 1 });
      }),
      http.post('/api/auth/refresh', () => {
        refreshes++;
        return HttpResponse.json({ accessToken: 'fresh', refreshToken: 'refresh-2' });
      }),
    );
    renderApp('/account');
    await userEvent.type(await screen.findByLabelText('Current password'), 'old-password-1');
    await userEvent.type(screen.getByLabelText('New password'), 'new-password-2');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'new-password-2');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/Password changed/)).toBeTruthy();
    expect(refreshes).toBe(1);
    expect(auth).toEqual(['Bearer t', 'Bearer fresh']);
    expect(getTokens()).toEqual({ accessToken: 'fresh', refreshToken: 'refresh-2' });
  });

  it('turns on two-step sign-in: setup, then enable with code and password', async () => {
    const setMe = serveMe('owner');
    let enable: unknown;
    server.use(
      http.post('/api/auth/totp/setup', () =>
        HttpResponse.json({ secret: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/Aghora:9999999999?secret=JBSWY3DPEHPK3PXP' }),
      ),
      http.post('/api/auth/totp/enable', async ({ request }) => {
        enable = await request.json();
        setMe({ totpEnabled: true });
        return HttpResponse.json({});
      }),
    );
    renderApp('/account');
    expect(await screen.findByText(/We recommend turning this on/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on two-step sign-in' }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    expect(await screen.findByAltText('QR code for your authenticator app')).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/6-digit code/), '123456');
    await userEvent.type(screen.getByLabelText('Your password'), 'old-password-1');
    await userEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(enable).toEqual({ code: '123456', password: 'old-password-1' }));
    expect(await screen.findByText('On')).toBeTruthy();
    expect(screen.queryByText(/We recommend/)).toBeNull();
  });

  it('turns off two-step sign-in with code and password', async () => {
    const setMe = serveMe('manager', true);
    let disable: unknown;
    server.use(
      http.post('/api/auth/totp/disable', async ({ request }) => {
        disable = await request.json();
        setMe({ totpEnabled: false });
        return HttpResponse.json({});
      }),
    );
    renderApp('/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off two-step sign-in' }));
    await userEvent.type(screen.getByLabelText(/6-digit code/), '654321');
    await userEvent.type(screen.getByLabelText('Your password'), 'pw-pw-pw-pw');
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(disable).toEqual({ code: '654321', password: 'pw-pw-pw-pw' }));
    expect(await screen.findByText('Off')).toBeTruthy();
  });

  it('shows "You can sign in with urjaai SSO" instead of the password and two-step sections for an SSO owner', async () => {
    serveMe('owner');
    server.use(http.get('/api/me', () => HttpResponse.json({ ...user('owner'), phone: null, ssoUsername: 'gagan' })));
    renderApp('/account');
    expect(await screen.findByText(/You can sign in with urjaai SSO/)).toBeTruthy();
    expect(screen.getByText('gagan')).toBeTruthy();
    expect(screen.queryByText('Change password')).toBeNull();
    expect(screen.queryByText('Two-step sign-in')).toBeNull();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });
});
