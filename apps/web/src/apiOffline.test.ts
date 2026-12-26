import { ERROR_MESSAGES } from '@aghora/shared';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setTokens } from './api';

/** Pass 11, 3.9: a request that never reaches the server, as a phone without signal sends it. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const offline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

describe('no connection', () => {
  it('a failed save says it was not saved', async () => {
    offline();
    server.use(http.post('/api/dpr', () => HttpResponse.error()));
    const e = await caught(api('/api/dpr', { method: 'POST', body: { a: 1 } }));
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 0, code: 'NOT_SAVED_NO_CONNECTION', message: ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION });
    expect(ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION).toBe('Not saved: the phone has no connection. Your entry is still on this screen. Press Save again when there is signal.');
  });

  it('a failed read says no connection', async () => {
    server.use(http.get('/api/projects', () => HttpResponse.error()));
    const e = await caught(api('/api/projects'));
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 0, code: 'NO_CONNECTION', message: "No connection. Check the phone's signal and try again." });
  });

  it('a save cut off while the phone is online stays a question for the screen', async () => {
    // The request may have reached the server: screens that check what was saved still do.
    server.use(http.post('/api/dpr', () => HttpResponse.error()));
    const e = await caught(api('/api/dpr', { method: 'POST', body: { a: 1 } }));
    expect(e).not.toBeInstanceOf(ApiError);
    expect(e).toBeInstanceOf(TypeError);
  });
});
