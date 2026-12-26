import { ERROR_MESSAGES } from '@aghora/shared';
/** API client: bearer auth, single-flight token refresh, one retry after a 401. */

import { clearAttendanceDrafts } from './routes/labour/attendanceDraft';
import type { OutboxDraft } from './offline/outbox';

export interface SessionUser {
  id: string;
  name: string;
  /** Null for an owner who signs in through the urjaai SSO. */
  phone: string | null;
  /** Set when the user signs in through the urjaai SSO: no ERP password or authenticator code. */
  ssoUsername: string | null;
  email: string | null;
  role: 'owner' | 'manager' | 'accountant' | 'supervisor';
  active: boolean;
  totpEnabled: boolean;
  projectIds: string[];
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Per-field messages of a VALIDATION error, keyed by field path. */
    readonly fields?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const STORAGE_KEY = 'aghora.session';
const LOCK_NAME = 'aghora-refresh';

// --- session storage (localStorage, shared by tabs) ---------------------------------------------

type Listener = () => void;
const listeners = new Set<Listener>();
const notify = () => listeners.forEach((l) => l());

export function getTokens(): Tokens | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw) as Partial<Tokens>;
    return t.accessToken && t.refreshToken ? { accessToken: t.accessToken, refreshToken: t.refreshToken } : null;
  } catch {
    return null;
  }
}

export function setTokens(tokens: Tokens): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  notify();
}

export function clearSession(): void {
  localStorage.removeItem(STORAGE_KEY);
  notify();
}

/** Calls back on any session change in this tab or (via the storage event) another tab. */
export function subscribeSession(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) notify();
  });
}

// --- refresh ------------------------------------------------------------------------------------

async function errorOf(res: Response): Promise<ApiError> {
  let code = 'HTTP_ERROR';
  let message = `Request failed (${res.status})`;
  let fields: Record<string, string[]> | undefined;
  try {
    const body = (await res.json()) as { code?: string; message?: string; fields?: Record<string, string[]> };
    if (body.code) code = body.code;
    if (body.message) message = body.message;
    fields = body.fields;
  } catch {
    // non-JSON error body: keep the defaults
  }
  return new ApiError(res.status, code, message, fields);
}

