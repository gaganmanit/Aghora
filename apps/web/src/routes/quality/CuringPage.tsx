import { can, CEMENT_KIND_LABEL, ERROR_MESSAGES, type CementKind } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, Droplets } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, buttonClass, Callout, Card, Dialog, Field, formatDate, Input, PageHeader, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { SiteSelect, useSites } from '../site/parts';
import { QualityTabs } from './parts';

/** GET /api/pours/curing (Pass 13, 1.5). No money. */
interface CuringPour {
  id: string;
  projectId: string;
  projectCode: string;
  castOn: string;
  element: string;
  grade: string;
  cementKind: CementKind | null;
  curingUntil: string | null;
  propsOutAfter: string | null;
  propsOutOn: string | null;
  propsOutEngineer: string | null;
  ticked: string[];
  missed: string[];
  curingDone: boolean;
}
interface CuringView { daysSet: boolean; ask: string | null; pours: CuringPour[] }

const SETTINGS_PATH: string = '/settings';
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dayOf = (date: string) => Number(date.slice(8, 10));
const curingKey = (projectId: string) => ['quality', 'curing', projectId] as const;

/**
 * Pass 13, 1.5: /quality/curing. Each pour's curing days from the day after the pour to its
 * curing date: tick today's (or a missed day's) curing, see the days missed in red, and record
 * props out; before the props-out date that asks for the engineer's name and why.
 */
export function CuringPage({ projectId: initial }: { projectId?: string }) {
  const me = useMe().data;
  const sites = useSites().data ?? [];
  const [projectId, setProjectId] = useState(initial ?? '');
  const site = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const q = useQuery({ queryKey: curingKey(site), queryFn: () => api<CuringView>(`/api/pours/curing?projectId=${site}`), enabled: !!site, refetchOnWindowFocus: 'always' });
  const canRecord = !!me && can(me.role, 'quality.inspect');
  const [propsFor, setPropsFor] = useState<CuringPour | null>(null);
  const pours = q.data?.pours ?? [];
  const active = pours.filter((p) => !p.curingDone || !p.propsOutOn);
  return (
    <div>
      <PageHeader title="Quality" description="Curing each day after a pour, and when the props can come out." tabs={<QualityTabs />} />
      <div className="mb-4 max-w-sm">
        <Field label="Site">
          <SiteSelect value={site} onChange={setProjectId} />
        </Field>
      </div>
      {q.data?.ask && (
        <Callout
          tone="warning"
          className="mb-4"
          action={
            me && can(me.role, 'settings.write') ? (
              <Link to={SETTINGS_PATH} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                Open Settings
              </Link>
            ) : undefined
          }
        >
          {q.data.ask}
        </Callout>
      )}
      <ErrorBanner error={q.error} />
      {!site && <p className="text-sm text-slate-600">Choose a site to see its pours.</p>}
      {site && q.data && active.length === 0 && <p className="text-sm text-slate-600">No pours to cure or props to take out. Pours are added in Concrete cubes.</p>}
      <ul className="space-y-3">
        {active.map((p) => (
          <li key={p.id}>
            <PourCard pour={p} canRecord={canRecord} onPropsOut={() => setPropsFor(p)} />
          </li>
        ))}
      </ul>
      {propsFor && <PropsOutDialog pour={propsFor} onClose={() => setPropsFor(null)} />}
    </div>
  );
}

