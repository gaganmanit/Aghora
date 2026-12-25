import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Mail, ShieldCheck, Smartphone } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api, fetchEmailSignIn, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { DesignPicker } from '../../dashboards/DesignPicker';
import { Avatar, Badge, Button, Callout, Card, DetailList, Field as FormField, Input, PageHeader, type BadgeTone } from '../../components/ui';

const ROLE_TONE: Record<SessionUser['role'], BadgeTone> = { owner: 'violet', manager: 'blue', accountant: 'green', supervisor: 'amber' };
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export function AccountPage() {
  const me = useMe().data;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="My account" description="Your profile and how you sign in." />
      <div className="space-y-5">
        {me && <ProfileCard me={me} />}
        {me && <EmailCard me={me} />}
        {me?.ssoUsername ? (
          <SsoCard username={me.ssoUsername} />
        ) : (
          <>
            <TwoStepCard />
            <PasswordCard />
          </>
        )}
        <Card id="dashboard-design" className="scroll-mt-20" aria-labelledby="design-title" title="Dashboard design" titleId="design-title" description="Choose how your home page looks. Every design stays available to switch back.">
          <DesignPicker />
        </Card>
      </div>
    </div>
  );
}

function ProfileCard({ me }: { me: SessionUser }) {
  return (
    <Card flush aria-label="Profile">
      <div className="flex items-center gap-4 border-b border-slate-200 px-4 py-4 md:px-5">
        <Avatar name={me.name} size="lg" />
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-slate-900">{me.name}</p>
          <p className="mt-0.5 text-label text-slate-500">{me.email ?? (me.ssoUsername ? 'urjaai SSO account' : me.phone)}</p>
        </div>
        <Badge tone={ROLE_TONE[me.role]} className="ml-auto">
          {cap(me.role)}
        </Badge>
      </div>
      <DetailList
        items={[
          { label: 'Phone', value: me.phone ?? '—' },
          { label: 'Email', value: me.email ?? '—' },
          { label: 'Sign-in method', value: me.ssoUsername ? 'urjaai single sign-on' : 'Phone and password' },
          me.role === 'supervisor' && { label: 'Sites', value: `${me.projectIds.length} assigned` },
        ]}
      />
    </Card>
  );
}

/** An owner linked to the urjaai SSO has no ERP password or authenticator code to manage. */
function SsoCard({ username }: { username: string }) {
  return (
    <Card aria-labelledby="sign-in-title" title="Sign-in" titleId="sign-in-title" description="Managed by your company’s single sign-on.">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
          <ShieldCheck className="size-[18px]" aria-hidden="true" />
        </span>
        <p className="text-sm leading-relaxed text-slate-700">
          You can sign in with urjaai SSO (as <strong className="font-semibold text-slate-900">{username}</strong>). Your password and two-step sign-in are
          managed there, not in this app.
        </p>
      </div>
    </Card>
  );
}

