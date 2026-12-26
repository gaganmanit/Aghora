import { can, normalizeMilestone, QA_STAGE_LABEL, type QaItemResult } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Ban, CalendarDays, Check, CheckCheck, ClipboardList, FolderKanban, Flag, HardHat, MapPin, RotateCcw, Save, Send, ShieldAlert, UserRound, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { CubeRegister } from './CubeSamples';

/** Stages that pour concrete: their inspection keeps the cube samples (Pass 8, 4.3). */
const CONCRETE_STAGES = new Set<string>(['pcc', 'rcc_footing', 'rcc_column', 'rcc_slab']);
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, Callout, Card, cn, DetailList, DocPageSkeleton, formatDate, PageHeader, StatusBadge, StickyBar, Textarea, toast } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { Figure, PhotosCard } from '../site/parts';
import { NewInspectionDialog } from './InspectionsPage';
import { docKey, listKey, QUALITY_PATH, type InspectionDetail, type InspectionItem } from './types';

const STEPS = { submit: 'Checked and sent for sign-off', approve: 'Signed off', reject: 'Sent back to the inspector', cancel: 'Cancelled', discard: 'Discarded' };

/** Compare recorded checklist metadata only; each re-inspection makes its own judgements. */
function sameRecordedChecklist(a: InspectionDetail, b: InspectionDetail) {
  return a.templateName === b.templateName && a.stage === b.stage && a.items.length === b.items.length && a.items.every((item, index) => {
    const other = b.items[index];
    return !!other && item.lineNo === other.lineNo && item.text === other.text && item.critical === other.critical && item.hint === other.hint;
  });
}

