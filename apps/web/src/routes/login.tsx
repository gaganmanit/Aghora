import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { ChartColumn, CircleAlert, HardHat, LockKeyhole, Phone, ReceiptText, ShieldCheck } from 'lucide-react';
import { ApiError, fetchSsoEnabled, login } from '../api';
import { LogoMark } from '../components/ui/LogoMark';
import { Button, buttonClass } from '../components/ui/Button';
import { Input } from '../components/ui/Input';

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
    <main className="flex min-h-dvh bg-white">
      <BrandPanel />
      <div className="flex flex-1 flex-col items-center justify-center bg-slate-50 px-4 py-10 sm:px-6 lg:bg-white">
        <div className="mb-8 flex items-center gap-2.5 lg:hidden">
          <LogoMark className="size-10" />
          <div>
            <p className="text-base leading-5 font-semibold text-slate-900">Aghora Buildcon</p>
            <p className="text-label text-slate-500">Construction ERP</p>
          </div>
        </div>
        <div className="w-full max-w-[400px] rounded-2xl border border-slate-200 bg-white p-6 shadow-card sm:p-8 lg:border-0 lg:p-0 lg:shadow-none">
          <form onSubmit={onSubmit}>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Sign in</h1>
            <p className="mt-1 mb-6 text-sm text-slate-500">Welcome back. Enter your phone number and password.</p>

            {ssoFailed && (
              <p role="alert" className="mb-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800">
                <CircleAlert className="mt-px size-4 shrink-0 text-red-500" aria-hidden="true" />
                SSO sign-in failed. Staff sign in with phone and password.
              </p>
            )}

            <div className="space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">Phone number</span>
                <Input inputSize="lg" icon={Phone} type="tel" inputMode="tel" autoComplete="username" required value={phone} placeholder="10-digit mobile number"
                  onChange={(e) => setPhone(e.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">Password</span>
                <Input inputSize="lg" icon={LockKeyhole} type="password" autoComplete="current-password" required value={password}
                  onChange={(e) => setPassword(e.target.value)} />
              </label>
              {needTotp && (
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-slate-700">Authenticator code</span>
                  <Input inputSize="lg" icon={ShieldCheck} inputMode="numeric" autoComplete="one-time-code" required autoFocus value={totp} placeholder="6-digit code"
                    onChange={(e) => setTotp(e.target.value)} />
                </label>
              )}
            </div>

            {error && (
              <p role="alert" className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800">
                <CircleAlert className="mt-px size-4 shrink-0 text-red-500" aria-hidden="true" />
                {error}
              </p>
            )}

            <Button type="submit" size="lg" fullWidth disabled={busy} className="mt-6">
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          {ssoEnabled && (
            <>
              <div className="my-6 flex items-center gap-3 text-label text-slate-400">
                <span className="h-px flex-1 bg-slate-200" />
                or
                <span className="h-px flex-1 bg-slate-200" />
              </div>
              {/* A full page load, not a router link: nginx sends it to the SSO and on to the API. */}
              <a href="/api/auth/sso" className={buttonClass({ variant: 'secondary', size: 'lg', fullWidth: true })}>
                <ShieldCheck className="size-5 text-blue-600" aria-hidden="true" />
                Owner: sign in with urjaai SSO
              </a>
            </>
          )}
        </div>
        <p className="mt-8 text-center text-label text-slate-400">Trouble signing in? Ask the owner to reset your password.</p>
      </div>
    </main>
  );
}

const FEATURES = [
  { icon: ReceiptText, title: 'Books that balance', text: 'Vouchers, GST bills and invoices posted with maker-checker approval.' },
  { icon: HardHat, title: 'Every site, every day', text: 'Attendance from the site phone, wage sheets in a click.' },
  { icon: ChartColumn, title: 'Know your margins', text: 'Project costs, day book and GST summary, always current.' },
];

/** Dark brand panel on the left of the sign-in page (desktop only). */
function BrandPanel() {
  return (
    <div className="relative hidden w-[46%] max-w-[640px] flex-col justify-between overflow-hidden bg-slate-950 p-12 text-white lg:flex">
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgb(255_255_255/0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.035)_1px,transparent_1px)] bg-[size:40px_40px] [mask-image:radial-gradient(ellipse_at_top_left,black_30%,transparent_75%)]" aria-hidden="true" />
      <div className="pointer-events-none absolute -top-32 -left-24 size-[420px] rounded-full bg-blue-600/20 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -right-20 -bottom-24 size-[360px] rounded-full bg-amber-500/10 blur-3xl" aria-hidden="true" />

      <div className="relative flex items-center gap-3">
        <LogoMark className="size-10" />
        <span className="text-lg font-semibold tracking-tight">Aghora Buildcon</span>
        <span className="rounded border border-slate-700 px-1.5 py-px text-[10px] font-semibold tracking-wider text-slate-400">ERP</span>
      </div>

      <div className="relative">
        <p className="max-w-md text-[34px] leading-[1.15] font-semibold tracking-tight">Construction ERP for Aghora Buildcon</p>
        <p className="mt-4 max-w-md text-base text-slate-400">Accounts, sites and labour in one place, built for how a construction firm actually works.</p>
        <ul className="mt-10 space-y-6">
          {FEATURES.map((f) => (
            <li key={f.title} className="flex gap-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white/5 ring-1 ring-white/10">
                <f.icon className="size-5 text-amber-400" aria-hidden="true" strokeWidth={1.8} />
              </span>
              <span>
                <span className="block text-[15px] font-medium text-white">{f.title}</span>
                <span className="mt-0.5 block text-sm text-slate-400">{f.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <p className="relative text-label text-slate-500">© {new Date().getFullYear()} Aghora Buildcon</p>
    </div>
  );
}
