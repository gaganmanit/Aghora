import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTokens, setTokens } from '../api';
import { user } from '../test-fixtures';
import { renderApp } from '../test-utils';

const server = setupServer(
  http.get('/api/projects', () => HttpResponse.json([])),
  http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  http.get('/api/approvals/inbox', () => HttpResponse.json([])),
  http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
  http.get('/api/:module/summary', () => new HttpResponse(null, { status: 403 })),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const SSO_OWNER = { ...user('owner'), name: 'Gaggan', phone: null, ssoUsername: 'gagan' };

/** Renders /sso as the browser would after the SSO redirect, address bar included. */
function landOnSso(fragment: string) {
  window.history.replaceState(null, '', `/sso${fragment}`);
  return renderApp(`/sso${fragment}`);
}

describe('/sso (owner SSO landing)', () => {
  it('exchanges the code from the fragment, stores the tokens, clears the fragment and opens the dashboard', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post('/api/auth/sso/exchange', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ accessToken: 'sso-access', refreshToken: 'sso-refresh', user: SSO_OWNER });
      }),
      http.get('/api/me', () => HttpResponse.json(SSO_OWNER)),
    );
    landOnSso('#code=abc123');
    expect(await screen.findByRole('heading', { name: 'Welcome, Gaggan' })).toBeTruthy();
    expect(bodies).toEqual([{ code: 'abc123' }]);
    expect(getTokens()).toEqual({ accessToken: 'sso-access', refreshToken: 'sso-refresh' });
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('abc123');
  });

  it('revokes a different session already stored in the browser before storing the new one', async () => {
    setTokens({ accessToken: 'staff-access', refreshToken: 'staff-refresh' });
    const logouts: unknown[] = [];
    server.use(
      http.post('/api/auth/logout', async ({ request }) => {
        logouts.push(await request.json());
        return new HttpResponse(null, { status: 204 });
      }),
      http.post('/api/auth/sso/exchange', () =>
        HttpResponse.json({ accessToken: 'sso-access', refreshToken: 'sso-refresh', user: SSO_OWNER }),
      ),
      http.get('/api/me', () => HttpResponse.json(SSO_OWNER)),
    );
    landOnSso('#code=swap-1');
    await waitFor(() => expect(getTokens()?.refreshToken).toBe('sso-refresh'));
    expect(logouts).toEqual([{ refreshToken: 'staff-refresh' }]);
    expect(getTokens()).toEqual({ accessToken: 'sso-access', refreshToken: 'sso-refresh' });
  });

  it('still signs in when revoking the old session fails', async () => {
    setTokens({ accessToken: 'staff-access', refreshToken: 'staff-refresh' });
    server.use(
      http.post('/api/auth/logout', () => HttpResponse.json({}, { status: 500 })),
      http.post('/api/auth/sso/exchange', () =>
        HttpResponse.json({ accessToken: 'sso-access', refreshToken: 'sso-refresh', user: SSO_OWNER }),
      ),
      http.get('/api/me', () => HttpResponse.json(SSO_OWNER)),
    );
    landOnSso('#code=swap-2');
    await waitFor(() => expect(getTokens()?.refreshToken).toBe('sso-refresh'));
  });

  it('shows an error with a link back to sign-in when the code is refused, and stores nothing', async () => {
    server.use(
      http.post('/api/auth/sso/exchange', () =>
        HttpResponse.json({ code: 'INVALID_CODE', message: 'This sign-in link has expired or was already used' }, { status: 401 }),
      ),
    );
    landOnSso('#code=used-code');
    expect((await screen.findByRole('alert')).textContent).toMatch(/SSO sign-in failed.*expired or was already used/);
    expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe('/login');
    expect(getTokens()).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('shows an error when there is no code', async () => {
    landOnSso('');
    expect((await screen.findByRole('alert')).textContent).toMatch(/SSO sign-in failed/);
    expect(getTokens()).toBeNull();
  });
});

describe('login page and the SSO', () => {
  it('shows the owner SSO link when the server says SSO is enabled', async () => {
    server.use(http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: true })));
    renderApp('/login');
    const link = await screen.findByRole('link', { name: 'Owner: sign in with urjaai SSO' });
    expect(link.getAttribute('href')).toBe('/api/auth/sso');
  });

  it('starts the SSO sign-in on the address the server names', async () => {
    const url = 'https://erp.sso.example/api/auth/sso?app=1';
    server.use(http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: true, url })));
    renderApp('/login');
    const link = await screen.findByRole('link', { name: 'Owner: sign in with urjaai SSO' });
    expect(link.getAttribute('href')).toBe(url);
  });

  it('hides the SSO link when SSO is disabled', async () => {
    let asked = false;
    server.use(http.get('/api/auth/sso/enabled', () => ((asked = true), HttpResponse.json({ enabled: false }))));
    renderApp('/login');
    expect(await screen.findByLabelText('Phone number')).toBeTruthy();
    await waitFor(() => expect(asked).toBe(true));
    expect(screen.queryByRole('link', { name: /urjaai SSO/ })).toBeNull();
  });

  it('hides the SSO link when the check fails', async () => {
    let asked = false;
    server.use(http.get('/api/auth/sso/enabled', () => ((asked = true), HttpResponse.json({}, { status: 500 }))));
    renderApp('/login');
    await waitFor(() => expect(asked).toBe(true));
    expect(screen.queryByRole('link', { name: /urjaai SSO/ })).toBeNull();
  });

  it('explains a failed SSO sign-in on /login?sso=failed', async () => {
    server.use(http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: true })));
    renderApp('/login?sso=failed');
    expect((await screen.findByRole('alert')).textContent).toBe('SSO sign-in failed. Staff sign in with phone and password.');
  });

  it('shows no SSO error on a plain /login', async () => {
    server.use(http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: true })));
    renderApp('/login');
    await screen.findByRole('link', { name: 'Owner: sign in with urjaai SSO' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
