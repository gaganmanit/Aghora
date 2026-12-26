import { qtyToMilli, WASTAGE_REASON_LABEL, WASTAGE_REASONS, type WastageReason, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Send } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, apiBlob, ApiError, type SessionUser } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, Card, cn, Field, Input, PageHeader, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';
import { ContractorSelect, PhotoPicker, QtyStepper, SiteSelect, useSites } from './parts';
import { identicalPhoto } from './dprRecovery';
import { usePreviews } from '../../components/PhotoPicker';
import { docKey, listKey, QTY_RE, qtyUnit, STOCK_CONTROL_PATH, type WastageDetail } from './types';

/** /stock-control/wastage/new: log material lost at site from a phone. */
export function NewWastagePage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={STOCK_CONTROL_PATH}>Stock control</BackLink>}
        title="Log wastage"
        description="What was lost, how much and why, with a photo. A manager approves it before stock and costs change."
      />
      <WastageForm onDone={(w) => void navigate({ to: '/stock-control/wastage/$id', params: { id: w.id } })} />
    </div>
  );
}

/** /stock-control/wastage/$id/edit: change a draft (its creator). */
export function EditWastagePage({ id }: { id: string }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: docKey('wastage', id),
    queryFn: async () => {
      const value = await api<WastageDetail>(`/api/wastage/${id}`);
      if (value.id !== id) throw new Error(RECOVERY.unexpectedReply('wastage'));
      return value;
    },
  });
  if (q.error && (!q.data || (q.error instanceof ApiError && [401, 403, 404].includes(q.error.status)))) return <ErrorBanner error={q.error} />;
  if (!q.data) return null;
  if (q.data.id !== id) return <ErrorBanner error={new Error(RECOVERY.unexpectedReply('wastage'))} />;
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={`/stock-control/wastage/${id}`}>Back to the log</BackLink>} title="Edit wastage" />
      <WastageForm key={id} readError={q.error} initial={q.data} onDone={(w) => void navigate({ to: '/stock-control/wastage/$id', params: { id: w.id } })} />
    </div>
  );
}

