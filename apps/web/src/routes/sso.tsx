import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { buttonClass } from '../components/ui/Button';
import { LogoMark } from '../components/ui/LogoMark';
import { Spinner } from '../components/ui/Spinner';
import { ApiError, exchangeSsoCode } from '../api';

/**
 * One exchange per code, shared by every mount: React StrictMode runs effects twice in
 * development, and the server accepts a code only once.
 */
const exchanges = new Map<string, Promise<void>>();

function exchangeOnce(code: string): Promise<void> {
  let p = exchanges.get(code);
  if (!p) {
    p = exchangeSsoCode(code);
    exchanges.set(code, p);
  }
  return p;
}

/**
 * Landing page of the owner's urjaai SSO sign-in: GET /api/auth/sso redirects here with a
 * single-use code in the fragment (`/sso#code=...`). The code is swapped for the session's
 * tokens, removed from the address bar and history, and the dashboard opens.
 */
export function SsoPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const hash = useRouterState({ select: (s) => s.location.hash });
  // Read once: the fragment is cleared right away.
  const [code] = useState(() => new URLSearchParams(hash.replace(/^#/, '')).get('code'));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The code must not stay in the address bar, history or a bookmark.
    if (window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    if (!code) {
      setError('This sign-in link is not valid.');
      return;
    }
    let live = true;
    exchangeOnce(code).then(
      async () => {
        if (!live) return;
        qc.clear();
        await navigate({ to: '/', replace: true });
      },
      (err: unknown) => {
        if (!live) return;
        setError(
          err instanceof ApiError
            ? 'This sign-in link has expired or was already used.'
            : 'Cannot reach the server. Check your connection and try again.',
        );
      },
    );
    return () => {
      live = false;
    };
  }, [code, navigate, qc]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-card sm:p-8">
        <LogoMark className="mx-auto mb-4 size-10" />
        <h1 className="mb-4 text-xl font-semibold tracking-tight text-slate-900">Aghora Buildcon</h1>
        {error ? (
          <>
            <p role="alert" className="mb-5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-left text-sm text-red-800">
              SSO sign-in failed. {error}
            </p>
            <Link to="/login" className={buttonClass({ variant: 'secondary', fullWidth: true })}>
              Back to sign in
            </Link>
          </>
        ) : (
          <p role="status" className="flex items-center justify-center gap-2 text-sm text-slate-500">
            <Spinner /> Signing you in…
          </p>
        )}
      </div>
    </main>
  );
}
