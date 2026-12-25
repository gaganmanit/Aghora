import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ChartColumn, CircleAlert, HardHat, LockKeyhole, Mail, Phone, ReceiptText, ShieldCheck } from 'lucide-react';
import { ApiError, fetchEmailSignIn, fetchSsoUrl, login, loginWithEmailCode, requestEmailCode } from '../api';
import { LogoMark } from '../components/ui/LogoMark';
import { Button, buttonClass } from '../components/ui/Button';
import { Input } from '../components/ui/Input';

const messageOf = (err: unknown) =>
  err instanceof ApiError ? err.message : 'Cannot reach the server. Check your connection and try again.';

export function LoginPage() {
  const [byEmail, setByEmail] = useState(false);
  // GET /api/auth/sso redirects back here with ?sso=failed when the SSO sign-in is refused.
  const ssoFailed = useRouterState({ select: (s) => (s.location.search as { sso?: unknown }).sso === 'failed' });
  // Any error (offline, older server) just hides that way of signing in.
  const ssoUrl = useQuery({ queryKey: ['sso-url'], queryFn: fetchSsoUrl, retry: false, staleTime: 5 * 60_000 }).data;
  const emailOn = useQuery({ queryKey: ['email-sign-in'], queryFn: fetchEmailSignIn, retry: false, staleTime: 5 * 60_000 }).data;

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
          {byEmail ? <EmailForm /> : <PasswordForm ssoFailed={ssoFailed} />}

          {(emailOn || ssoUrl) && (
            <>
              <div className="my-6 flex items-center gap-3 text-label text-slate-400">
                <span className="h-px flex-1 bg-slate-200" />
                or
                <span className="h-px flex-1 bg-slate-200" />
              </div>
              <div className="space-y-3">
                {emailOn && (
                  <Button type="button" variant="secondary" size="lg" fullWidth icon={byEmail ? Phone : Mail} onClick={() => setByEmail(!byEmail)}>
                    {byEmail ? 'Use phone and password' : 'Email me a code'}
                  </Button>
                )}
                {ssoUrl && (
                  // A full page load, not a router link: nginx sends it to the SSO and on to the API.
                  <a href={ssoUrl} className={buttonClass({ variant: 'secondary', size: 'lg', fullWidth: true })}>
                    <ShieldCheck className="size-5 text-blue-600" aria-hidden="true" />
                    Owner: sign in with urjaai SSO
                  </a>
                )}
              </div>
            </>
          )}
        </div>
        <p className="mt-8 text-center text-label text-slate-400">Trouble signing in? Ask the owner to reset your password.</p>
      </div>
    </main>
  );
}

function Alert({ className, children }: { className: string; children: ReactNode }) {
  return (
    <p role="alert" className={`${className} flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800`}>
      <CircleAlert className="mt-px size-4 shrink-0 text-red-500" aria-hidden="true" />
      {children}
    </p>
  );
}

function TotpField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-700">Authenticator code</span>
      <Input inputSize="lg" icon={ShieldCheck} inputMode="numeric" autoComplete="one-time-code" required autoFocus value={value} placeholder="6-digit code"
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Runs a sign-in, opens the home page, and says when the authenticator code is needed too. */
function useSignIn() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOTP_REQUIRED') setNeedTotp(true);
      else setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  const signIn = (work: () => Promise<void>) =>
    run(async () => {
      await work();
      qc.clear();
      await navigate({ to: '/' });
    });
  return { totp: needTotp ? totp : undefined, setTotp, needTotp, setNeedTotp, error, setError, busy, run, signIn };
}

function PasswordForm({ ssoFailed }: { ssoFailed: boolean }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const s = useSignIn();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void s.signIn(() => login({ phone, password, totp: s.totp }));
  }

  return (
    <form onSubmit={onSubmit}>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Sign in</h1>
      <p className="mt-1 mb-6 text-sm text-slate-500">Welcome back. Enter your phone number and password.</p>
      {ssoFailed && <Alert className="mb-5">SSO sign-in failed. Staff sign in with phone and password.</Alert>}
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
        {s.needTotp && <TotpField value={s.totp ?? ''} onChange={s.setTotp} />}
      </div>
      {s.error && <Alert className="mt-4">{s.error}</Alert>}
      <Button type="submit" size="lg" fullWidth disabled={s.busy} className="mt-6">
        {s.busy ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}

/** Two steps: the email, then the 6-digit code sent to it. */
function EmailForm() {
  const [email, setEmail] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const s = useSignIn();

  const send = (again: boolean) =>
    s.run(async () => {
      setResent(false);
      setRequestId(await requestEmailCode(email));
      setCode('');
      s.setNeedTotp(false);
      s.setTotp('');
      setResent(again);
    });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (requestId === null) void send(false);
    else void s.signIn(() => loginWithEmailCode({ requestId, code, totp: s.totp }));
  }

  if (requestId === null) {
    return (
      <form onSubmit={onSubmit}>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Sign in with email</h1>
        <p className="mt-1 mb-6 text-sm text-slate-500">We will email you a 6-digit code.</p>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">Email</span>
          <Input key="email" inputSize="lg" icon={Mail} type="email" autoComplete="email" required autoFocus value={email} placeholder="you@example.com"
            onChange={(e) => setEmail(e.target.value)} />
        </label>
        {s.error && <Alert className="mt-4">{s.error}</Alert>}
        <Button type="submit" size="lg" fullWidth disabled={s.busy} className="mt-6">
          {s.busy ? 'Sending…' : 'Send code'}
        </Button>
      </form>
    );
  }

  const link = 'min-h-11 font-medium text-blue-700 hover:underline disabled:text-slate-400';
  return (
    <form onSubmit={onSubmit}>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Check your email</h1>
      <p className="mt-1 mb-6 text-sm text-slate-500">
        If <strong className="font-medium break-all text-slate-700">{email}</strong> is on an ERP account, a code is on its way. It works for 10 minutes.
      </p>
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">Code from the email</span>
          <Input key="code" inputSize="lg" icon={LockKeyhole} inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} placeholder="6-digit code"
            onChange={(e) => setCode(e.target.value)} />
        </label>
        {s.needTotp && <TotpField value={s.totp ?? ''} onChange={s.setTotp} />}
      </div>
      {s.error && <Alert className="mt-4">{s.error}</Alert>}
      {resent && !s.error && (
        <p role="status" className="mt-4 text-sm text-slate-600">
          New code sent. Only the newest one works.
        </p>
      )}
      <Button type="submit" size="lg" fullWidth disabled={s.busy} className="mt-6">
        {s.busy ? 'Please wait…' : 'Sign in'}
      </Button>
      <div className="mt-2 flex flex-wrap justify-between gap-x-4 text-sm">
        <button type="button" className={link} disabled={s.busy} onClick={() => void send(true)}>
          Send a new code
        </button>
        <button
          type="button"
          className={link}
          disabled={s.busy}
          onClick={() => {
            setRequestId(null);
            setCode('');
            setResent(false);
            s.setNeedTotp(false);
            s.setError(null);
          }}
        >
          Change email
        </button>
      </div>
    </form>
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
