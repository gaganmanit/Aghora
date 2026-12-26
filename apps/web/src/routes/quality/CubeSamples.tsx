import {
  can,
  CEMENT_KIND_LABEL,
  CEMENT_KINDS,
  CUBE_GRADES,
  CUBE_STATUS_LABEL,
  CUBE_TABLE11_NOTE,
  cubeSampleCreateSchema,
  cubeSamplesExpected,
  type CementKind,
  type CubeGrade,
  type CubeStatus,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Card, DataTable, Dialog, Field, formatDate, Input, PageHeader, Select, Textarea, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { SiteSelect, useSites } from '../site/parts';
import { QualityTabs } from './parts';

/** GET /api/cube-samples (Pass 8, 4.3). Results are N/mm², each the average of three cubes. */
export interface CubeSample {
  id: string;
  projectId: string;
  projectCode: string;
  inspectionId: string | null;
  castOn: string;
  element: string;
  grade: CubeGrade;
  fckMpa: number;
  volumeCum: string;
  samples: number;
  samplesExpected: number;
  result7Mpa: string | null;
  result28Mpa: string | null;
  tested28On: string | null;
  due7: string;
  due28: string;
  status: CubeStatus;
  actionNote: string | null;
  actionByName: string | null;
  actionAt: string | null;
  /** Pass 13, 1.6: the delivery lines the pour used, with brand and batch. */
  deliveries?: Array<{ grnLineId: string; grnNo: string | null; grnDate: string; itemName: string; brand: string | null; grade: string | null; batch: string | null }>;
}

export const cubesKey = (projectId: string, inspectionId?: string) => ['quality', 'cubes', projectId, inspectionId ?? null] as const;

const STATUS_TONE: Record<CubeStatus, 'slate' | 'amber' | 'green' | 'red'> = { awaiting_7: 'slate', awaiting_28: 'amber', pass: 'green', below_grade: 'red' };

/** "IS 456 expects 2 samples for 12 m³", or nothing while the volume is not a number. */
export function expectedSentence(volume: string): string | null {
  const v = Number(volume);
  if (!volume.trim() || !Number.isFinite(v) || v <= 0) return null;
  const n = cubeSamplesExpected(v);
  return `IS 456 expects ${n} ${n === 1 ? 'sample' : 'samples'} for ${volume.trim()} m³`;
}

/** The cube register of one site (or one inspection): due dates, results and the grade check. */
export function CubeRegister({ projectId, inspectionId }: { projectId: string; inspectionId?: string }) {
  const me = useMe().data;
  const list = useQuery({
    queryKey: cubesKey(projectId, inspectionId),
    queryFn: () => api<CubeSample[]>(`/api/cube-samples?projectId=${projectId}${inspectionId ? `&inspectionId=${inspectionId}` : ''}`),
    enabled: !!projectId,
  });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CubeSample | null>(null);
  const mayRecord = !!me && can(me.role, 'quality.inspect');
  const today = todayIst();
  const columns: Column<CubeSample>[] = [
    {
      header: 'Cast',
      cell: (c) => (
        <span className="block">
          <span className="block font-medium text-slate-900">{c.element}</span>
          <span className="block text-label text-slate-500">
            {formatDate(c.castOn)} · {c.grade} · {c.volumeCum} m³
          </span>
        </span>
      ),
    },
    {
      header: 'Samples',
      numeric: true,
      cell: (c) => (
        <span className={c.samples < c.samplesExpected ? 'font-medium text-amber-800' : undefined}>
          {c.samples} of {c.samplesExpected}
        </span>
      ),
    },
    { header: '7-day', numeric: true, cell: (c) => (c.result7Mpa ? `${c.result7Mpa}` : <Due date={c.due7} today={today} />) },
    { header: '28-day', numeric: true, cell: (c) => (c.result28Mpa ? `${c.result28Mpa}` : <Due date={c.due28} today={today} />) },
    {
      header: 'Status',
      cell: (c) => (
        <span className="block">
          <Badge tone={STATUS_TONE[c.status]}>{CUBE_STATUS_LABEL[c.status]}</Badge>
          {c.actionNote && <span className="mt-0.5 block text-label text-slate-600">Action: {c.actionNote}</span>}
        </span>
      ),
    },
    ...(mayRecord
      ? [
          {
            header: '',
            cell: (c: CubeSample) =>
              c.actionNote ? null : (
                <Button size="sm" variant="secondary" onClick={() => setEditing(c)} aria-label={`Enter results for ${c.element}`}>
                  {c.status === 'below_grade' ? 'Action' : 'Results'}
                </Button>
              ),
          },
        ]
      : []),
  ];
  return (
    <Card
      flush
      title={<span id="cubes-h">Cube samples</span>}
      aria-labelledby="cubes-h"
      description={`Each result is the average of three cubes, in N/mm². The 28-day result decides. ${CUBE_TABLE11_NOTE}.`}
      actions={
        mayRecord && (
          <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
            Add sample
          </Button>
        )
      }
    >
      <ErrorBanner error={list.error} />
      <DataTable
        bare
        label="Cube samples"
        columns={columns}
        rows={list.data ?? []}
        rowKey={(c) => c.id}
        loading={list.isPending && !!projectId}
        empty={{ icon: FlaskConical, title: 'No cube samples yet', description: 'Add one for each pour: the date, the element, the grade and the volume.' }}
        mobileCard={(c) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-slate-900">{c.element}</p>
              <p className="text-label text-slate-500">
                {formatDate(c.castOn)} · {c.grade} · {c.volumeCum} m³ · {c.samples} of {c.samplesExpected} samples
              </p>
              <p className="text-label text-slate-600">
                7-day {c.result7Mpa ?? `due ${formatDate(c.due7)}`} · 28-day {c.result28Mpa ?? `due ${formatDate(c.due28)}`}
              </p>
              {c.actionNote && <p className="text-label text-slate-600">Action: {c.actionNote}</p>}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Badge tone={STATUS_TONE[c.status]}>{CUBE_STATUS_LABEL[c.status]}</Badge>
              {mayRecord && !c.actionNote && (
                <Button size="sm" variant="secondary" onClick={() => setEditing(c)} aria-label={`Enter results for ${c.element}`}>
                  {c.status === 'below_grade' ? 'Action' : 'Results'}
                </Button>
              )}
            </div>
          </div>
        )}
      />
      {adding && <AddCubeDialog projectId={projectId} inspectionId={inspectionId} onClose={() => setAdding(false)} />}
      {editing && <CubeResultDialog c={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Due({ date, today }: { date: string; today: string }) {
  return <span className={date < today ? 'font-medium text-red-700' : 'text-slate-500'}>{date < today ? `Was due ${formatDate(date)}` : `Due ${formatDate(date)}`}</span>;
}

function AddCubeDialog({ projectId, inspectionId, onClose }: { projectId: string; inspectionId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ castOn: todayIst(), element: '', grade: 'M20' as CubeGrade, volumeCum: '', samples: '', cementKind: '' as CementKind | '' });
  const [tried, setTried] = useState(false);
  const body = { projectId, inspectionId: inspectionId ?? null, castOn: v.castOn, element: v.element, grade: v.grade, volumeCum: v.volumeCum, samples: Number(v.samples), cementKind: v.cementKind || null };
  const parsed = cubeSampleCreateSchema.safeParse(body);
  const problem = (path: string) => (tried && !parsed.success ? parsed.error.issues.find((i) => i.path[0] === path)?.message : undefined);
  const save = useMutation({
    mutationFn: () => api<CubeSample>('/api/cube-samples', { method: 'POST', body }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['quality', 'cubes'] });
      toast.success('Cube sample added');
      onClose();
    },
  });
  const expected = expectedSentence(v.volumeCum);
  return (
    <Dialog
      title="Add cube sample"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => (setTried(true), parsed.success && save.mutate())}>
            Add sample
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Cast on" error={problem('castOn')}>
          <Input type="date" max={todayIst()} value={v.castOn} onChange={(e) => setV({ ...v, castOn: e.target.value })} />
        </Field>
        <Field label="Grade">
          <Select value={v.grade} onChange={(e) => setV({ ...v, grade: e.target.value as CubeGrade })}>
            {CUBE_GRADES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Element" error={problem('element')} className="sm:col-span-2">
          <Input placeholder="e.g. First floor slab" value={v.element} onChange={(e) => setV({ ...v, element: e.target.value })} />
        </Field>
        <Field label="Volume (m³)" error={problem('volumeCum')} hint={expected ?? undefined}>
          <Input inputMode="decimal" value={v.volumeCum} onChange={(e) => setV({ ...v, volumeCum: e.target.value })} />
        </Field>
        <Field label="Samples taken" error={problem('samples')} hint="Three cubes make one sample.">
          <Input inputMode="numeric" value={v.samples} onChange={(e) => setV({ ...v, samples: e.target.value })} />
        </Field>
        {/* Pass 13, 1.5: the cement sets the curing date. */}
        <Field label="Cement" hint="Sets the curing date from the days in Settings.">
          <Select value={v.cementKind} onChange={(e) => setV({ ...v, cementKind: e.target.value as CementKind | '' })}>
            <option value="">Not known</option>
            {CEMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {CEMENT_KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ErrorBanner error={save.error} />
    </Dialog>
  );
}

/** 7-day and 28-day results; on a below-grade result, the engineer's action (owner or manager). */
function CubeResultDialog({ c, onClose }: { c: CubeSample; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const action = c.status === 'below_grade';
  const engineer = me.role === 'owner' || me.role === 'manager';
  const [r7, setR7] = useState(c.result7Mpa ?? '');
  const [r28, setR28] = useState(c.result28Mpa ?? '');
  const [tested, setTested] = useState(c.tested28On ?? todayIst());
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<CubeSample>(`/api/cube-samples/${c.id}`, {
        method: 'PATCH',
        body: action ? { actionNote: note } : { result7Mpa: r7.trim() || null, result28Mpa: r28.trim() || null, ...(r28.trim() ? { tested28On: tested } : {}) },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['quality', 'cubes'] });
      toast.success(action ? "Engineer's action recorded" : 'Results saved');
      onClose();
    },
    // Someone else recorded the action meanwhile: read the register again; the dialog explains it.
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'CUBE_ACTION_RECORDED') void qc.invalidateQueries({ queryKey: ['quality', 'cubes'] });
    },
  });
  const recorded = save.error instanceof ApiError && save.error.code === 'CUBE_ACTION_RECORDED';
  return (
    <Dialog
      title={action ? `Engineer's action: ${c.element}` : `Results: ${c.element}`}
      description={`${c.grade} (fck ${c.fckMpa} N/mm²), cast ${formatDate(c.castOn)}. 7-day due ${formatDate(c.due7)}, 28-day due ${formatDate(c.due28)}.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {(!action || engineer) && (
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
          )}
        </>
      }
    >
      {action ? (
        engineer ? (
          <Field label="Engineer's action" hint="For example: core test ordered, or member to be strengthened.">
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        ) : (
          <Callout tone="warning" title="Below grade">
            The 28-day result {c.result28Mpa} N/mm² is below {c.fckMpa}. An owner or a manager records the engineer's action.
          </Callout>
        )
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="7-day result (N/mm²)">
            <Input inputMode="decimal" value={r7} onChange={(e) => setR7(e.target.value)} />
          </Field>
          <Field label="28-day result (N/mm²)">
            <Input inputMode="decimal" value={r28} onChange={(e) => setR28(e.target.value)} />
          </Field>
          {r28.trim() && (
            <Field label="Tested on">
              <Input type="date" value={tested} onChange={(e) => setTested(e.target.value)} />
            </Field>
          )}
        </div>
      )}
      <PourDeliveries c={c} />
      {recorded && (
        <p className="recovery mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
          Someone recorded the engineer's action while you were writing, so the results stay as they are. Close this and see the action in the register.
        </p>
      )}
      <ErrorBanner error={save.error} shownBelow={['CUBE_ACTION_RECORDED']} />
    </Dialog>
  );
}

/** /quality/cubes: the cube register by site (Pass 8, 4.3). */
export function CubeSamplesPage({ projectId: initial }: { projectId?: string }) {
  const sites = useSites().data ?? [];
  const [projectId, setProjectId] = useState(initial ?? '');
  const site = projectId || (sites.length === 1 ? sites[0]!.id : '');
  return (
    <div>
      <PageHeader title="Quality" description="Cubes from each pour, their 7-day and 28-day results, and any below the grade." tabs={<QualityTabs />} />
      <div className="mb-4 max-w-sm">
        <Field label="Site">
          <SiteSelect value={site} onChange={setProjectId} />
        </Field>
      </div>
      {site ? <CubeRegister projectId={site} /> : <p className="text-sm text-slate-600">Choose a site to see its cube samples.</p>}
    </div>
  );
}

/**
 * Pass 13, 1.6: the deliveries (cement, steel) a pour used. Below grade, they are listed with
 * brand and batch for the engineer; the site picks them from the site's posted deliveries.
 */
function PourDeliveries({ c }: { c: CubeSample }) {
  const qc = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set((c.deliveries ?? []).map((d) => d.grnLineId)));
  const options = useQuery({
    queryKey: ['quality', 'cubes', 'delivery-options', c.id],
    queryFn: () => api<Array<{ grnLineId: string; grnNo: string | null; grnDate: string; itemName: string; brand: string | null; batch: string | null; needsCertificate: boolean }>>(`/api/cube-samples/${c.id}/delivery-options`),
    enabled: picking,
  });
  const save = useMutation({
    mutationFn: () => api<CubeSample>(`/api/cube-samples/${c.id}/deliveries`, { method: 'PUT', body: { grnLineIds: [...chosen] } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['quality', 'cubes'] });
      toast.success('Deliveries saved for this pour');
      setPicking(false);
    },
  });
  const named = c.deliveries ?? [];
  const line = (d: { grnNo: string | null; grnDate: string; itemName: string; brand: string | null; batch: string | null }) =>
    [d.itemName, d.brand, d.batch ? `batch ${d.batch}` : null, d.grnNo ?? formatDate(d.grnDate)].filter(Boolean).join(' · ');
  return (
    <section aria-labelledby={`pour-deliveries-${c.id}`} className="mt-4">
      <h3 id={`pour-deliveries-${c.id}`} className="text-sm font-semibold text-slate-900">
        {c.status === 'below_grade' ? 'Batches used in this pour' : 'Deliveries used'}
      </h3>
      {named.length === 0 && !picking && <p className="text-sm text-slate-500">None named yet.</p>}
      {!picking && (
        <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
          {named.map((d) => (
            <li key={d.grnLineId}>{line(d)}</li>
          ))}
        </ul>
      )}
      {picking ? (
        <div className="mt-2 space-y-2">
          <ErrorBanner error={options.error ?? save.error} />
          {options.data && options.data.length === 0 && <p className="text-sm text-slate-500">No deliveries at this site up to the pour date.</p>}
          {(options.data ?? []).map((o) => (
            <label key={o.grnLineId} className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
              <input
                type="checkbox"
                className="size-4"
                checked={chosen.has(o.grnLineId)}
                onChange={(e) => setChosen((prev) => { const next = new Set(prev); if (e.target.checked) next.add(o.grnLineId); else next.delete(o.grnLineId); return next; })}
              />
              {line(o)}
            </label>
          ))}
          <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>
            Save deliveries
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => setPicking(true)}>
          Name deliveries
        </Button>
      )}
    </section>
  );
}