/** The email for signing in with a code: saved only once a code sent to it is typed in here. */
function EmailCard({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const enabled = useQuery({ queryKey: ['email-sign-in'], queryFn: fetchEmailSignIn, retry: false, staleTime: 5 * 60_000 }).data;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [editing, setEditing] = useState(!me.email);
  const [done, setDone] = useState(false);

  const send = useMutation({
    mutationFn: () =>
      api<{ requestId: string }>('/api/auth/email/change', { method: 'POST', body: { email, password: password || undefined } }),
    onSuccess: () => {
      setPassword('');
      setCode('');
    },
  });
  const confirm = useMutation({
    mutationFn: () => api('/api/auth/email/confirm', { method: 'POST', body: { requestId: send.data!.requestId, code } }),
    onSuccess: async () => {
      setDone(true);
      close();
      await qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });

  if (!enabled) return null;
  const waiting = send.data !== undefined;

  function close() {
    setEditing(false);
    setEmail('');
    setPassword('');
    setCode('');
    send.reset();
    confirm.reset();
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    if (waiting) confirm.mutate();
    else send.mutate();
  }

  return (
    <Card
      aria-labelledby="email-title"
      title="Sign in with email"
      titleId="email-title"
      description="Get a 6-digit code by email instead of typing a password."
      actions={
        <Badge tone={me.email ? 'green' : 'slate'} dot>
          {me.email ? 'On' : 'Off'}
        </Badge>
      }
    >
      <div className="space-y-4">
        {done && (
          <Callout tone="success" role="status">
            Saved. On the sign-in page, choose “Email me a code”.
          </Callout>
        )}
        {!editing ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex min-w-0 items-center gap-2 text-sm text-slate-700">
              <Mail className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="break-all">{me.email}</span>
            </p>
            <Button variant="secondary" onClick={() => (setDone(false), setEditing(true))}>
              Change email
            </Button>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            {waiting ? (
              <FormField label="Code from the email" hint={`Sent to ${email}. It works for 10 minutes.`} className="sm:max-w-[calc(50%-0.5rem)]">
                <Input key="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
              </FormField>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Your email" hint="Use an inbox only you can open.">
                  <Input key="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </FormField>
                {!me.ssoUsername && (
                  <FormField label="Your ERP password">
                    <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                  </FormField>
                )}
              </div>
            )}
            <ErrorBanner error={waiting ? confirm.error : send.error} />
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              {(waiting || me.email) && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    close();
                    setEditing(!me.email);
                  }}
                >
                  Cancel
                </Button>
              )}
              <Button type="submit" icon={waiting ? undefined : Mail} loading={send.isPending || confirm.isPending}>
                {waiting ? 'Save email' : 'Send code'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Card>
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
    <Card aria-labelledby="password-title" title="Password" titleId="password-title" description="Changing it signs you out on your other devices.">
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Current password" className="sm:col-span-2 sm:max-w-[calc(50%-0.5rem)]">
            <Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </FormField>
          <FormField label="New password" hint="At least 8 characters.">
            <Input type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
          </FormField>
          <FormField label="Confirm new password" error={mismatch ? 'The two passwords do not match' : undefined}>
            <Input type="password" autoComplete="new-password" required value={confirm} aria-invalid={mismatch} onChange={(e) => setConfirm(e.target.value)} />
          </FormField>
        </div>
        <ErrorBanner error={change.error} />
        {done && (
          <Callout tone="success" role="status">
            Password changed. Your other devices will be signed out within 15 minutes.
          </Callout>
        )}
        <div className="flex justify-end border-t border-slate-100 pt-4">
          <Button type="submit" icon={KeyRound} loading={change.isPending}>
            {change.isPending ? 'Saving…' : 'Change password'}
          </Button>
        </div>
      </form>
    </Card>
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
    <Card
      aria-labelledby="two-step-title"
      title="Two-step sign-in"
      titleId="two-step-title"
      description="A 6-digit code from an authenticator app, asked for after your password."
      actions={
        <Badge tone={me.totpEnabled ? 'green' : 'slate'} dot>
          {me.totpEnabled ? 'On' : 'Off'}
        </Badge>
      }
    >
      <div className="space-y-4">
        {recommended && (
          <Callout tone="warning">We recommend turning this on for your role. It protects the books if your password is ever stolen.</Callout>
        )}

        {!confirming && (
          <>
            <ErrorBanner error={start.error} />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-sm text-slate-600">
                <Smartphone className="size-4 text-slate-400" aria-hidden="true" />
                {me.totpEnabled ? 'Your account asks for a code from your authenticator app.' : 'Works with Google Authenticator, Microsoft Authenticator or Authy.'}
              </p>
              {me.totpEnabled ? (
                <Button variant="secondary" onClick={() => setTurningOff(true)}>
                  Turn off two-step sign-in
                </Button>
              ) : (
                <Button icon={ShieldCheck} loading={start.isPending} onClick={() => start.mutate()}>
                  Turn on two-step sign-in
                </Button>
              )}
            </div>
          </>
        )}

        {confirming && (
          <form onSubmit={onConfirm} className="space-y-5">
            {setup && <SetupDetails setup={setup} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="6-digit code from your authenticator app">
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  className="font-mono tracking-[0.3em]"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </FormField>
              <FormField label="Your password">
                <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </FormField>
            </div>
            <ErrorBanner error={toggle.error} />
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <Button type="button" variant="secondary" onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" variant={me.totpEnabled ? 'danger' : 'primary'} loading={toggle.isPending}>
                {me.totpEnabled ? 'Turn off' : 'Turn on'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Card>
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
    <div className="flex flex-col gap-5 rounded-lg border border-slate-200 bg-slate-50/60 p-4 sm:flex-row sm:items-start">
      <div className="flex size-[184px] shrink-0 items-center justify-center self-center rounded-lg border border-slate-200 bg-white p-2 sm:self-start">
        {qr && <img src={qr} alt="QR code for your authenticator app" width={168} height={168} />}
      </div>
      <ol className="min-w-0 space-y-3 text-sm text-slate-700">
        <li className="flex gap-2.5">
          <Step n={1} />
          <span>Scan this with an authenticator app (Google Authenticator, Authy), then type the code it shows.</span>
        </li>
        <li className="flex gap-2.5">
          <Step n={2} />
          <span>
            Cannot scan? Enter this key by hand:{' '}
            <code className="mt-1 block rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[13px] break-all text-slate-900">{setup.secret}</code>
          </span>
        </li>
        <li className="flex gap-2.5">
          <Step n={3} />
          <span>Type the 6-digit code and your password below to confirm.</span>
        </li>
      </ol>
    </div>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-semibold text-white" aria-hidden="true">
      {n}
    </span>
  );
}