async function doRefresh(usedAccessToken: string | null): Promise<Tokens> {
  const current = getTokens();
  if (!current) throw new ApiError(401, 'NO_SESSION', 'Not signed in');
  // Another tab refreshed while we waited for the lock: use its tokens, do not rotate again.
  if (usedAccessToken && current.accessToken !== usedAccessToken) return current;

  const res = await fetch(`${location.origin}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: current.refreshToken }),
  });
  if (!res.ok) throw await errorOf(res);
  const next = (await res.json()) as Tokens;
  setTokens({ accessToken: next.accessToken, refreshToken: next.refreshToken });
  return next;
}

let inFlight: Promise<Tokens> | null = null;

/**
 * Refreshes the token pair. Concurrent callers in this tab share one request; across tabs the Web
 * Locks API (when present) serialises refreshes, and a tab that finds newer tokens after waiting
 * uses them instead of rotating again. The server treats a second use of one refresh token as
 * theft and revokes the session, so this must never fire twice for the same token.
 */
export function refreshTokens(usedAccessToken: string | null = getTokens()?.accessToken ?? null): Promise<Tokens> {
  if (inFlight) return inFlight;
  const run = () => doRefresh(usedAccessToken);
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  const p: Promise<Tokens> = locks ? (locks.request(LOCK_NAME, run) as unknown as Promise<Tokens>) : run();
  const shared = p.finally(() => {
    inFlight = null;
  });
  inFlight = shared;
  return shared;
}

// --- requests -----------------------------------------------------------------------------------

export interface ApiInit extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /** Skip the bearer token and the refresh-on-401 logic (login). */
  anonymous?: boolean;
}

async function send(path: string, init: ApiInit, accessToken: string | null): Promise<Response> {
  const { body, anonymous: _anonymous, headers, ...rest } = init;
  const h = new Headers(headers);
  // FormData (file uploads) sets its own multipart content type and boundary.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !isForm) h.set('content-type', 'application/json');
  if (accessToken) h.set('authorization', `Bearer ${accessToken}`);
  try {
    return await fetch(`${location.origin}${path}`, {
      ...rest,
      headers: h,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch (e) {
    throw noConnection(e, body !== undefined);
  }
}

/**
 * Pass 11, 3.9: a request that got no answer at all. A read says "No connection". A save says "Not
 * saved" when the phone itself reports no connection, so it never left the phone; the form keeps
 * its fields and its request id, so Save again is safe. Nothing is queued (known gap). A save cut
 * off while the phone is online may have reached the server, so it stays the original error: the
 * screens that check what was saved before trying again still do. A cancelled request is left as it is.
 */
function noConnection(e: unknown, isSave: boolean): unknown {
  if (e instanceof DOMException && e.name === 'AbortError') return e;
  if (!isSave) return new ApiError(0, 'NO_CONNECTION', ERROR_MESSAGES.NO_CONNECTION);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return new ApiError(0, 'NOT_SAVED_NO_CONNECTION', ERROR_MESSAGES.NOT_SAVED_NO_CONNECTION);
  return e;
}

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) throw await errorOf(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** A 401 that answers the request itself (wrong password on My account), not an expired access token. */
async function isActionRefusal(res: Response): Promise<boolean> {
  try {
    const { code } = (await res.clone().json()) as { code?: string };
    return code === 'INVALID_CREDENTIALS';
  } catch {
    return false;
  }
}

/** Sends a request with the bearer token. On 401 it refreshes once and retries; if that fails the session is cleared. */
async function authedFetch(path: string, init: ApiInit): Promise<Response> {
  if (init.anonymous) return send(path, init, null);

  const tokens = getTokens();
  if (!tokens) throw new ApiError(401, 'NO_SESSION', 'Not signed in');
  const res = await send(path, init, tokens.accessToken);
  if (res.status !== 401 || (await isActionRefusal(res))) return res;

  let fresh: Tokens;
  try {
    fresh = await refreshTokens(tokens.accessToken);
  } catch (e) {
    // Only a definitive rejection ends the session; network failures, 5xx and 429 are transient.
    if (e instanceof ApiError && [400, 401, 403].includes(e.status)) clearSession();
    throw e;
  }
  const retry = await send(path, init, fresh.accessToken);
  if (retry.status === 401) {
    clearSession();
    throw await errorOf(retry);
  }
  return retry;
}

/** Calls the API and returns its JSON. A FormData body is sent as multipart. */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  return parse<T>(await authedFetch(path, init));
}

/** Downloads a binary response (an attachment) with the session's token. */
export async function apiBlob(path: string): Promise<Blob> {
  const res = await authedFetch(path, {});
  if (!res.ok) throw await errorOf(res);
  return res.blob();
}

/** Downloads a file response with the session's token; the filename comes from Content-Disposition. */
export async function apiDownload(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const res = await authedFetch(path, {});
  if (!res.ok) throw await errorOf(res);
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') ?? '');
  return { blob: await res.blob(), filename: match?.[1] ? decodeURIComponent(match[1]) : null };
}

// --- the outbox (Pass 13, 1.1) -------------------------------------------------------------------

/**
 * A save that got no answer at all: the phone had no signal, or the connection dropped. Not a
 * refusal (4xx) and not a server fault (5xx), which always come with an answer.
 */
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 0;
  if (e instanceof DOMException && e.name === 'AbortError') return false;
  return e instanceof TypeError;
}

/** The answer of `sendOrQueue` when the entry was kept on the phone. */
export interface Queued {
  queued: true;
}
export const isQueued = (x: unknown): x is Queued => typeof x === 'object' && x !== null && (x as Queued).queued === true;

/**
 * Pass 13, 1.1: runs `send`, the form's own save. If it gets no answer (no signal, see
 * `isNetworkFailure`), the entry, its photos and its request id are kept on the phone in the outbox
 * and `{ queued: true }` comes back; the outbox sends it later with the same ids, so the server makes
 * one record. A refusal (4xx) or a server fault is not queued: it is thrown as before. Only the four
 * outbox kinds (daily report, site cash, job measurement, delivery without an order) come here; the
 * outbox code loads only when it is needed, so it is not in the app's entry.
 */
export async function sendOrQueue<T>(draft: OutboxDraft, send: () => Promise<T>): Promise<T | Queued> {
  try {
    return await send();
  } catch (e) {
    if (!isNetworkFailure(e)) throw e;
    const { queueEntry } = await import('./offline/outbox');
    await queueEntry(draft);
    return { queued: true };
  }
}

// --- auth endpoints -----------------------------------------------------------------------------

export function deviceName(): string {
  return `Web (${navigator.userAgent.slice(0, 120)})`;
}

export async function login(input: { phone: string; password: string; totp?: string }): Promise<void> {
  const res = await api<Tokens & { user: SessionUser }>('/api/auth/login', {
    method: 'POST',
    anonymous: true,
    body: { ...input, totp: input.totp || undefined, device: deviceName() },
  });
  setTokens({ accessToken: res.accessToken, refreshToken: res.refreshToken });
}

/**
 * Where the owner's urjaai SSO sign-in starts, or null when it is off (the login page shows the
 * link only when it is on). It is another address when this one is outside the SSO's domain.
 */
export async function fetchSsoUrl(): Promise<string | null> {
  const res = await api<{ enabled: boolean; url?: string }>('/api/auth/sso/enabled', { anonymous: true });
  return res.enabled === true ? (res.url ?? '/api/auth/sso') : null;
}

/** Whether the server can email sign-in codes. */
export async function fetchEmailSignIn(): Promise<boolean> {
  return (await api<{ enabled: boolean }>('/api/auth/email/enabled', { anonymous: true })).enabled === true;
}

/** Asks for a sign-in code by email. The answer does not say whether the email belongs to a user. */
export async function requestEmailCode(email: string): Promise<string> {
  const res = await api<{ requestId: string }>('/api/auth/email/code', { method: 'POST', anonymous: true, body: { email } });
  return res.requestId;
}

export async function loginWithEmailCode(input: { requestId: string; code: string; totp?: string }): Promise<void> {
  const res = await api<Tokens & { user: SessionUser }>('/api/auth/email/verify', {
    method: 'POST',
    anonymous: true,
    body: { ...input, totp: input.totp || undefined, device: deviceName() },
  });
  setTokens({ accessToken: res.accessToken, refreshToken: res.refreshToken });
}

/** Swaps the single-use code from the SSO redirect (/sso#code=...) for a session. */
export async function exchangeSsoCode(code: string): Promise<void> {
  // A different session already stored in this browser (e.g. a staff user) would be dropped
  // locally but stay live on the server: revoke it first, best effort.
  const old = getTokens();
  if (old) {
    try {
      await api('/api/auth/logout', { method: 'POST', anonymous: true, body: { refreshToken: old.refreshToken } });
    } catch {
      // ignore: the new sign-in goes ahead
    }
  }
  const res = await api<Tokens & { user: SessionUser }>('/api/auth/sso/exchange', {
    method: 'POST',
    anonymous: true,
    body: { code },
  });
  setTokens({ accessToken: res.accessToken, refreshToken: res.refreshToken });
}

/** The user id (`sub`) an access token names, without checking it; null if unreadable. */
function subjectOf(token: string | undefined): string | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const sub = (JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

export async function logout(): Promise<void> {
  const tokens = getTokens();
  const userId = subjectOf(tokens?.accessToken);
  if (userId) clearAttendanceDrafts(userId);
  clearSession();
  if (!tokens) return;
  try {
    await api('/api/auth/logout', { method: 'POST', anonymous: true, body: { refreshToken: tokens.refreshToken } });
  } catch {
    // best effort: the local session is already gone
  }
}

export function fetchMe(): Promise<SessionUser> {
  return api<SessionUser>('/api/me');
}
