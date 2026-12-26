import { ERROR_MESSAGES, qtyToMilli, milliToQty, TRADE_LABEL, TRADE_UNIT_LABEL, type JobMeasureRowInput } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Send, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, isQueued, sendOrQueue } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PhotoPicker } from '../../components/PhotoPicker';
import { useRequestId } from '../../components/useRequestId';
import { BackLink, Button, Card, DocPageSkeleton, Field, formatDateShort, Input, PageHeader, StickyBar, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { measureDrafts, measureInput, MeasureRows, measureTotals, type MeasureDraft } from '../sales/LineMeasures';
import { ExcessExtraButton } from '../sales/ExtraLines';
import { doneOf, OVER_NOTE, qtyText } from './parts';
import { jobsKey, scopeKey, sheetKey, sheetsKey, type JobScope, type JobSheet, type StartRow } from './types';

/** Pass 12, 1.4: `/jobs/$id/measure`, a new client measurement sheet from the Job screen. */
export function NewJobMeasurementPage({ bookingId }: { bookingId: string }) {
  const navigate = useNavigate();
  const scope = useQuery({ queryKey: scopeKey(bookingId), queryFn: () => api<JobScope>(`/api/jobs/${bookingId}/scope`) });
  const start = useQuery({
    queryKey: ['works', 'start-rows', bookingId],
    queryFn: () => api<StartRow[]>(`/api/bookings/${bookingId}/job-measurements/start-rows`),
  });
  const error = scope.error ?? start.error;
  if (error) return <DocLoadError error={error} backTo="/jobs" backLabel="Jobs" />;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<BackLink to={`/jobs/${bookingId}`}>The job</BackLink>}
        title="Measure the work"
        description={scope.data ? [scope.data.clientName, scope.data.siteAddress].filter(Boolean).join(' · ') : undefined}
      />
      {!scope.data || !start.data ? (
        <DocPageSkeleton />
      ) : (
        <JobMeasurementForm
          scope={scope.data}
          startRows={start.data}
          onSaved={(s) => void navigate({ to: '/job-measurements/$id', params: { id: s.id } })}
          onCancel={() => void navigate({ to: '/jobs/$id', params: { id: bookingId } })}
        />
      )}
    </div>
  );
}

type Drafts = Record<string, MeasureDraft[]>;

/**
 * A draft's own rows; for a new sheet, the quoted rows of each line nothing has been measured on yet
 * (not verified, and not on another sheet waiting), so a second sheet does not repeat the first.
 */
function initialDrafts(scope: JobScope, sheet?: JobSheet, startRows: readonly StartRow[] = []): Drafts {
  const fresh = (l: JobScope['lines'][number]) => Number(l.measuredQty) === 0 && Number(l.waitingQty) === 0;
  return Object.fromEntries(
    scope.lines.map((l) => [l.jobLineId, measureDrafts((sheet ? sheet.rows : fresh(l) ? startRows : []).filter((r) => r.jobLineId === l.jobLineId))]),
  );
}

/**
 * The sheet: for each job line, what is done so far and rows of place, number and dimensions with the
 * total as you type; site photos; save a draft or submit for an owner's or manager's verification. A
 * phone that sends twice saves once: the request id stays the same until the sheet changes.
 */
