import { COMPLIANCE_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Lock, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type SessionUser } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, Card, Checkbox, Dialog, Field, formatDate, formatRupees, Input, PageHeader, Skeleton, toast, useIsMobile, type BadgeTone } from '../components/ui';
import { scheduleIstRollover } from './rollover';

type CheckState = 'open' | 'clear' | 'info' | 'error';
interface CloseCheck {
  id: string;
  area: string;
  title: string;
  state: CheckState;
  count?: number;
  detail: string;
  link: string;
}
interface TaxDate {
  kind: 'tds_deposit' | 'gstr1' | 'gstr3b' | 'tds_return' | 'iff';
  label: string;
  period: string;
  /** Null for a quarterly GST return whose day is not entered in Settings (Pass 9, 4.5). */
  dueOn: string | null;
  amountPaise: number | null;
  state: 'filed' | 'paid' | 'due' | 'overdue' | 'date_passed' | 'none';
  text: string;
  note: string | null;
  filed: { filedOn: string; reference: string } | null;
}
interface OpenDocument {
  docType: string;
  label: string;
  id: string;
  date: string;
  status: string;
  amountPaise: number;
  narration: string;
  link: string;
}
/** GET /api/dashboard/month-close: one consistent read of a month's close checks (office only). */
export interface MonthCloseRead {
  month: string;
  today: string;
  hasPostings: boolean;
  locked: { lockedAt: string; lockedByName: string | null } | null;
  canLock: boolean;
  checks: CloseCheck[];
  checksClear: number;
  checksTotal: number;
  openDocuments: { count: number; rows: OpenDocument[] };
  bank: Array<{ accountId: string; name: string; unmatched: number; statementEnds: string | null; differencePaise: number | null }>;
  taxDates: TaxDate[];
  msme: { late: number; latePaise: number; dueSoon: number } | null;
  otherUnlocked: Array<{ month: string; openDocuments: number }>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthText = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
/** The IST calendar date of a timestamp. */
const istDate = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STATE: Record<CheckState, [string, BadgeTone]> = { open: ['Open', 'amber'], clear: ['Clear', 'green'], info: ['For information', 'slate'], error: ['Could not check', 'red'] };
const TAX_TONE: Record<TaxDate['state'], BadgeTone> = { filed: 'green', paid: 'green', due: 'blue', overdue: 'red', date_passed: 'amber', none: 'slate' };
const STATUS_TEXT: Record<string, string> = { draft: 'draft', submitted: 'waiting for checking', verified: 'waiting for approval' };

export function MonthClose() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  return <MonthCloseView me={me.data} key={`${me.data.id}:${me.data.role}`} />;
}

function MonthCloseView({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const month = useSearchParam('month');
  const query = useQuery({
    queryKey: ['dashboard', 'month-close', me.id, month ?? 'default'],
    queryFn: ({ signal }) => api<MonthCloseRead>(`/api/dashboard/month-close${month ? `?month=${encodeURIComponent(month)}` : ''}`, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  // The month shown by default moves on at Indian midnight on the 1st.
  useEffect(() => (month ? undefined : scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: ['dashboard', 'month-close'] }))), [qc, month]);
  const pick = (value: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return;
    void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, month: value })) as never });
  };
  // A failed or denied read clears the figures.
  const data = query.error ? undefined : query.data;

  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title="Month close"
        description={data ? `${monthText(data.month)} · ${data.locked ? 'Locked' : 'Not locked'}` : 'Can last month be locked, what is still open, and which tax dates are next'}
        actions={
          <div className="flex items-end gap-2">
            {!denied && (
              <Field label="Month" compact>
                <Input type="month" value={month ?? data?.month ?? ''} onChange={(e) => pick(e.target.value)} />
              </Field>
            )}
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void query.refetch()} loading={query.isFetching}>
              Refresh
            </Button>
          </div>
        }
      />
      {denied ? (
        <Card>
          <p className="text-sm text-slate-700">This dashboard is for the office.</p>
          <Link to="/account" className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
            Choose another dashboard
          </Link>
        </Card>
      ) : query.error ? (
        <Card title="Month close could not load" bodyClassName="space-y-3">
          <ErrorBanner error={query.error} />
          <Button onClick={() => void query.refetch()} loading={query.isFetching}>
            Retry
          </Button>
        </Card>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : !data.hasPostings ? (
        <Card>
          <p className="text-sm text-slate-600">Nothing to close yet.</p>
        </Card>
      ) : (
        <MonthCloseBody data={data} me={me} onLocked={() => void qc.invalidateQueries({ queryKey: ['dashboard', 'month-close'] })} />
      )}
    </div>
  );
}

function CheckRow({ c }: { c: CloseCheck }) {
  const [label, tone] = STATE[c.state];
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
      <span className="w-20 shrink-0 text-label font-medium text-slate-500">{c.area}</span>
      <span className="min-w-0 flex-1 basis-48 text-sm">
        {c.state === 'clear' || c.state === 'info' ? (
          <span className="text-slate-800">{c.detail}</span>
        ) : (
          <Link to={c.link as never} className="font-medium text-blue-700 hover:underline">
            {c.detail}
          </Link>
        )}
      </span>
      <Badge tone={tone} size="sm" dot>
        {label}
      </Badge>
    </li>
  );
}

