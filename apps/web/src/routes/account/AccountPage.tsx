import { useMutation, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { FormField } from '../../components/FormField';
import { btnPrimary, btnSecondary, inputClass } from '../../components/ui';

export function AccountPage() {
  const me = useMe().data;
  return (
    <div className="mx-auto max-w-xl space-y-8">
      <h1 className="text-2xl font-bold">My account</h1>
      {me?.ssoUsername ? (
        <SsoCard username={me.ssoUsername} />
      ) : (
        <>
          <TwoStepCard />
          <PasswordCard />
        </>
      )}
    </div>
  );
}

/** An owner linked to the urjaai SSO has no ERP password or authenticator code to manage. */
function SsoCard({ username }: { username: string }) {
  return (
    <section aria-labelledby="sign-in-title" className="space-y-2 rounded-xl border border-slate-300 bg-white p-5">
      <h2 id="sign-in-title" className="text-lg font-semibold">Sign-in</h2>
      <p>
        You sign in with urjaai SSO (as <strong>{username}</strong>). Your password and two-step sign-in are
        managed there, not in this app.
      </p>
    </section>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [done, setDone] = useState(false);

  const change = useMutation({
    mutationFn: () =>
      api('/api/auth/password', {
        method: 'POST',
        // The server keeps the session the access token belongs to and signs the others out.
        body: { currentPassword: current, newPassword: next },
      }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    if (next !== confirm) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    change.mutate();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-slate-300 bg-white p-5">
      <h2 className="text-lg font-semibold">Change password</h2>
      <FormField label="Current password">
        <input className={inputClass} type="password" autoComplete="current-password" required value={current}
          onChange={(e) => setCurrent(e.target.value)} />
      </FormField>
      <FormField label="New password" hint="At least 8 characters.">
        <input className={inputClass} type="password" autoComplete="new-password" required minLength={8} value={next}
          onChange={(e) => setNext(e.target.value)} />
      </FormField>
      <FormField label="Confirm new password" error={mismatch ? 'The two passwords do not match' : undefined}>
        <input className={inputClass} type="password" autoComplete="new-password" required value={confirm}
          aria-invalid={mismatch} onChange={(e) => setConfirm(e.target.value)} />
      </FormField>
      <ErrorBanner error={change.error} />
      {done && (
        <p role="status" className="rounded-lg border border-green-300 bg-green-50 p-3 text-green-900">
          Password changed. Your other devices will be signed out within 15 minutes.
        </p>
      )}
      <button type="submit" className={btnPrimary} disabled={change.isPending}>
        {change.isPending ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}

interface Setup {
  secret: string;
  otpauthUrl: string;
}

function TwoStepCard() {
  const me = useMe().data;
  const qc = useQueryClient();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');

  const start = useMutation({
    mutationFn: () => api<Setup>('/api/auth/totp/setup', { method: 'POST' }),
    onSuccess: setSetup,
  });
  const toggle = useMutation({
    mutationFn: (path: 'enable' | 'disable') => api(`/api/auth/totp/${path}`, { method: 'POST', body: { code, password } }),
    onSuccess: async () => {
      setSetup(null);
      setTurningOff(false);
      setCode('');
      setPassword('');
      await qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });

  if (!me) return null;
  const recommended = (me.role === 'owner' || me.role === 'accountant') && !me.totpEnabled;
  const confirming = me.totpEnabled ? turningOff : setup !== null;

  function cancel() {
    setSetup(null);
    setTurningOff(false);
    setCode('');
    setPassword('');
    toggle.reset();
  }

  function onConfirm(e: FormEvent) {
    e.preventDefault();
    toggle.mutate(me!.totpEnabled ? 'disable' : 'enable');
  }

  return (
    <section
      aria-labelledby="two-step-title"
      className={`space-y-4 rounded-xl border p-5 ${recommended ? 'border-amber-500 bg-amber-50' : 'border-slate-300 bg-white'}`}
    >
      <h2 id="two-step-title" className="text-lg font-semibold">Two-step sign-in</h2>
      <p>
        Status: <strong>{me.totpEnabled ? 'On' : 'Off'}</strong>
      </p>
      {recommended && (
        <p className="font-medium text-amber-900">
          We recommend turning this on for your role. It protects the books if your password is ever stolen.
        </p>
      )}

      {!confirming && (
        <>
          <ErrorBanner error={start.error} />
          {me.totpEnabled ? (
            <button className={btnSecondary} onClick={() => setTurningOff(true)}>Turn off two-step sign-in</button>
          ) : (
            <button className={btnPrimary} disabled={start.isPending} onClick={() => start.mutate()}>
              Turn on two-step sign-in
            </button>
          )}
        </>
      )}

      {confirming && (
        <form onSubmit={onConfirm} className="space-y-4">
          {setup && <SetupDetails setup={setup} />}
          <FormField label="6-digit code from your authenticator app">
            <input className={inputClass} inputMode="numeric" autoComplete="one-time-code" required value={code}
              onChange={(e) => setCode(e.target.value)} />
          </FormField>
          <FormField label="Your password">
            <input className={inputClass} type="password" autoComplete="current-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} />
          </FormField>
          <ErrorBanner error={toggle.error} />
          <div className="flex gap-3">
            <button type="submit" className={btnPrimary} disabled={toggle.isPending}>
              {me.totpEnabled ? 'Turn off' : 'Turn on'}
            </button>
            <button type="button" className={btnSecondary} onClick={cancel}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

function SetupDetails({ setup }: { setup: Setup }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 200 })
      .then((url) => live && setQr(url))
      .catch(() => live && setQr(null));
    return () => {
      live = false;
    };
  }, [setup.otpauthUrl]);

  return (
    <div className="space-y-3">
      <p>Scan this with an authenticator app (Google Authenticator, Authy), then type the code it shows.</p>
      {qr && <img src={qr} alt="QR code for your authenticator app" width={200} height={200} />}
      <p className="text-sm">
        Cannot scan? Enter this key by hand: <code className="break-all font-mono">{setup.secret}</code>
      </p>
    </div>
  );
}
