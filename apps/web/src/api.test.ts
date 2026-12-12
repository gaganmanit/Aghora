import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { api, ApiError, getTokens, login, setTokens } from './api';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'old', refreshToken: 'r1' });
});

const unauthorized = () => HttpResponse.json({ code: 'INVALID_TOKEN', message: 'expired' }, { status: 401 });

describe('api()', () => {
  it('sends the bearer token and returns JSON', async () => {
    server.use(
      http.get('/api/ping', ({ request }) => HttpResponse.json({ auth: request.headers.get('authorization') })),
    );
    expect(await api('/api/ping')).toEqual({ auth: 'Bearer old' });
  });

  it('refreshes once after a 401 and retries with the new token', async () => {
    let refreshes = 0;
    server.use(
      http.get('/api/data', ({ request }) =>
        request.headers.get('authorization') === 'Bearer new' ? HttpResponse.json({ ok: true }) : unauthorized(),
      ),
      http.post('/api/auth/refresh', async ({ request }) => {
        refreshes++;
        expect(await request.json()).toEqual({ refreshToken: 'r1' });
        return HttpResponse.json({ accessToken: 'new', refreshToken: 'r2' });
      }),
    );
    expect(await api('/api/data')).toEqual({ ok: true });
    expect(refreshes).toBe(1);
    expect(getTokens()).toEqual({ accessToken: 'new', refreshToken: 'r2' });
  });

  it('logs out when the retry is also a 401', async () => {
    server.use(
      http.get('/api/data', unauthorized),
      http.post('/api/auth/refresh', () => HttpResponse.json({ accessToken: 'new', refreshToken: 'r2' })),
    );
    await expect(api('/api/data')).rejects.toMatchObject({ status: 401 });
    expect(getTokens()).toBeNull();
  });

  it('logs out when the refresh is rejected', async () => {
    server.use(
      http.get('/api/data', unauthorized),
      http.post('/api/auth/refresh', () =>
        HttpResponse.json({ code: 'SESSION_REVOKED', message: 'revoked' }, { status: 401 }),
      ),
    );
    await expect(api('/api/data')).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    expect(getTokens()).toBeNull();
  });

  it.each([503, 502, 429])('keeps the session when the refresh answers %i', async (status) => {
    server.use(
      http.get('/api/data', unauthorized),
      http.post('/api/auth/refresh', () => HttpResponse.json({ code: 'UNAVAILABLE', message: 'try later' }, { status })),
    );
    await expect(api('/api/data')).rejects.toMatchObject({ status });
    expect(getTokens()).toEqual({ accessToken: 'old', refreshToken: 'r1' });
  });

  it.each([400, 401, 403])('clears the session when the refresh answers %i', async (status) => {
    server.use(
      http.get('/api/data', unauthorized),
      http.post('/api/auth/refresh', () => HttpResponse.json({ code: 'REJECTED', message: 'no' }, { status })),
    );
    await expect(api('/api/data')).rejects.toMatchObject({ status });
    expect(getTokens()).toBeNull();
  });

  it('keeps the session when the refresh fails on the network', async () => {
    server.use(
      http.get('/api/data', unauthorized),
      http.post('/api/auth/refresh', () => HttpResponse.error()),
    );
    await expect(api('/api/data')).rejects.toThrow();
    expect(getTokens()).not.toBeNull();
  });

  it('shares one refresh between concurrent 401s', async () => {
    let refreshes = 0;
    server.use(
      http.get('/api/data', ({ request }) =>
        request.headers.get('authorization') === 'Bearer new' ? HttpResponse.json({ ok: true }) : unauthorized(),
      ),
      http.post('/api/auth/refresh', async () => {
        refreshes++;
        await new Promise((r) => setTimeout(r, 30));
        return HttpResponse.json({ accessToken: 'new', refreshToken: 'r2' });
      }),
    );
    const results = await Promise.all([api('/api/data'), api('/api/data'), api('/api/data')]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refreshes).toBe(1);
  });

  it('does not rotate again when another tab already refreshed', async () => {
    let refreshes = 0;
    server.use(
      http.get('/api/data', ({ request }) =>
        request.headers.get('authorization') === 'Bearer tab2' ? HttpResponse.json({ ok: true }) : unauthorized(),
      ),
      http.post('/api/auth/refresh', () => {
        refreshes++;
        return HttpResponse.json({ accessToken: 'x', refreshToken: 'x' });
      }),
    );
    // Simulate another tab having rotated tokens while this request was in flight.
    const original = globalThis.fetch;
    let swapped = false;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const res = await original(...args);
      if (!swapped) {
        swapped = true;
        setTokens({ accessToken: 'tab2', refreshToken: 'r9' });
      }
      return res;
    }) as typeof fetch;
    try {
      expect(await api('/api/data')).toEqual({ ok: true });
    } finally {
      globalThis.fetch = original;
    }
    expect(refreshes).toBe(0);
  });

  it('surfaces {code, message} errors', async () => {
    server.use(http.get('/api/x', () => HttpResponse.json({ code: 'NOPE', message: 'Not allowed' }, { status: 403 })));
    const err = await api('/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: 'NOPE', message: 'Not allowed' });
  });
});

describe('login()', () => {
  it('stores tokens and does not try to refresh on a 401', async () => {
    localStorage.clear();
    server.use(
      http.post('/api/auth/login', async ({ request }) => {
        const body = (await request.json()) as { phone: string; totp?: string; device: string };
        if (!body.totp) return HttpResponse.json({ code: 'TOTP_REQUIRED', message: 'code' }, { status: 401 });
        return HttpResponse.json({ accessToken: 'a', refreshToken: 'r', user: {} });
      }),
    );
    await expect(login({ phone: '1', password: 'p' })).rejects.toMatchObject({ code: 'TOTP_REQUIRED' });
    await login({ phone: '1', password: 'p', totp: '123456' });
    expect(getTokens()).toEqual({ accessToken: 'a', refreshToken: 'r' });
  });
});

describe('api() wrong-password 401', () => {
  it('returns INVALID_CREDENTIALS without refreshing or ending the session', async () => {
    let refreshes = 0;
    server.use(
      http.post('/api/auth/password', () =>
        HttpResponse.json({ code: 'INVALID_CREDENTIALS', message: 'Your password is not correct' }, { status: 401 }),
      ),
      http.post('/api/auth/refresh', () => (refreshes++, HttpResponse.json({ accessToken: 'n', refreshToken: 'n' }))),
    );
    await expect(api('/api/auth/password', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(refreshes).toBe(0);
    expect(getTokens()).toEqual({ accessToken: 'old', refreshToken: 'r1' });
  });
});