function MonthCloseBody({ data, me, onLocked }: { data: MonthCloseRead; me: SessionUser; onLocked: () => void }) {
  const mobile = useIsMobile();
  const [locking, setLocking] = useState(false);
  const name = monthText(data.month);
  const open = data.checks.filter((c) => c.state === 'open' || c.state === 'error');
  const rest = data.checks.filter((c) => c.state === 'clear' || c.state === 'info');
  const ownerOnly = data.openDocuments.count > 0 && me.role !== 'owner';
  return (
    <>
      <ul aria-label="Month close figures" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Figure label="Checks" value={`Checks clear ${data.checksClear} of ${data.checksTotal}`} />
        <Figure label="Open documents" value={String(data.openDocuments.count)} />
        <Figure label="Unmatched bank lines" value={data.bank.length ? String(data.bank.reduce((s, b) => s + b.unmatched, 0)) : 'No bank accounts'} />
        <Figure label="Next tax date" value={nextTax(data)} />
      </ul>

      <LockBar data={data} name={name} ownerOnly={ownerOnly} onLock={() => setLocking(true)} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card title={`Checks for ${name}`} aria-label={`Checks for ${name}`} description="From the books. They advise; locking is your decision." flush>
          {mobile ? (
            <>
              <p className="px-4 pt-3 text-label font-semibold text-slate-600">To do ({open.length})</p>
              <ul className="divide-y divide-slate-100">{open.map((c) => <CheckRow key={c.id} c={c} />)}</ul>
              <details className="border-t border-slate-100">
                <summary className="cursor-pointer px-4 py-3 text-label font-semibold text-slate-600">Clear ({rest.length})</summary>
                <ul className="divide-y divide-slate-100">{rest.map((c) => <CheckRow key={c.id} c={c} />)}</ul>
              </details>
            </>
          ) : (
            <ul className="divide-y divide-slate-100">{data.checks.map((c) => <CheckRow key={c.id} c={c} />)}</ul>
          )}
        </Card>
        <div className="space-y-5">
          <Card title="Tax dates" aria-label="Tax dates" flush>
            <ul className="divide-y divide-slate-100">
              {data.taxDates.map((t) => (
                <li key={`${t.kind}-${t.period}`} aria-label={t.label} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900">{t.label}</span>
                    <span className="text-label text-slate-500">{t.dueOn ? `due ${formatDate(t.dueOn)}` : 'Enter the quarterly days in Settings'}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <Badge tone={TAX_TONE[t.state]} size="sm" dot>
                      {t.text}
                    </Badge>
                    {t.kind === 'gstr3b' && t.amountPaise !== null && !t.filed && <span className="text-label text-slate-500">est. {formatRupees(t.amountPaise)}</span>}
                  </div>
                  {t.note && <p className="mt-1 text-label text-slate-500">{t.note}</p>}
                </li>
              ))}
            </ul>
            <p className="border-t border-slate-100 px-4 py-2.5 text-label text-slate-500">
              {COMPLIANCE_NOTE}{' '}
              <Link to="/escalations" hash="due-dates" className="font-medium text-blue-700 hover:underline">
                Record a filing
              </Link>
            </p>
          </Card>
          {data.msme && (
            <Card title="Suppliers under the 45-day limit" aria-label="MSME suppliers">
              <p className="text-sm text-slate-700">
                {data.msme.late ? `${plural(data.msme.late, 'bill')} late, ${formatRupees(data.msme.latePaise)}` : 'None late'}; {plural(data.msme.dueSoon, 'bill')} due in 7 days
              </p>
              <Link to={'/reports?tab=msme' as never} className="mt-1 inline-block text-label font-medium text-blue-700 hover:underline">
                Open MSME dues
              </Link>
            </Card>
          )}
          {data.otherUnlocked.length > 0 && (
            <Card title="Other unlocked months" aria-label="Other unlocked months" flush>
              <ul className="divide-y divide-slate-100">
                {data.otherUnlocked.map((m) => (
                  <li key={m.month} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                    <span className="font-medium text-slate-800">{monthText(m.month)}</span>
                    <span className="text-slate-500">{m.openDocuments ? plural(m.openDocuments, 'open document') : 'no open documents'}</span>
                    <Link to="/" search={((old: Record<string, unknown>) => ({ ...old, month: m.month })) as never} className="font-medium text-blue-700 hover:underline" aria-label={`View ${monthText(m.month)}`}>
                      View
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>

      <Card title={`Open documents dated in ${name}`} aria-label={`Open documents dated in ${name}`} description="Draft, waiting for checking or for approval; oldest first, first 20." flush>
        {data.openDocuments.count === 0 ? (
          <p className="px-4 py-3 text-sm text-slate-600">None. Every document dated in the month is posted.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.openDocuments.rows.map((d) => (
              <li key={`${d.docType}:${d.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <Link to={d.link as never} className="font-medium text-blue-700 hover:underline">
                  {d.label}
                </Link>
                <span className="text-slate-500">{formatDate(d.date)}</span>
                <span className="min-w-0 flex-1 basis-40 truncate text-slate-800">{d.narration}</span>
                <span className="tabular-nums text-slate-900">{formatRupees(d.amountPaise)}</span>
                <span className="text-label text-slate-500">{STATUS_TEXT[d.status] ?? d.status}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {locking && <LockDialog data={data} me={me} name={name} onClose={() => setLocking(false)} onLocked={onLocked} />}
    </>
  );
}

function Figure({ label, value }: { label: string; value: ReactNode }) {
  return (
    <li className="rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-card">
      <span className="block text-xs font-medium text-slate-600 sm:text-sm">{label}</span>
      <span className="mt-1 block text-base font-semibold text-slate-900 tabular-nums sm:text-lg">{value}</span>
    </li>
  );
}

function nextTax(data: MonthCloseRead): string {
  const pending = data.taxDates.filter((t): t is TaxDate & { dueOn: string } => (t.state === 'due' || t.state === 'overdue') && t.dueOn !== null);
  const t = pending.sort((a, b) => a.dueOn.localeCompare(b.dueOn))[0];
  return t ? `${t.label.replace(/ for .*/, '')}: ${t.state === 'overdue' ? 'overdue' : formatDate(t.dueOn)}` : 'None pending';
}

function LockBar({ data, name, ownerOnly, onLock }: { data: MonthCloseRead; name: string; ownerOnly: boolean; onLock: () => void }) {
  if (data.locked) {
    return (
      <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-800">
        <Lock className="size-4" aria-hidden="true" /> Locked on {formatDate(istDate(data.locked.lockedAt))} by {data.locked.lockedByName ?? 'a former user'}. The checks are shown for reference.
      </p>
    );
  }
  if (!data.canLock) return <p className="text-sm text-slate-600">Owner and accountant lock the month.</p>;
  if (ownerOnly)
    return (
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
        The owner locks a month with open documents. Post or discard the {plural(data.openDocuments.count, 'document')} dated in {name}, or ask the owner.
      </p>
    );
  return (
    <div className="flex justify-end">
      <Button icon={Lock} onClick={onLock}>
        {`Lock ${name}`}
      </Button>
    </div>
  );
}

/**
 * The existing lock, `POST /api/periods/:month/lock`. It repeats the checks still open; with
 * documents open in the month it lists them and needs the owner to confirm, because they can
 * then not be posted with a date in this month.
 */
function LockDialog({ data, me, name, onClose, onLocked }: { data: MonthCloseRead; me: SessionUser; name: string; onClose: () => void; onLocked: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const openDocs = data.openDocuments.count;
  const lock = useMutation({
    mutationFn: () => api(`/api/periods/${data.month}/lock`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(`${name} locked`);
      onLocked();
      onClose();
    },
    // A document dated in the month appeared meanwhile: read the month again; the dialog lists it.
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'OPEN_DOCUMENTS_OWNER_LOCKS') onLocked();
    },
  });
  const stillOpen = data.checks.filter((c) => c.id !== 'open_documents' && (c.state === 'open' || c.state === 'error'));
  const needsOwner = openDocs > 0;
  return (
    <Dialog
      title={`Lock ${name}?`}
      description="Nothing can be posted with a date in a locked month. Only the owner can unlock it, from Settings."
      onClose={onClose}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Lock} loading={lock.isPending} disabled={(needsOwner && (!confirmed || me.role !== 'owner')) || lock.isPending} onClick={() => lock.mutate()}>
            {`Lock ${name}`}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <ErrorBanner error={lock.error} shownBelow={['OPEN_DOCUMENTS_OWNER_LOCKS']} />
        {needsOwner && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-amber-900">
            <p className="font-medium">
              {plural(openDocs, 'document')} dated in {name} {openDocs === 1 ? 'is' : 'are'} not posted. After the lock {openDocs === 1 ? 'it' : 'they'} cannot be posted with a date in {name}.
            </p>
            <ul className="mt-2 list-disc space-y-0.5 pl-5">
              {data.openDocuments.rows.map((d) => (
                <li key={`${d.docType}:${d.id}`}>
                  {d.label}, {formatDate(d.date)}, {d.narration}, {formatRupees(d.amountPaise)}
                </li>
              ))}
              {openDocs > data.openDocuments.rows.length && <li>and {openDocs - data.openDocuments.rows.length} more</li>}
            </ul>
          </div>
        )}
        {stillOpen.length > 0 && (
          <div>
            <p className="font-medium text-slate-800">Checks still open</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-slate-700">
              {stillOpen.map((c) => (
                <li key={c.id}>{c.detail}</li>
              ))}
            </ul>
          </div>
        )}
        {needsOwner && me.role !== 'owner' && <p className="recovery font-medium text-slate-800">The owner locks a month with open documents.</p>}
        {needsOwner && me.role === 'owner' && (
          <Checkbox label="As the owner, I lock the month with these documents open" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        )}
      </div>
    </Dialog>
  );
}