export function InspectionDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('qa_inspection', id), queryFn: () => api<InspectionDetail>(`/api/qa-inspections/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={QUALITY_PATH} backLabel="Inspections" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return q.data.status === 'draft' && q.data.createdBy === me.id ? <Checksheet key={`${q.data.id}-${q.data.updatedAt ?? ''}`} r={q.data} /> : <InspectionView r={q.data} />;
}

function Header({ r, actions }: { r: InspectionDetail; actions?: React.ReactNode }) {
  return (
    <PageHeader
      eyebrow={<BackLink to={QUALITY_PATH}>Inspections</BackLink>}
      title={r.templateName}
      badge={<StatusBadge status={r.status} />}
      meta={
        <>
          {r.docNo && <span className="font-medium text-slate-700 tabular-nums">{r.docNo}</span>}
          {r.docNo && <span aria-hidden="true">·</span>}
          <span>{r.projectCode}</span>
          <span aria-hidden="true">·</span>
          <span>{r.location}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{formatDate(r.inspectionDate)}</span>
        </>
      }
      actions={actions}
    />
  );
}

interface Mark {
  result: QaItemResult | null;
  remark: string;
}

const CHOICES: Array<{ value: QaItemResult; label: string; icon: typeof Check; on: string }> = [
  { value: 'pass', label: 'Pass', icon: Check, on: 'border-emerald-600 bg-emerald-600 text-white' },
  { value: 'fail', label: 'Fail', icon: X, on: 'border-red-600 bg-red-600 text-white' },
  { value: 'na', label: 'N/A', icon: Ban, on: 'border-slate-600 bg-slate-600 text-white' },
];

/** The inspector's sheet: pass, fail or not applicable per check, what is wrong for a fail, photos. */
function Checksheet({ r }: { r: InspectionDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [marks, setMarks] = useState<Record<number, Mark>>(() => Object.fromEntries(r.items.map((i) => [i.lineNo, { result: i.result, remark: i.remark ?? '' }])));
  const [tried, setTried] = useState(false);
  const set = (lineNo: number, patch: Partial<Mark>) => setMarks((m) => ({ ...m, [lineNo]: { ...m[lineNo]!, ...patch } }));
  const done = r.items.filter((i) => marks[i.lineNo]?.result).length;
  const fails = r.items.filter((i) => marks[i.lineNo]?.result === 'fail');
  const unexplained = fails.filter((i) => !marks[i.lineNo]!.remark.trim());
  const photos = r.attachments.length;
  const inputId = `qi-file-${r.id}`;
  const original = useQuery({
    queryKey: docKey('qa_inspection', r.reinspectionOf ?? ''),
    queryFn: () => api<InspectionDetail>(`/api/qa-inspections/${r.reinspectionOf}`),
    enabled: !!r.reinspectionOf,
  });
  const source = original.data;
  const wrongMilestone = !!source && normalizeMilestone(source.milestone ?? '') !== normalizeMilestone(r.milestone ?? '');
  const wrongIdentity = !!source && (source.id !== r.reinspectionOf || source.projectId !== r.projectId || source.templateId !== r.templateId);
  const wrongChecks = !!source && !sameRecordedChecklist(source, r);
  const sourcePending = !!r.reinspectionOf && !source;
  const itemMarks = () => r.items.map((i) => ({ lineNo: i.lineNo, result: marks[i.lineNo]!.result, remark: marks[i.lineNo]!.remark.trim() || null }));
  const restore = useMutation({
    mutationFn: () => api<InspectionDetail>(`/api/qa-inspections/${r.id}`, {
      method: 'PATCH', body: { milestone: source!.milestone, items: itemMarks() },
    }),
    onSuccess: (saved) => qc.setQueryData(docKey('qa_inspection', r.id), saved),
  });
  const identityBlocked = sourcePending || original.isError || wrongMilestone || wrongIdentity || wrongChecks || restore.isPending;

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      await api(`/api/qa-inspections/${r.id}`, {
        method: 'PATCH',
        body: { items: itemMarks() },
      });
      return submit ? api<InspectionDetail>(`/api/qa-inspections/${r.id}/submit`, { method: 'POST', body: {} }) : api<InspectionDetail>(`/api/qa-inspections/${r.id}`);
    },
    onSuccess: async (saved, submit) => {
      qc.setQueryData(docKey('qa_inspection', r.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('qa_inspection') }), qc.invalidateQueries({ queryKey: ['approvals'] }), qc.invalidateQueries({ queryKey: ['quality'] })]);
      toast.success(submit ? 'Sent for sign-off' : 'Saved');
    },
  });
  const discard = useMutation({
    mutationFn: () => api(`/api/qa-inspections/${r.id}/discard`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: listKey('qa_inspection') });
      toast.success('Inspection discarded');
      void navigate({ to: QUALITY_PATH });
    },
  });
  const submit = () => {
    setTried(true);
    if (!identityBlocked && done === r.items.length && unexplained.length === 0 && photos > 0) save.mutate(true);
  };

  return (
    <div className="pb-4">
      <Header
        r={r}
        actions={
          <Button variant="danger-soft" loading={discard.isPending} onClick={() => discard.mutate()}>
            Discard
          </Button>
        }
      />
      {r.reinspectionOfNo && (
        <Callout tone="info" icon={RotateCcw} className="mb-5">
          A signed pass clears inspection {r.reinspectionOfNo}. Any other failed checks on this milestone remain open.
        </Callout>
      )}
      {sourcePending && !original.error && <p role="status" className="mb-4 text-sm text-slate-600">Checking the original inspection…</p>}
      {r.reinspectionOf && original.error && (
        <Callout tone="warning" className="mb-5" title="Original inspection could not be checked" action={<Button variant="secondary" size="sm" onClick={() => void original.refetch()}>Retry original inspection</Button>}>
          Your checklist entries are kept here while you retry.
        </Callout>
      )}
      {wrongIdentity && (
        <Callout tone="warning" className="mb-5" title="This draft uses a different site or checklist">
          Start a re-inspection from the original inspection to use the correct site and checklist.
        </Callout>
      )}
      {wrongChecks && !wrongIdentity && (
        <Callout tone="warning" role="alert" className="mb-5" title="This draft has different checks" action={
          <Link to="/quality/$id" params={{ id: r.reinspectionOf! }} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Open original inspection</Link>
        }>
          Your entries and photos remain here. These checks differ from the original inspection. Discard this draft, then start a re-inspection from the original to repeat its recorded checks. The quality hold remains.
        </Callout>
      )}
      {wrongMilestone && !wrongIdentity && !wrongChecks && (
        <Callout tone="warning" className="mb-5" title="Restore this draft’s original milestone" action={
          <Button variant="secondary" size="sm" loading={restore.isPending} onClick={() => restore.mutate()}>Restore original milestone</Button>
        }>
          The original inspection uses {source!.milestone ? `“${source!.milestone}”` : 'no billing milestone'}. Restoring it also saves your current checklist entries.
        </Callout>
      )}
      <div className="mb-5 grid grid-cols-3 gap-3">
        <Figure label="Checked" value={`${done} of ${r.items.length}`} />
        <Figure label="Failed" value={fails.length} tone={fails.length ? 'red' : 'green'} />
        <Figure label="Photos" value={photos} tone={photos ? 'green' : 'amber'} sub={photos ? undefined : 'At least one needed'} />
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <Card
          flush
          title={`${QA_STAGE_LABEL[r.stage]} checks`}
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={CheckCheck}
              onClick={() => {
                for (const i of r.items) if (!marks[i.lineNo]?.result) set(i.lineNo, { result: 'pass' });
              }}
            >
              Pass the rest
            </Button>
          }
        >
          <ol className="divide-y divide-slate-100">
            {r.items.map((i) => {
              const m = marks[i.lineNo]!;
              const missingRemark = tried && m.result === 'fail' && !m.remark.trim();
              return (
                <li key={i.lineNo} className={cn('px-4 py-4 md:px-5', m.result === 'fail' && 'bg-red-50/50', tried && !m.result && 'bg-amber-50/50')}>
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-slate-900">
                        <span className="mr-1.5 text-slate-400 tabular-nums">{i.lineNo}.</span>
                        {i.text}
                        {i.critical && (
                          <Badge tone="red" size="sm" className="ml-2 align-middle">
                            Critical
                          </Badge>
                        )}
                      </p>
                      {i.hint && <p className="mt-1 text-label text-slate-500">{i.hint}</p>}
                    </div>
                    <div role="radiogroup" aria-label={`Check ${i.lineNo}`} className="grid shrink-0 grid-cols-3 gap-1.5 md:w-60">
                      {CHOICES.map((c) => {
                        const on = m.result === c.value;
                        return (
                          <button
                            key={c.value}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            onClick={() => set(i.lineNo, { result: on ? null : c.value })}
                            className={cn(
                              'inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-blue-500/25 focus-visible:outline-none md:h-9',
                              on ? c.on : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                            )}
                          >
                            <c.icon className="size-4" aria-hidden="true" />
                            {c.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {(m.result === 'fail' || m.remark) && (
                    <Textarea
                      aria-label={`Check ${i.lineNo} remark`}
                      rows={2}
                      maxLength={300}
                      className="mt-3"
                      aria-invalid={missingRemark || undefined}
                      placeholder={m.result === 'fail' ? 'What is wrong and the rework needed (needed)' : 'Remark'}
                      value={m.remark}
                      onChange={(e) => set(i.lineNo, { remark: e.target.value })}
                    />
                  )}
                  {missingRemark && <p className="mt-1 text-label font-medium text-red-700">Say what failed.</p>}
                </li>
              );
            })}
          </ol>
        </Card>
        <div className="min-w-0 space-y-5">
          <PhotosCard docType="qa_inspection" docId={r.id} files={r.attachments} canAdd inputId={inputId} queryKey={docKey('qa_inspection', r.id)} title="Photos of the work" empty="No photos yet. Add at least one: the reinforcement, the shuttering, the finish." />
          <Card flush>
            <DetailList
              columns={2}
              items={[
                { label: 'Site', icon: FolderKanban, value: r.projectCode, sub: r.projectName },
                { label: 'Milestone', icon: Flag, value: r.milestone ?? <span className="text-slate-400">None</span> },
                { label: 'Whose work', icon: HardHat, value: workChecked(r), sub: r.workOrderTitle ?? undefined },
              ]}
            />
          </Card>
        </div>
      </div>
      <div className="mt-4">
        <ErrorBanner error={restore.error ?? save.error ?? discard.error} />
        {tried && done < r.items.length && <p className="mt-2 text-sm font-medium text-amber-800">{r.items.length - done} checks are not marked yet.</p>}
        {tried && photos === 0 && <p className="mt-2 text-sm font-medium text-amber-800">Add a photo of the work before sending it for sign-off.</p>}
      </div>
      <StickyBar>
        <div className="flex items-center gap-3">
          <p className="mr-auto hidden text-sm text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{done}</span> of {r.items.length} checked
            {fails.length > 0 && <span className="ml-2 font-medium text-red-700">· {fails.length} failed</span>}
          </p>
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" icon={Save} disabled={save.isPending || identityBlocked} loading={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>
            Save
          </Button>
          <Button icon={Send} disabled={save.isPending || identityBlocked} loading={save.isPending && save.variables === true} onClick={submit}>
            Send for sign-off
          </Button>
        </div>
      </StickyBar>
    </div>
  );
}

function ResultRow({ i }: { i: InspectionItem }) {
  const tone = i.result === 'fail' ? 'text-red-700 bg-red-50 ring-red-200' : i.result === 'pass' ? 'text-emerald-700 bg-emerald-50 ring-emerald-200' : 'text-slate-500 bg-slate-50 ring-slate-200';
  const Icon = i.result === 'fail' ? X : i.result === 'pass' ? Check : Ban;
  return (
    <li className={cn('flex gap-3 px-4 py-3 md:px-5', i.result === 'fail' && 'bg-red-50/40')}>
      <span className={cn('mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', tone)} aria-label={i.result ?? 'not checked'}>
        <Icon className="size-3.5" aria-hidden="true" strokeWidth={2.5} />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-900">
          <span className="mr-1 text-slate-400 tabular-nums">{i.lineNo}.</span>
          {i.text}
          {i.critical && (
            <Badge tone="red" size="sm" className="ml-2 align-middle">
              Critical
            </Badge>
          )}
        </p>
        {i.remark && <p className={cn('mt-1 text-sm', i.result === 'fail' ? 'text-red-800' : 'text-slate-600')}>{i.remark}</p>}
      </div>
    </li>
  );
}

/** A checked inspection: results, photos, the sign-off steps, and a re-inspection while a fail is open. */
function InspectionView({ r }: { r: InspectionDetail }) {
  const me = useMe().data!;
  const navigate = useNavigate();
  const [reinspecting, setReinspecting] = useState(false);
  const qc = useQueryClient();
  const fails = r.items.filter((i) => i.result === 'fail');
  const needsOriginal = r.status === 'submitted' && !!r.reinspectionOf;
  const original = useQuery({
    queryKey: docKey('qa_inspection', r.reinspectionOf ?? ''),
    queryFn: () => api<InspectionDetail>(`/api/qa-inspections/${r.reinspectionOf}`),
    enabled: needsOriginal,
  });
  const source = original.data;
  const differentOriginal = !!source && (source.id !== r.reinspectionOf || source.projectId !== r.projectId || source.templateId !== r.templateId
    || normalizeMilestone(source.milestone ?? '') !== normalizeMilestone(r.milestone ?? '') || !sameRecordedChecklist(source, r));
  const sourceClosed = !!source && (source.status !== 'posted' || source.result !== 'fail' || !!source.resolvedBy && source.resolvedBy !== r.id);
  const originalBlocked = needsOriginal && (!source || original.isError || differentOriginal || sourceClosed);
  const { buttons, feedback } = useWorkflowActions({
    docType: 'qa_inspection',
    doc: r,
    only: originalBlocked ? ['reject', 'cancel', 'discard'] : undefined,
    labels: { approve: r.result === 'fail' ? 'Sign off as failed' : 'Sign off', reject: 'Send back' },
    dialogs: {
      approve: {
        title: r.result === 'fail' ? `Sign off ${r.docNo} as failed?` : `Sign off ${r.docNo}?`,
        description: r.result === 'fail' ? `${fails.length === 1 ? 'One failed check needs' : `${fails.length} failed checks need`} rework and a passing re-inspection.${r.milestone ? ` Milestone “${r.milestone}” cannot be billed while any failed inspection remains open.` : ''}` : r.reinspectionOfNo ? `This clears ${r.reinspectionOfNo}.` : 'The stage is accepted.',
        label: 'Comment (optional)',
        confirm: 'Sign off',
        comment: true,
        required: false,
      },
      reject: { title: 'Send back to the inspector?', description: 'They can correct the checks or photos and send it again.', label: 'What to correct', confirm: 'Send back', comment: true },
      cancel: { title: 'Cancel this inspection?', description: 'It no longer counts. A failed inspection it cleared is opened again.', label: 'Reason', confirm: 'Cancel inspection', comment: true },
    },
    onDone: (a) => {
      void qc.invalidateQueries({ queryKey: ['quality'] });
      if (a === 'discard') void navigate({ to: QUALITY_PATH });
    },
  });
  const canReinspect = r.open && r.status === 'posted' && can(me.role, 'quality.inspect') && (me.role !== 'supervisor' || me.projectIds.includes(r.projectId)) && !r.reinspections.some((x) => x.status === 'draft' || x.status === 'submitted');

  return (
    <div>
      <Header
        r={r}
        actions={
          <>
            {canReinspect && (
              <Button variant={buttons ? 'secondary' : 'primary'} icon={RotateCcw} onClick={() => setReinspecting(true)}>
                Re-inspect
              </Button>
            )}
            {buttons}
          </>
        }
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {needsOriginal && original.isPending && <p role="status" className="mb-4 text-sm text-slate-600">Checking the original inspection…</p>}
      {needsOriginal && original.error && <Callout tone="warning" className="mb-5" title="Original inspection could not be checked" action={
        <Button variant="secondary" onClick={() => void original.refetch()}>Retry original inspection</Button>
      }>Sign-off is held until the original inspection can be checked. This report remains available for review.</Callout>}
      {needsOriginal && differentOriginal && <Callout tone="warning" role="alert" className="mb-5" title="This re-inspection has different checks" action={
        <Link to="/quality/$id" params={{ id: r.reinspectionOf! }} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Open original inspection</Link>
      }>The recorded checklist or scope differs from the original. Send this report back to the inspector. They can review it, discard it and start a correct re-inspection. The quality hold remains.</Callout>}
      {needsOriginal && sourceClosed && !differentOriginal && <Callout tone="warning" className="mb-5" title="Original inspection is no longer open">
        Sign-off is held because the original failure is no longer signed off and open. Review its history before continuing.
      </Callout>}
      {r.open && (
        <Callout tone="danger" icon={ShieldAlert} className="mb-5" title={`Failed: ${fails.length} ${fails.length === 1 ? 'check needs' : 'checks need'} rework`}>
          {r.milestone ? `${holdScope(r)} cannot be billed or marked done for “${r.milestone}” until the failed checks are repaired and a re-inspection passes sign-off.` : 'Rework the failed checks, then re-inspect.'}
          {r.reinspections.length > 0 && (
            <span className="mt-1 block">
              Re-inspections:{' '}
              {r.reinspections.map((x, n) => (
                <span key={x.id}>
                  {n > 0 && ', '}
                  <Link to="/quality/$id" params={{ id: x.id }} className="font-medium underline">
                    {x.docNo ?? 'draft'}
                  </Link>{' '}
                  ({x.result ?? x.status})
                </span>
              ))}
            </span>
          )}
        </Callout>
      )}
      {r.result === 'fail' && r.resolvedBy && (
        <Callout tone="success" className="mb-5">
          Failed, then cleared by re-inspection{' '}
          <Link to="/quality/$id" params={{ id: r.resolvedBy }} className="font-medium underline">
            {r.resolvedByNo}
          </Link>
          .
        </Callout>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Result', icon: ClipboardList, value: r.result ? <StatusBadge status={r.result} /> : <span className="text-slate-400">Not checked</span>, sub: `${r.items.length - fails.length - r.items.filter((i) => i.result === 'na').length} passed · ${fails.length} failed` },
                { label: 'Site', icon: FolderKanban, value: `${r.projectCode} ${r.projectName}` },
                { label: 'Where', icon: MapPin, value: r.location },
                { label: 'Date', icon: CalendarDays, value: formatDate(r.inspectionDate) },
                { label: 'Milestone', icon: Flag, value: r.milestone ?? <span className="text-slate-400">None</span> },
                r.reinspectionOf && { label: 'Re-check of', icon: RotateCcw, value: <Link to="/quality/$id" params={{ id: r.reinspectionOf }} className="text-blue-700 hover:underline">{r.reinspectionOfNo}</Link> },
                r.createdByName && { label: 'Inspected by', icon: UserRound, value: `${r.createdByName}${r.createdByRole ? ` (${r.createdByRole})` : ''}` },
                r.note && { label: 'Note', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{r.note}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title={`${QA_STAGE_LABEL[r.stage]} checks`} description={fails.length ? `${fails.length} failed` : undefined}>
            <ol className="divide-y divide-slate-100">
              {[...fails, ...r.items.filter((i) => i.result !== 'fail')].map((i) => (
                <ResultRow key={i.lineNo} i={i} />
              ))}
            </ol>
          </Card>
          {CONCRETE_STAGES.has(r.stage) && <CubeRegister projectId={r.projectId} inspectionId={r.id} />}
        </div>
        <div className="min-w-0 space-y-5">
          <PhotosCard docType="qa_inspection" docId={r.id} files={r.attachments} canAdd={false} inputId={`qi-${r.id}`} queryKey={docKey('qa_inspection', r.id)} title="Photos of the work" />
          <DocHistory title="History" history={r.history} created={{ at: r.createdAt, by: r.createdByName }} stepLabels={STEPS} />
        </div>
      </div>
      {reinspecting && <NewInspectionDialog reinspect={r} onClose={() => setReinspecting(false)} />}
    </div>
  );
}

/** Whose work an inspection checked, in words. Older inspections were not linked to a contractor. */
function workChecked(r: InspectionDetail) {
  if (r.projectWide) return 'Whole site (every contractor on this stage)';
  if (r.contractorName) return `${r.contractorName} · ${r.workOrderNo ?? 'work order'}`;
  return <span className="text-slate-400">Not recorded</span>;
}
function holdScope(r: InspectionDetail) {
  if (r.projectWide) return 'Every contractor’s work';
  if (r.contractorName) return `${r.contractorName}’s work`;
  return 'This work';
}
