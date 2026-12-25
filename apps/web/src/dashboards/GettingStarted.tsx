import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, ChevronDown, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useMe } from '../auth';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, Dialog, Field, formatDate, formatIstDate, PageHeader, Skeleton, Textarea, type BadgeTone } from '../components/ui';
import { AskForSite } from '../routes/dashboard';
import { LocationHelpText } from '../routes/labour/LocationHelp';
import { scheduleIstRollover } from './rollover';
import { GETTING_STARTED_KEY, gettingStartedQuery } from './setup';

/** Pass 11, 4.13: the read behind design 11 (`GET /api/dashboard/getting-started`). */
export type StepState = 'done' | 'todo' | 'waiting' | 'cannot' | 'not_needed';
export type OptionalStep = 'opening_balances' | 'staff_manager' | 'staff_accountant' | 'trade_rates';
export interface SetupStep {
  id: string;
  n: number;
  group: string;
  title: string;
  who: 'Owner' | 'Accountant' | 'Manager' | 'Supervisor';
  state: StepState;
  stateText: string;
  optional: boolean;
  link: string | null;
  action: string | null;
  askOwner: boolean;
  notNeeded: { byName: string | null; at: string; reason: string } | null;
  optionalKeys: OptionalStep[];
  caNote: string | null;
}
export interface SetupGroup {
  id: string;
  title: string;
  done: number;
  total: number;
  steps: SetupStep[];
}
export interface GettingStartedBody {
  view: 'office' | 'supervisor';
  today: string;
  done: number;
  total: number;
  next: Pick<SetupStep, 'id' | 'n' | 'title' | 'who' | 'link' | 'action' | 'askOwner' | 'stateText'> | null;
  groups: SetupGroup[];
  allDone: boolean;
  canMarkNotNeeded: boolean;
  askOffice?: boolean;
  limits: string[];
}

const TONE: Record<StepState, BadgeTone> = { done: 'green', todo: 'amber', waiting: 'slate', cannot: 'red', not_needed: 'slate' };
const OPTIONAL_LABEL: Record<OptionalStep, string> = {
  opening_balances: 'Not needed',
  trade_rates: 'Not needed',
  staff_manager: 'No manager needed',
  staff_accountant: 'No accountant needed',
};

/** A link from the API: a path with an optional #section, opened inside the app. */
function AppLink({ to, className, children }: { to: string; className?: string; children: React.ReactNode }) {
  const [path, hash] = to.split('#');
  return (
    <Link to={(path || '/') as never} hash={hash} className={className}>
      {children}
    </Link>
  );
}

function NotNeededDialog({ step, keyName, onClose }: { step: SetupStep; keyName: OptionalStep; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => api<GettingStartedBody>('/api/dashboard/getting-started/not-needed', { method: 'PUT', body: { step: keyName, reason: reason.trim() } }),
    onSuccess: (body) => {
      qc.setQueryData(GETTING_STARTED_KEY, body);
      onClose();
    },
  });
  return (
    <Dialog
      onClose={onClose}
      title={`${step.title}: ${OPTIONAL_LABEL[keyName].toLowerCase()}`}
      description="Say why, so the next person knows. You can take this back later."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={reason.trim().length < 3} onClick={() => save.mutate()}>
            Mark not needed
          </Button>
        </>
      }
    >
      <ErrorBanner error={save.error} />
      <Field label="Why is it not needed?">
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </Field>
    </Dialog>
  );
}