function PourCard({ pour, canRecord, onPropsOut }: { pour: CuringPour; canRecord: boolean; onPropsOut: () => void }) {
  const qc = useQueryClient();
  const today = todayIst();
  const tick = useMutation({
    mutationFn: (date: string) => api(`/api/pours/${pour.id}/curing`, { method: 'POST', body: { date } }),
    onSuccess: async (_r, date) => {
      toast.success(`Curing recorded for ${formatDate(date)}`);
      await qc.invalidateQueries({ queryKey: curingKey(pour.projectId) });
    },
  });
  const days: string[] = [];
  if (pour.curingUntil) for (let d = plusDays(pour.castOn, 1); d <= pour.curingUntil; d = plusDays(d, 1)) days.push(d);
  const ticked = new Set(pour.ticked), missed = new Set(pour.missed);
  return (
    <Card className="p-3 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-slate-900">{pour.element}</p>
          <p className="text-label text-slate-500">
            {pour.projectCode} · poured {formatDate(pour.castOn)} · {pour.grade}
            {pour.cementKind ? ` · ${CEMENT_KIND_LABEL[pour.cementKind]}` : ''}
          </p>
        </div>
        {pour.missed.length > 0 && (
          <Badge tone="red" size="sm">
            {pour.missed.length} {pour.missed.length === 1 ? 'day' : 'days'} missed
          </Badge>
        )}
      </div>
      <p className="mt-2 text-sm text-slate-700">
        {pour.curingUntil ? `Cure until ${formatDate(pour.curingUntil)}` : pour.cementKind ? 'No curing date: the days for this cement are not in Settings' : 'No curing date: the cement is not recorded'}
      </p>
      {days.length > 0 && (
        <ol aria-label={`Curing days: ${pour.element}`} className="mt-2 flex flex-wrap gap-1.5">
          {days.map((d) => {
            const done = ticked.has(d), miss = missed.has(d), future = d > today;
            const label = `${formatDate(d)}: ${done ? 'cured' : miss ? 'missed' : future ? 'to come' : 'not yet recorded'}`;
            return (
              <li key={d}>
                <button
                  type="button"
                  aria-label={label}
                  title={label}
                  disabled={!canRecord || done || future || tick.isPending}
                  onClick={() => tick.mutate(d)}
                  className={`flex size-11 flex-col items-center justify-center rounded-lg text-xs font-semibold tabular-nums ring-1 ring-inset ${
                    done ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : miss ? 'bg-red-50 text-red-700 ring-red-300' : future ? 'bg-slate-50 text-slate-400 ring-slate-200' : 'bg-white text-slate-800 ring-blue-300'
                  }`}
                >
                  {done ? <Check className="size-4" aria-hidden="true" /> : null}
                  {dayOf(d)}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <ErrorBanner error={tick.error} />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
        <p className="text-sm text-slate-700">
          {pour.propsOutOn
            ? `Props out ${formatDate(pour.propsOutOn)}${pour.propsOutEngineer ? `, early with ${pour.propsOutEngineer}` : ''}`
            : pour.propsOutAfter
              ? `Props out after ${formatDate(pour.propsOutAfter)}`
              : 'No props-out date'}
        </p>
        {!pour.propsOutOn && canRecord && (
          <Button size="sm" variant="secondary" onClick={onPropsOut}>
            Props out
          </Button>
        )}
      </div>
    </Card>
  );
}

function PropsOutDialog({ pour, onClose }: { pour: CuringPour; onClose: () => void }) {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIst());
  const [engineerName, setEngineerName] = useState('');
  const [reason, setReason] = useState('');
  const early = !!pour.propsOutAfter && date < pour.propsOutAfter;
  const save = useMutation({
    mutationFn: () => api(`/api/pours/${pour.id}/props-out`, { method: 'POST', body: { date, ...(early ? { engineerName: engineerName.trim() || null, reason: reason.trim() || null } : {}) } }),
    onSuccess: async () => {
      toast.success('Props out recorded');
      await qc.invalidateQueries({ queryKey: curingKey(pour.projectId) });
      onClose();
    },
  });
  const code = save.error instanceof ApiError ? save.error.code : null;
  return (
    <Dialog
      title="Props out"
      description={`${pour.element}, poured ${formatDate(pour.castOn)}.`}
      icon={Droplets}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => !save.isPending && save.mutate()}>
            Record props out
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} shownBelow={['PROPS_OUT_ENGINEER']} />
        <Field label="Props out on">
          <Input type="date" value={date} min={pour.castOn} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {early && (
          <>
            <Callout tone="warning">{code === 'PROPS_OUT_ENGINEER' ? save.error!.message : ERROR_MESSAGES.PROPS_OUT_ENGINEER(formatDate(pour.propsOutAfter!))}</Callout>
            <Field label="Engineer's name">
              <Input value={engineerName} onChange={(e) => setEngineerName(e.target.value)} />
            </Field>
            <Field label="Reason">
              <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </>
        )}
      </div>
    </Dialog>
  );
}
