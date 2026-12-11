import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { ApiError, fetchSsoEnabled, login } from '../api';

const field = 'mt-1 block min-h-11 w-full rounded-lg border-2 border-slate-600 bg-white px-3 text-base';

export function LoginPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // GET /api/auth/sso redirects back here with ?sso=failed when the SSO sign-in is refused.
  const ssoFailed = useRouterState({ select: (s) => (s.location.search as { sso?: unknown }).sso === 'failed' });
  // Any error (offline, older server) just hides the SSO link.
  const ssoEnabled = useQuery({ queryKey: ['sso-enabled'], queryFn: fetchSsoEnabled, retry: false, staleTime: 5 * 60_000 }).data === true;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ phone, password, totp: needTotp ? totp : undefined });
      qc.clear();
      await navigate({ to: '/' });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOTP_REQUIRED') {
        setNeedTotp(true);
        setError(null);
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Cannot reach the server. Check your connection and try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-900 p-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h1 className="mb-1 text-2xl font-bold">Aghora Buildcon</h1>
        <p className="mb-6 text-slate-700">Sign in to continue</p>

        {ssoFailed && (
          <p role="alert" className="mb-4 rounded-lg border-2 border-red-700 bg-red-50 p-3 font-medium text-red-900">
            SSO sign-in failed. Staff sign in with phone and password.
          </p>
        )}

        <label className="mb-4 block font-medium">
          Phone number
          <input className={field} type="tel" inputMode="tel" autoComplete="username" required value={phone}
            onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="mb-4 block font-medium">
          Password
          <input className={field} type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} />
        </label>
        {needTotp && (
          <label className="mb-4 block font-medium">
            Authenticator code
            <input className={field} inputMode="numeric" autoComplete="one-time-code" required autoFocus value={totp}
              onChange={(e) => setTotp(e.target.value)} />
          </label>
        )}

        {error && (
          <p role="alert" className="mb-4 rounded-lg border-2 border-red-700 bg-red-50 p-3 font-medium text-red-900">
            {error}
          </p>
        )}

        <button type="submit" disabled={busy}
          className="min-h-11 w-full rounded-lg bg-slate-900 px-4 text-base font-semibold text-white disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        {ssoEnabled && (
          // A full page load, not a router link: nginx sends it to the SSO and on to the API.
          <a href="/api/auth/sso"
            className="mt-4 flex min-h-11 w-full items-center justify-center rounded-lg border-2 border-slate-900 px-4 text-base font-semibold text-slate-900">
            Owner: sign in with urjaai SSO
          </a>
        )}
      </form>
    </main>
  );
}