function StepRow({ s, onRetry, onNotNeeded, onUndo }: { s: SetupStep; onRetry: () => void; onNotNeeded: (k: OptionalStep) => void; onUndo: (k: OptionalStep) => void }) {
  const failed = s.state === 'cannot' && s.stateText.endsWith('Retry.');
  return (
    <li aria-label={s.title} className="grid min-w-0 gap-1.5 py-3 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_7rem_auto] md:items-center md:gap-3">
      <span className={s.state === 'done' ? 'text-sm text-slate-600' : 'text-sm font-medium text-slate-900'}>{s.title}</span>
      <span className="min-w-0">
        <Badge tone={TONE[s.state]} size="sm" dot className="max-w-full whitespace-normal!">
          {s.stateText}
        </Badge>
        {s.caNote && <span className="ml-2 text-label text-slate-500">{s.caNote}</span>}
        {s.notNeeded && (
          <span className="mt-0.5 block text-label text-slate-500">
            {s.notNeeded.byName ?? 'The owner'}, {formatIstDate(s.notNeeded.at)}
          </span>
        )}
      </span>
      <span className="text-label text-slate-500">{s.who}</span>
      <span className="flex flex-wrap items-center gap-2">
        {failed && (
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={onRetry}>
            Retry
          </Button>
        )}
        {s.state !== 'done' && s.state !== 'not_needed' && s.link && s.action && (
          <AppLink to={s.link} className="text-sm font-medium text-blue-700 hover:underline">
            {s.action}
          </AppLink>
        )}
        {s.state !== 'done' && s.state !== 'not_needed' && s.askOwner && <span className="text-label text-slate-500">Ask the owner</span>}
        {s.state === 'done' && s.link && (
          <AppLink to={s.link} className="text-label text-slate-500 hover:text-slate-800 hover:underline">
            Open
          </AppLink>
        )}
        {s.optionalKeys.map((k) => (
          <Button key={k} size="sm" variant="ghost" onClick={() => onNotNeeded(k)}>
            {OPTIONAL_LABEL[k]}
          </Button>
        ))}
        {s.notNeeded && s.optional && s.state === 'not_needed' && (
          <Button size="sm" variant="ghost" onClick={() => onUndo(s.id as OptionalStep)}>
            Needed after all
          </Button>
        )}
      </span>
    </li>
  );
}

function GroupCard({ g, children }: { g: SetupGroup; children: React.ReactNode }) {
  // A finished group folds to one line; it opens on a tap.
  const finished = g.total > 0 && g.done === g.total;
  const [open, setOpen] = useState(!finished);
  useEffect(() => setOpen(!finished), [finished]);
  const id = `setup-group-${g.id}`;
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-xl border border-slate-200 bg-white px-4 shadow-card">
      <h2 id={`${id}-h`} className="text-sm font-semibold tracking-wide text-slate-700 uppercase">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="flex min-h-12 w-full items-center justify-between gap-3 text-left">
          <span>{g.title}</span>
          <span className="flex items-center gap-2 text-label font-medium tracking-normal normal-case text-slate-500">
            {g.done} of {g.total}
            {finished && ' · Done'}
            <ChevronDown className={open ? 'size-4 rotate-180 transition-transform' : 'size-4 transition-transform'} aria-hidden="true" />
          </span>
        </button>
      </h2>
      {open && (
        <ul id={id} className="divide-y divide-slate-100 border-t border-slate-100">
          {children}
        </ul>
      )}
    </section>
  );
}

/**
 * Pass 11, 4.13 (research AN1, U1): design 11, Getting started. What must be done before the first
 * project can run here, what is next, and who does it. Every state is read from the records.
 */
