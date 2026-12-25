import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTokens, setTokens } from '../api';
import { user } from '../test-fixtures';
import { renderApp } from '../test-utils';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  server.use(http.get('/api/auth/email/enabled', () => HttpResponse.json({ enabled: true })));
});

const refuse = (code: string, message: string, status = 401) => HttpResponse.json({ code, message }, { status });

describe('sign-in page with an emailed code', () => {
  it('sends a code, shows a wrong one, asks for the authenticator code, then signs in', async () => {
    const asked: unknown[] = [];
    const tried: { requestId: string; code: string; totp?: string }[] = [];
    server.use(
      http.post('/api/auth/email/code', async ({ request }) => {
        asked.push(await request.json());
        return HttpResponse.json({ requestId: `r${asked.length}` });
      }),
      http.post('/api/auth/email/verify', async ({ request }) => {
        const body = (await request.json()) as (typeof tried)[number];
        tried.push(body);
        if (body.code !== '123456') return refuse('INVALID_CODE', 'This code is not right');
        if (!body.totp) return refuse('TOTP_REQUIRED', 'Enter the code');
        return HttpResponse.json({ accessToken: 'a', refreshToken: 'r', user: user('manager') });
      }),
      http.get('/api/me', () => HttpResponse.json(user('manager'))),
    );
    renderApp('/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Email me a code' }));
    await userEvent.type(screen.getByLabelText('Email'), 'me@x.in');
    await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.type(await screen.findByLabelText('Code from the email'), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This code is not right');

    await userEvent.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/New code sent/);
    await userEvent.type(screen.getByLabelText('Code from the email'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.type(await screen.findByLabelText('Authenticator code'), '654321');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(getTokens()).toEqual({ accessToken: 'a', refreshToken: 'r' }));
    expect(asked).toEqual([{ email: 'me@x.in' }, { email: 'me@x.in' }]);
    expect(tried.at(-1)).toMatchObject({ requestId: 'r2', code: '123456', totp: '654321' });
  });

  it('goes back to phone and password, and hides the button when the server has it off', async () => {
    const view = renderApp('/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Email me a code' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use phone and password' }));
    expect(screen.getByLabelText('Phone number')).toBeTruthy();
    view.unmount();

    let calls = 0;
    server.use(http.get('/api/auth/email/enabled', () => (calls++, HttpResponse.json({ enabled: false }))));
    renderApp('/login');
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.queryByRole('button', { name: 'Email me a code' })).toBeNull();
  });
});

describe('My account: sign in with email', () => {
  it('lets the SSO owner add an email, without a password, by typing the code', async () => {
    setTokens({ accessToken: 't', refreshToken: 'r' });
    let me = { ...user('owner'), phone: null, ssoUsername: 'gagan', email: null as string | null };
    const bodies: unknown[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(me)),
      http.post('/api/auth/email/change', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ requestId: 'r1' });
      }),
      http.post('/api/auth/email/confirm', async ({ request }) => {
        bodies.push(await request.json());
        me = { ...me, email: 'me@x.in' };
        return HttpResponse.json(me);
      }),
    );
    renderApp('/account');
    await userEvent.type(await screen.findByLabelText('Your email'), 'me@x.in');
    expect(screen.queryByLabelText('Your ERP password')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await userEvent.type(await screen.findByLabelText('Code from the email'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Save email' }));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Change email' })).toBeTruthy();
    expect(bodies).toEqual([{ email: 'me@x.in' }, { requestId: 'r1', code: '123456' }]);
  });

  it('asks a user with an ERP password for it', async () => {
    setTokens({ accessToken: 't', refreshToken: 'r' });
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user('manager'), email: null })),
      http.post('/api/auth/email/change', () => refuse('INVALID_CREDENTIALS', 'Your password is not correct')),
    );
    renderApp('/account');
    await userEvent.type(await screen.findByLabelText('Your email'), 'me@x.in');
    await userEvent.type(screen.getByLabelText('Your ERP password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText('Your password is not correct')).toBeTruthy();
  });
});