export function JobMeasurementForm({
  scope,
  startRows,
  sheet,
  onSaved,
  onCancel,
}: {
  scope: JobScope;
  startRows?: readonly StartRow[];
  /** A draft being edited by its maker. */
  sheet?: JobSheet;
  onSaved: (s: JobSheet) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const [measuredOn, setMeasuredOn] = useState(sheet?.measuredOn ?? todayIst());
  const [note, setNote] = useState(sheet?.note ?? '');
  const [drafts, setDrafts] = useState<Drafts>(() => initialDrafts(scope, sheet, startRows));
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState<'draft' | 'submit' | null>(null);
  const [draft, setDraft] = useState<{ id: string; uploaded: number } | null>(sheet ? { id: sheet.id, uploaded: 0 } : null);

  const measured = scope.lines.map((l) => {
    const rows = drafts[l.jobLineId] ?? [];
    const totals = measureTotals(l.unit, rows);
    const toDate = qtyToMilli(l.measuredQty) + totals.totalMilli;
    return { line: l, rows, totals, over: rows.length > 0 && toDate > qtyToMilli(l.agreedQty) };
  });
  const used = measured.filter((m) => m.rows.length > 0);
  const incomplete = used.filter((m) => m.totals.rows.some((r) => r.problem));
  const belowZero = used.filter((m) => !incomplete.includes(m) && m.totals.totalMilli <= 0n);
  const rows: JobMeasureRowInput[] = used.flatMap((m) => m.rows.map((d) => ({ jobLineId: m.line.jobLineId, ...measureInput(m.line.unit, d) })));
  const body = { measuredOn, note: note.trim() || null, rows };
  const requestId = useRequestId(body);
  const hasPhoto = photos.length > 0 || (sheet?.attachments.length ?? 0) > 0;

  const problem =
    used.length === 0
      ? 'Record at least one measurement'
      : incomplete.length > 0
        ? `Some rows are not complete: ${incomplete.map((m) => `line ${m.line.lineNo}`).join(', ')}. Fix the rows marked above.`
        : belowZero.length > 0
          ? `The deductions are more than the work on ${belowZero.map((m) => `line ${m.line.lineNo}`).join(', ')}.`
          : null;

  // Pass 13, 1.1: a new sheet saved with no signal waits in the phone's outbox; each photo keeps one upload id.
  const me = useMe().data;
  const [queued, setQueued] = useState(false);
  const photoKeys = useRef(new WeakMap<File, string>());
  const keyOf = (f: File) => {
    const k = photoKeys.current.get(f) ?? crypto.randomUUID();
    photoKeys.current.set(f, k);
    return k;
  };
  const save = useMutation({
    // Pass 13, 1.1: run with no signal too, so the save reaches the outbox instead of waiting paused.
    networkMode: 'always',
    onMutate: () => setQueued(false),
    mutationFn: async (submit: boolean) => {
      const createBody = { bookingId: scope.bookingId, ...body, requestId };
      const run = async () => {
        let id = draft?.id;
        let uploaded = draft?.uploaded ?? 0;
        if (id) await api<JobSheet>(`/api/job-measurements/${id}`, { method: 'PATCH', body });
        else id = (await api<JobSheet>('/api/job-measurements', { method: 'POST', body: createBody })).id;
        setDraft({ id, uploaded });
        for (const f of photos.slice(uploaded)) {
          await uploadAttachment('job_measurement', id, f, keyOf(f));
          uploaded += 1;
          setDraft({ id, uploaded });
        }
        const saved = submit ? await api<JobSheet>(`/api/job-measurements/${id}/submit`, { method: 'POST', body: {} }) : await api<JobSheet>(`/api/job-measurements/${id}`);
        return { saved, submit };
      };
      // A sheet already saved is changed in place, not queued.
      if (sheet || draft) return run();
      const where = [scope.clientName, scope.siteAddress].filter(Boolean).join(', ');
      return sendOrQueue(
        {
          userId: me?.id ?? '',
          kind: 'job_measurement',
          label: `Measurement, ${where || 'the job'}, ${formatDateShort(measuredOn)}`,
          summary: [`Date measured: ${measuredOn}`, ...used.map((m) => `Line ${m.line.lineNo} (${m.line.description}): ${m.rows.length} ${m.rows.length === 1 ? 'row' : 'rows'}`), ...(note.trim() ? [`Note: ${note.trim()}`] : [])],
          createPath: '/api/job-measurements',
          body: createBody,
          docType: 'job_measurement',
          files: photos.map((f) => ({ blob: f, name: f.name, type: f.type, requestId: keyOf(f) })),
          submitPath: submit ? '/api/job-measurements/:id/submit' : null,
          openPath: '/job-measurements/:id',
        },
        run,
      );
    },
    onSuccess: async (result) => {
      if (isQueued(result)) {
        setDraft(null);
        setDrafts(initialDrafts(scope, undefined, []));
        setPhotos([]);
        setNote('');
        setTried(null);
        setQueued(true);
        return;
      }
      const { saved, submit } = result;
      qc.setQueryData(sheetKey(saved.id), saved);
      await Promise.all([
        qc.invalidateQueries({ queryKey: jobsKey }),
        qc.invalidateQueries({ queryKey: scopeKey(scope.bookingId) }),
        qc.invalidateQueries({ queryKey: sheetsKey(scope.bookingId) }),
        qc.invalidateQueries({ queryKey: ['docs'] }),
      ]);
      toast.success(submit ? 'Measurement sent for verification' : 'Draft saved');
      onSaved(saved);
    },
  });

  const go = (submit: boolean) => {
    setTried(submit ? 'submit' : 'draft');
    if (problem) return;
    if (submit && !hasPhoto) return;
    save.mutate(submit);
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <Card>
        <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <Field label="Date measured">
            <Input type="date" inputSize="lg" value={measuredOn} max={todayIst()} onChange={(e) => setMeasuredOn(e.target.value)} />
          </Field>
          <Field label="Note (optional)">
            <Input inputSize="lg" value={note} maxLength={1000} placeholder="e.g. Measured with the client's son" onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </Card>

      {measured.map(({ line: l, rows: lineRows, totals, over }) => (
        <section key={l.jobLineId} aria-label={`Line ${l.lineNo} · ${l.description}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-card md:p-5">
          <p className="text-micro font-medium tracking-wide text-slate-500 uppercase">
            Line {l.lineNo} · {TRADE_LABEL[l.trade]}
          </p>
          <h2 className="mt-0.5 text-[15px] font-semibold text-slate-900">{l.description}</h2>
          <p className="mt-0.5 text-label text-slate-600">Done so far {doneOf(l.measuredQty, l.agreedQty, l.unit)}</p>
          {Number(l.waitingQty) !== 0 && (
            <p className="text-label text-slate-500">
              {qtyText(l.waitingQty)} {TRADE_UNIT_LABEL[l.unit]} on sheets waiting for verification
            </p>
          )}
          <div className="mt-3">
            <MeasureRows label={`Line ${l.lineNo}`} unit={l.unit} rows={lineRows} onChange={(next) => setDrafts((d) => ({ ...d, [l.jobLineId]: next }))} />
          </div>
          {over && (
            <p className="mt-2 flex items-center gap-1.5 text-label font-medium text-amber-800">
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{OVER_NOTE}</span>
              <span className="font-normal text-slate-600">
                (to date {qtyText(milliToQty(qtyToMilli(l.measuredQty) + totals.totalMilli))} {TRADE_UNIT_LABEL[l.unit]})
              </span>
            </p>
          )}
          {over && (
            <div className="mt-2">
              <ExcessExtraButton bookingId={scope.bookingId} jobLineId={l.jobLineId} excessQty={milliToQty(qtyToMilli(l.measuredQty) + totals.totalMilli - qtyToMilli(l.agreedQty))} />
            </div>
          )}
        </section>
      ))}

      <Card title="Site photos" description="At least one photo of the measured work is needed to submit the sheet.">
        {sheet && sheet.attachments.length > 0 && (
          <div className="mb-4">
            <AttachmentList files={sheet.attachments} />
          </div>
        )}
        <PhotoPicker photos={photos} onChange={setPhotos} uploaded={draft?.uploaded ?? 0} invalid={tried === 'submit' && !hasPhoto} />
      </Card>

      {tried && problem ? (
        <p role="alert" className="flex items-center gap-1.5 px-1 text-sm font-medium text-red-700">
          <TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> {problem}
        </p>
      ) : (
        tried === 'submit' &&
        !hasPhoto && (
          <p role="alert" className="flex items-center gap-1.5 px-1 text-sm font-medium text-red-700">
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> Take a photo of the work before submitting (a draft can be saved without one).
          </p>
        )
      )}
      <ErrorBanner error={save.error} />
      {queued && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
          {ERROR_MESSAGES.OUTBOX_SAVED}
        </p>
      )}
      <StickyBar>
        <div className="flex items-center gap-2 sm:gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{rows.length}</span> {rows.length === 1 ? 'row' : 'rows'}
          </p>
          {onCancel && (
            <Button variant="ghost" className="hidden sm:inline-flex" disabled={save.isPending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