export function GettingStarted() {
  const me = useMe().data;
  const qc = useQueryClient();
  const query = useQuery({ ...gettingStartedQuery, retry: false });
  const [marking, setMarking] = useState<{ step: SetupStep; key: OptionalStep } | null>(null);
  const undo = useMutation({
    mutationFn: (step: OptionalStep) => api<GettingStartedBody>('/api/dashboard/getting-started/not-needed', { method: 'PUT', body: { step, reason: null } }),
    onSuccess: (body) => qc.setQueryData(GETTING_STARTED_KEY, body),
  });
  // "Today" (the supervisor's attendance and report) moves on at Indian midnight.
  useEffect(() => scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: GETTING_STARTED_KEY })), [qc]);
  // A failed or denied read clears the figures.
  const data = query.error ? undefined : query.data;
  const retry = () => void query.refetch();
  const supervisor = data?.view === 'supervisor';

  return (
    <div className="min-w-0">
      <PageHeader
        title={supervisor ? 'Your first day' : 'Getting started'}
        description={supervisor ? 'Four things for your first day at the site.' : 'What must be done before the first project runs here, what is next, and who does it.'}
        meta={
          data ? (
            <>
              <span>{formatDate(data.today)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-slate-800">
                {data.done} of {data.total} done
              </span>
            </>
          ) : null
        }
        actions={
          <Button variant="secondary" size="sm" icon={RefreshCw} loading={query.isFetching} onClick={retry}>
            Refresh
          </Button>
        }
      />
      <ErrorBanner error={query.error ?? undo.error} />
      {!data && !query.error && (
        <div aria-busy="true" aria-label="Loading Getting started" className="space-y-3">
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      )}
      {data && (
        <div className="space-y-3">
          {data.allDone ? (
            <section aria-label="Set up is complete" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-base font-semibold text-emerald-900">Set up is complete</p>
              {!supervisor && (
                <p className="mt-1 text-sm text-emerald-900">
                  Choose your everyday dashboard:{' '}
                  <Link to={'/' as never} search={{ design: 'site-day' } as never} className="font-medium underline">
                    Site day
                  </Link>
                  ,{' '}
                  <Link to={'/' as never} search={{ design: 'month-close' } as never} className="font-medium underline">
                    Month close
                  </Link>{' '}
                  or{' '}
                  <Link to={'/' as never} search={{ design: 'handover-readiness' } as never} className="font-medium underline">
                    Handover readiness
                  </Link>
                  .
                </p>
              )}
            </section>
          ) : (
            data.next && (
              <section aria-label="Next" className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                <p className="text-micro font-semibold tracking-wider text-blue-700 uppercase">Next</p>
                <p className="mt-1 text-base font-semibold text-slate-900">{data.next.title}</p>
                <p className="mt-0.5 text-sm text-slate-700">
                  {data.next.stateText}. {data.next.who === 'Supervisor' ? 'The supervisor does this.' : `The ${data.next.who.toLowerCase()} does this.`}
                </p>
                {data.next.link && data.next.action ? (
                  <AppLink to={data.next.link} className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline">
                    {data.next.action}
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </AppLink>
                ) : (
                  data.next.askOwner && <p className="mt-2 text-sm font-medium text-slate-700">Ask the owner</p>
                )}
              </section>
            )
          )}
          {supervisor && data.askOffice && me && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="mb-2 text-sm text-amber-900">You have no site yet. Ask the office to add you.</p>
              <AskForSite name={me.name} />
            </div>
          )}
          {data.groups.map((g) => (
            <GroupCard key={g.id} g={g}>
              {g.steps.map((s) => (
                <StepRow key={s.id} s={s} onRetry={retry} onNotNeeded={(k) => setMarking({ step: s, key: k })} onUndo={(k) => undo.mutate(k)} />
              ))}
            </GroupCard>
          ))}
          {supervisor && (
            <section aria-label="Help for the phone" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-card">
              <div>
                <p className="text-sm font-semibold text-slate-900">Add to home screen</p>
                <p className="mt-0.5 text-sm text-slate-700">
                  In Chrome, open the menu (three dots) and choose Add to home screen. On an iPhone, press Share and choose Add to Home Screen. The app then opens like any other.
                </p>
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Allow location at the site</p>
                <LocationHelpText className="mt-1" />
              </div>
            </section>
          )}
          <ul className="space-y-0.5 text-label text-slate-500">
            {data.limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {marking && <NotNeededDialog step={marking.step} keyName={marking.key} onClose={() => setMarking(null)} />}
    </div>
  );
}