type WastageBody = Pick<WastageDetail, 'wastageDate' | 'itemId' | 'qty' | 'reason' | 'note' | 'contractorId'>;
const bodyOf = (d: WastageBody): WastageBody => ({
  wastageDate: d.wastageDate,
  itemId: d.itemId,
  qty: d.qty,
  reason: d.reason,
  note: d.note,
  contractorId: d.contractorId ?? null,
});
function sameBody(a: WastageBody, b: WastageBody) {
  try {
    return JSON.stringify({ ...bodyOf(a), qty: qtyToMilli(a.qty).toString() }) === JSON.stringify({ ...bodyOf(b), qty: qtyToMilli(b.qty).toString() });
  } catch {
    return false;
  }
}
type SavedWastage = { id: string; projectId: string; creator?: string; uploaded: number; ids: string[]; revision?: string; expected: WastageBody };
export function WastageForm({ initial: observed, readError, onDone }: { initial?: WastageDetail; readError?: unknown; onDone: (w: WastageDetail) => void }) {
  const [initial] = useState(observed);
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(initial?.projectId ?? '');
  const [wastageDate, setDate] = useState(initial?.wastageDate ?? todayIst());
  const [itemId, setItemId] = useState(initial?.itemId ?? '');
  const [qty, setQty] = useState(initial ? String(Number(initial.qty)) : '');
  const [reason, setReason] = useState<WastageReason | ''>(initial?.reason ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [contractorId, setContractorId] = useState(initial?.contractorId ?? '');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const [draft, setDraft] = useState<SavedWastage | null>(() =>
    initial
      ? {
          id: initial.id,
          projectId: initial.projectId,
          creator: initial.createdBy,
          uploaded: 0,
          ids: initial.attachments.map((f) => f.id),
          revision: initial.updatedAt,
          expected: bodyOf(initial),
        }
      : null,
  );
  const savedRef = useRef(draft);
  const putSaved = (value: SavedWastage) => {
    savedRef.current = value;
    setDraft(value);
  };
  const busy = useRef(false),
    mounted = useRef(true),
    pendingFile = useRef<File | null>(null);
  const uploadKeys = useRef(new WeakMap<File, string>());
  const creationUncertain = useRef(false);
  const stage = useRef<'create' | 'patch' | 'upload' | 'submit' | 'read'>('create');
  const [recovery, setRecovery] = useState<'needed' | 'ready' | 'changed' | 'photos' | null>(null);
  const [review, setReview] = useState<SavedWastage | null>(null);
  const [unsavedReady, setUnsavedReady] = useState(false);
  const sites = useSites();
  useQuery({ queryKey: docKey('wastage', draft?.id ?? ''), queryFn: () => api<WastageDetail>(`/api/wastage/${draft!.id}`), enabled: false });
  const [openingOwner] = useState(() => qc.getQueryData<SessionUser>(['me'])?.id ?? initial?.createdBy);
  const latest = useRef({ observed, readError, sites });
  latest.current = { observed, readError, sites };
  const previews = usePreviews(photos);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const hadPhotos = (initial?.attachments.length ?? 0) > 0;

  const stock = useQuery({
    queryKey: ['stock', 'balances', projectId],
    queryFn: () => api<StockBalance[]>(`/api/stock/balances?projectId=${projectId}`),
    enabled: !!projectId,
  });
  const onHand = useMemo(() => (stock.data ?? []).filter((b) => Number(b.qty) > 0 || b.itemId === itemId), [stock.data, itemId]);
  const item = onHand.find((b) => b.itemId === itemId);

  const errors = {
    projectId: !projectId ? 'Choose the site' : undefined,
    itemId: !itemId ? 'Choose the material' : undefined,
    qty:
      !QTY_RE.test(qty.trim()) || Number(qty) <= 0
        ? 'Enter how much was lost'
        : item && Number(qty) > Number(item.qty)
          ? `Only ${qtyUnit(item.qty, item.uom)} on hand`
          : undefined,
    reason: !reason ? 'Choose a reason' : undefined,
    note: !note.trim() ? 'Say what happened' : undefined,
    photos: !hadPhotos && photos.length === 0 ? 'Add a photo' : undefined,
  };
  const validFor = (submit: boolean) => Object.entries(errors).every(([k, e]) => !e || (!submit && k === 'photos'));
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);

  const identityMatches = (d: WastageDetail, known: SavedWastage) => d.id === known.id && d.projectId === known.projectId && d.createdBy === known.creator;
  const changed = (d: WastageDetail, known: SavedWastage) =>
    !identityMatches(d, known) || d.status !== 'draft' || d.updatedAt !== known.revision || !sameBody(d, known.expected);
  const accessProblem = (basis?: SavedWastage) => {
    const known = basis ?? savedRef.current,
      current = latest.current;
    const actor = qc.getQueryData<SessionUser>(['me'])?.id;
    if ((openingOwner && actor && openingOwner !== actor) || current.readError || current.sites.error) return true;
    if (current.sites.data && projectId && !current.sites.data.some((p) => p.id === projectId)) return true;
    if (known) {
      if (projectId !== known.projectId || (current.observed && !identityMatches(current.observed, known))) return true;
      // PATCH updates the query synchronously. The parent can still be rendering the previous
      // draft until its query observer runs. Read the same current snapshot between uploads.
      const state = qc.getQueryState<WastageDetail>(docKey('wastage', known.id));
      const latestDetail = state?.data ?? current.observed;
      if (state?.error || (latestDetail && changed(latestDetail, known))) return true;
    }
    return false;
  };
  const blocked = accessProblem();
  const ensureWritable = () => {
    if (!mounted.current || accessProblem()) throw new ApiError(409, 'WASTAGE_REVIEW_REQUIRED', 'Check the saved wastage before continuing.');
  };
  const check = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const known = savedRef.current;
      const before = known ? qc.getQueryData<WastageDetail>(docKey('wastage', known.id))?.updatedAt : undefined;
      const [projects, fresh] = await Promise.all([
        api<Array<{ id: string; status: string }>>('/api/projects'),
        known ? api<WastageDetail>(`/api/wastage/${known.id}`) : Promise.resolve(null),
      ]);
      if (!projects.some((p) => p.id === projectId && p.status === 'active') || (openingOwner && qc.getQueryData<SessionUser>(['me'])?.id !== openingOwner))
        throw new Error('The original site and account must be confirmed.');
      if (!known || !fresh)
        return {
          projects,
          fresh: null,
          next: null,
          outcome: creationUncertain.current ? ('changed' as const) : ('ready' as const),
          unsaved: !creationUncertain.current,
        };
      if (!identityMatches(fresh, known) || fresh.status !== 'draft' || !sameBody(fresh, known.expected))
        return { projects, fresh, next: null, outcome: 'changed' as const, unsaved: false };
      let outcome: 'ready' | 'photos' | 'changed' = 'ready';
      let next = { ...known, revision: fresh.updatedAt };
      const ids = fresh.attachments.map((f) => f.id),
        unknown = fresh.attachments.filter((f) => !known.ids.includes(f.id));
      if (known.ids.some((id) => !ids.includes(id))) outcome = 'photos';
      else if (unknown.length) {
        if (unknown.length !== 1 || stage.current !== 'upload' || !pendingFile.current || unknown[0]!.uploadedBy !== known.creator) outcome = 'photos';
        else {
          try {
            if (await identicalPhoto(pendingFile.current, await apiBlob(`/api/files/${unknown[0]!.id}`)))
              next = { ...next, uploaded: known.uploaded + 1, ids: [...known.ids, unknown[0]!.id] };
            else outcome = 'photos';
          } catch {
            outcome = 'photos';
          }
        }
      }
      const after = qc.getQueryData<WastageDetail>(docKey('wastage', known.id))?.updatedAt;
      if (after !== before && after !== fresh.updatedAt) outcome = 'changed';
      return { projects, fresh, next, outcome, unsaved: false };
    },
    onMutate: () => {
      setRecovery('needed');
      setReview(null);
      setUnsavedReady(false);
    },
    onSuccess: (result) => {
      if (!mounted.current) return;
      qc.setQueryData(['projects'], result.projects);
      if (result.fresh && result.next) {
        const cached = qc.getQueryData<WastageDetail>(docKey('wastage', result.fresh.id));
        if (!cached || cached.updatedAt === savedRef.current?.revision || cached.updatedAt === result.fresh.updatedAt)
          qc.setQueryData(docKey('wastage', result.fresh.id), result.fresh);
        setReview(result.next);
      }
      setUnsavedReady(result.unsaved);
      setRecovery(result.outcome);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const save = useMutation({
    networkMode: 'always',
    mutationFn: async (submit: boolean) => {
      ensureWritable();
      const input = { wastageDate, itemId, qty: qty.trim(), reason: reason as WastageReason, note: note.trim(), contractorId: contractorId || null };
      let known = savedRef.current;
      if (known) {
        stage.current = 'patch';
        const response = await api<WastageDetail>(`/api/wastage/${known.id}`, {
          method: 'PATCH',
          headers: known.revision ? { 'if-match': JSON.stringify(known.revision) } : undefined,
          body: input,
        });
        if (response.id !== known.id) throw new Error(RECOVERY.unexpectedReply('wastage'));
        known = { ...known, revision: response.updatedAt, expected: response.itemId ? bodyOf(response) : input };
        putSaved(known);
        if (response.projectId) qc.setQueryData(docKey('wastage', known.id), response);
        if (
          Array.isArray(response.attachments) &&
          (response.attachments.length !== known.ids.length || response.attachments.some((f) => !known!.ids.includes(f.id)))
        ) {
          if (pendingFile.current) stage.current = 'upload';
          throw new ApiError(409, 'PHOTO_REVIEW_REQUIRED', 'Check the saved photos before continuing.');
        }
      } else {
        stage.current = 'create';
        creationUncertain.current = true;
        const response = await api<WastageDetail>('/api/wastage', { method: 'POST', body: { projectId, ...input } });
        if (!response.id) throw new Error(RECOVERY.unexpectedReply('wastage'));
        known = {
          id: response.id,
          projectId,
          creator: response.createdBy ?? openingOwner,
          uploaded: 0,
          ids: (response.attachments ?? []).map((f) => f.id),
          revision: response.updatedAt,
          expected: response.itemId ? bodyOf(response) : input,
        };
        putSaved(known);
        creationUncertain.current = false;
        if (response.projectId && !identityMatches(response, known)) throw new Error(RECOVERY.unexpectedReply('wastage'));
        if (response.projectId) qc.setQueryData(docKey('wastage', known.id), response);
      }
      for (const f of photos.slice(known.uploaded)) {
        ensureWritable();
        stage.current = 'upload';
        pendingFile.current = f;
        const requestId = uploadKeys.current.get(f) ?? crypto.randomUUID();
        uploadKeys.current.set(f, requestId);
        const accepted = await uploadAttachment('wastage', known.id, f, requestId);
        known = { ...known, uploaded: known.uploaded + 1, ids: [...known.ids, accepted.id] };
        putSaved(known);
        pendingFile.current = null;
      }
      ensureWritable();
      stage.current = submit ? 'submit' : 'read';
      const saved = submit
        ? await api<WastageDetail>(`/api/wastage/${known.id}/submit`, {
            method: 'POST',
            headers: known.revision ? { 'if-match': JSON.stringify(known.revision) } : undefined,
            body: {},
          })
        : await api<WastageDetail>(`/api/wastage/${known.id}`);
      if (saved.id !== known.id || (saved.projectId && !identityMatches(saved, known))) throw new Error(RECOVERY.unexpectedReply('wastage'));
      if (!submit && known.revision && changed(saved, known))
        throw new ApiError(409, 'WASTAGE_CHANGED', CONFLICT_MESSAGES.WASTAGE_CHANGED);
      return { saved, submit };
    },
    onError: (error) => {
      if (!mounted.current) return;
      if (stage.current === 'upload' && error instanceof ApiError && [413, 415, 422].includes(error.status)) pendingFile.current = null;
      const validation = error instanceof ApiError && error.status === 422 && ['create', 'patch'].includes(stage.current);
      if (validation && stage.current === 'create') creationUncertain.current = false;
      setRecovery(validation ? null : error instanceof ApiError && error.code === 'WASTAGE_CHANGED' ? 'changed' : 'needed');
      setReview(null);
      setUnsavedReady(false);
    },
    onSuccess: async ({ saved, submit }) => {
      qc.setQueryData(docKey('wastage', saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('wastage') }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(submit ? 'Sent for approval' : 'Draft saved');
      if (mounted.current) onDone(saved);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (busy.current || recovery || blocked || !validFor(submit)) return;
    busy.current = true;
    save.mutate(submit);
  };
  const notice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (recovery || blocked) {
      notice.current?.focus({ preventScroll: true });
      notice.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [recovery, blocked, check.status]);

  const confirmed = recovery === 'ready' && !accessProblem(review ?? undefined) && !!(review || unsavedReady);
  const title = check.isError
    ? 'Could not check this wastage'
    : confirmed
      ? review
        ? 'Draft checked'
        : 'Ready to continue'
      : recovery === 'changed'
        ? 'Saved wastage changed'
        : recovery === 'photos'
          ? 'Photo upload needs review'
          : 'Check the saved wastage';
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      {(recovery || blocked) && (
        <section ref={notice} tabIndex={-1} aria-label="Wastage recovery" className="scroll-mt-20 space-y-3 outline-none">
          <Callout
            tone={confirmed ? 'info' : 'warning'}
            title={title}
            action={
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  loading={check.isPending}
                  disabled={save.isPending}
                  onClick={() => {
                    if (!busy.current) {
                      busy.current = true;
                      check.mutate();
                    }
                  }}
                >
                  Check saved wastage
                </Button>
                {confirmed && (
                  <Button
                    onClick={() => {
                      if (busy.current || accessProblem(review ?? undefined)) return;
                      if (review) {
                        if (review.uploaded > (savedRef.current?.uploaded ?? 0)) pendingFile.current = null;
                        putSaved(review);
                      }
                      setRecovery(null);
                      setReview(null);
                      setUnsavedReady(false);
                      check.reset();
                      save.reset();
                    }}
                  >
                    Continue saved wastage
                  </Button>
                )}
                {!draft && creationUncertain.current && (
                  <a
                    href={STOCK_CONTROL_PATH}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center font-semibold text-blue-700 underline"
                  >
                    Open wastage logs
                  </a>
                )}
                {draft && (
                  <a
                    href={`/stock-control/wastage/${draft.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center font-semibold text-blue-700 underline"
                  >
                    Open saved wastage
                  </a>
                )}
              </div>
            }
          >
            {confirmed
              ? 'Continue to review your entries and photos before saving or sending for approval.'
              : creationUncertain.current && !draft
                ? 'Check the wastage logs in a separate tab before starting another report. Your entries and photos are still here.'
                : 'Your entries and photos stay in this open form. Check the saved log before trying again.'}
          </Callout>
          {photos.length > 0 && (
            <div className="flex flex-wrap gap-3 text-sm">
              {previews.map((url, index) => (
                <a
                  key={url}
                  href={url}
                  download={photos[index]?.name}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-blue-700 underline"
                >
                  Save photo {index + 1}
                </a>
              ))}
            </div>
          )}
          <ErrorBanner error={check.error} />
        </section>
      )}
      <fieldset disabled={save.isPending || check.isPending} className="space-y-5">
        <Card title="Where and when">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Site" error={show('projectId')}>
              <SiteSelect
                value={projectId}
                disabled={!!initial || !!draft || !!recovery || blocked}
                aria-invalid={!!show('projectId')}
                onChange={(id) => {
                  setProjectId(id);
                  if (!initial) setItemId('');
                }}
              />
            </Field>
            <Field label="Date">
              <Input type="date" value={wastageDate} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
        </Card>

        <Card title="What was lost">
          <div className="space-y-4">
            <Field label="Material" error={show('itemId')} hint={projectId && stock.data && onHand.length === 0 ? 'No stock at this site' : undefined}>
              <Select value={itemId} disabled={!projectId} aria-invalid={!!show('itemId')} onChange={(e) => setItemId(e.target.value)}>
                <option value="">{projectId ? 'Choose the material' : 'Choose the site first'}</option>
                {onHand.map((b) => (
                  <option key={b.itemId} value={b.itemId}>
                    {b.itemName} · {qtyUnit(b.qty, b.uom)} on hand
                  </option>
                ))}
              </Select>
            </Field>
            <div>
              <span className="mb-1.5 block text-sm font-medium text-slate-700" aria-hidden="true">
                Quantity lost
              </span>
              <QtyStepper label="Quantity lost" value={qty} onChange={setQty} unit={item?.uom ?? 'qty'} invalid={!!show('qty')} />
              {show('qty') ? (
                <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                  {errors.qty}
                </p>
              ) : (
                item && <p className="mt-1.5 text-label text-slate-500">{qtyUnit(item.qty, item.uom)} on hand at this site</p>
              )}
            </div>
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-slate-700">Reason</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {WASTAGE_REASONS.map((r) => (
                  <label
                    key={r}
                    className={cn(
                      'flex min-h-12 cursor-pointer items-center justify-center rounded-lg px-3 py-2 text-center text-sm font-medium ring-1 transition-colors ring-inset has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/30',
                      reason === r ? 'bg-blue-50 text-blue-800 ring-blue-500' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50',
                    )}
                  >
                    <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="sr-only" />
                    {WASTAGE_REASON_LABEL[r]}
                  </label>
                ))}
              </div>
              {show('reason') && (
                <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                  {errors.reason}
                </p>
              )}
            </fieldset>
            <Field label="What happened" error={show('note')}>
              <Textarea
                rows={2}
                maxLength={500}
                value={note}
                aria-invalid={!!show('note')}
                placeholder="e.g. Bags torn while unloading in rain"
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <Field label="Contractor responsible (optional)" hint="Their RA bill will deduct the value once approved">
              <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Nobody / not known" />
            </Field>
          </div>
        </Card>

        <Card title="Photo" description={hadPhotos ? 'Photos already attached stay with the log.' : 'Needed before it goes for approval.'}>
          <fieldset disabled={!!recovery || blocked || !!pendingFile.current}>
            <PhotoPicker files={photos} onChange={setPhotos} uploaded={draft?.uploaded ?? 0} required={!hadPhotos} invalid={!!show('photos')} />
          </fieldset>
        </Card>
      </fieldset>
      {/* While the recovery card is open it explains the failed save; the banner would repeat it. */}
      {!(recovery || blocked) && <ErrorBanner error={save.error} />}
      <StickyBar>
        <div className="flex items-center justify-end gap-3">
          <Button
            variant="secondary"
            disabled={save.isPending || check.isPending || !!recovery || blocked}
            loading={save.isPending && save.variables === false}
            onClick={() => go(false)}
          >
            Save draft
          </Button>
          <Button
            type="submit"
            icon={Send}
            disabled={save.isPending || check.isPending || !!recovery || blocked}
            loading={save.isPending && save.variables === true}
          >
            Send for approval
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
