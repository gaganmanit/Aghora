import { ERROR_MESSAGES, HINDRANCE_CATEGORIES, HINDRANCE_LABEL, WEATHER, WEATHER_LABEL, type HindranceCategory, type Weather, RECOVERY, CONFLICT_MESSAGES, trimQty, TRADE_LABEL, type Trade } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Boxes, ClipboardList, Copy, HardHat, Minus, Plus, Send, Trash2, TriangleAlert, Truck } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, apiBlob, ApiError, isQueued, sendOrQueue } from '../../api';
import { useRequestId } from '../../components/useRequestId';
import { useMe } from '../../auth';
import { identicalPhoto, initialResolutions, reportBody, resolutionState, sameReport, type DprBody } from './dprRecovery';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PhotoPicker, usePreviews } from '../../components/PhotoPicker';
import { Button, Callout, Card, cn, Field, formatDateShort, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import type { Project } from '../masters/types';
import { todayIst } from '../../workflow';
import { useContractors, useNorms } from '../contracts/parts';
import { fmtQty, qtyUnit } from '../contracts/parts';
import { WEATHER_ICON } from './parts';
import { dprContextKey, dprKey, DPR_LISTS_KEY, DPR_SUMMARY_KEY, type DprContext, type DprDetail } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
let seq = 0;
const k = () => ++seq;

interface Crew {
  key: number;
  contractorId: string;
  trade: string;
  headcount: number;
  note: string | null;
}
interface Work {
  key: number;
  activity: string;
  location: string;
  woItemId: string;
  contractorId: string;
  qty: string;
  uom: string;
  pct: string;
  normId: string;
  /** Pass 12, 1.7: the job line this work is against ('' when none); its unit is the row's unit. */
  jobLineId: string;
}
/** Pass 12, 1.7: a line of the site's trade works jobs, from the day's context. No rate. */
interface JobLineChoice {
  id: string;
  bookingNo: string;
  lineNo: number;
  trade: Trade;
  description: string;
  unit: string;
  unitLabel: string;
}
interface Mat {
  key: number;
  itemId: string;
  qty: string;
  contractorId: string;
  /** The contractor's work order the material was for (Pass 8, 3.1); '' when not named. */
  workOrderId: string;
  note: string | null;
}
interface Block {
  key: number;
  /** Reference from the last acknowledged or explicitly checked report. */
  id?: string;
  category: HindranceCategory;
  description: string;
  hoursLost: string;
  /** Resolved from the report page: sent back unchanged so it keeps its resolution. */
  resolved?: boolean;
}

/**
 * The daily progress report, written on a phone at the end of the day: the site and date,
 * weather, contractors' people by trade (direct labour comes from attendance), work done with
 * quantities (against a work-order line, so the contractor and material norm follow), the day's
 * material issues split by contractor, machinery, blockers and site photos. Saved as a draft
 * any time; submitted for the manager's review.
 */
export function DprForm({ dpr: observedDpr, projectId: initialProject, onSaved, onCancel }: { dpr?: DprDetail; projectId?: string; onSaved: (d: DprDetail) => void; onCancel?: () => void }) {
  const [dpr] = useState(observedDpr);
  const projects = useProjects();
  const me = useMe();
  const rows = (projects.data ?? []).filter(p => p.status === 'active');
  const [chosen, setChosen] = useState(dpr?.projectId ?? initialProject ?? '');
  const projectId = dpr?.projectId ?? (chosen || rows[0]?.id || '');
  const [date, setDate] = useState(dpr?.reportDate ?? todayIst());
  const [locked, setLocked] = useState(false);
  const [opened, setOpened] = useState<{ key: string; context: DprContext; project?: Project } | null>(null);
  // Pass 13, 1.1: each report kept in the phone's outbox starts a fresh, empty form.
  const [queued, setQueued] = useState(0);
  const key = `${projectId}-${date}`;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const ctx = useQuery({ queryKey: dprContextKey(projectId, date), queryFn: () => api<DprContext>(`/api/projects/${projectId}/dpr-context/${date}`), enabled: !!projectId && validDate, refetchOnWindowFocus: 'always' });
  const validContext = ctx.data?.projectId === projectId && ctx.data.date === date ? ctx.data : undefined;
  useEffect(() => { if (!chosen && projectId) setChosen(projectId); }, [chosen, projectId]);
  useEffect(() => {
    if (opened?.key !== key && validContext && (dpr || !validContext.existing)) setOpened({ key, context: validContext, project: projects.data?.find(p => p.id === projectId) });
  }, [opened?.key, key, validContext, dpr, projects.data, projectId]);
  const current = opened?.key === key ? opened : null;
  const available = !!projects.data?.some(p => p.id === projectId && p.status === 'active');
  const choices = current?.project && !rows.some(p => p.id === projectId) ? [...rows, current.project] : rows;
  if (!current && projects.error) return <ErrorBanner error={projects.error} />;
  if (!projects.data || !me.data) return <LoadingState />;
  return <div className="space-y-5">
    {!dpr && <Card title="Site and day"><div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
      <Field label="Site"><Select value={projectId} disabled={locked} className="min-h-11 md:text-[15px]" onChange={e => { if (!locked) setChosen(e.target.value); }}>
        {choices.map(p => <option key={p.id} value={p.id}>{projectLabel(p)}{p.status !== 'active' || !available && p.id === projectId ? ' (not available)' : ''}</option>)}
      </Select></Field>
      <Field label="Date"><Input type="date" inputSize="lg" value={date} disabled={locked} max={todayIst()} onChange={e => { if (!locked) setDate(e.target.value); }} /></Field>
    </div></Card>}
    {!current && <ErrorBanner error={ctx.error} />}
    {!current && !dpr && validContext?.existing && <Callout tone="info" title="This day already has a report"
      action={<Link to="/dpr/$id" params={{ id: validContext.existing.id }} className="font-semibold text-blue-700 underline">Open it</Link>}>
      One report per site and day. Open it to add to it.
    </Callout>}
    {!current && projectId && validDate && !ctx.error && !validContext?.existing && <LoadingState />}
    {queued > 0 && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">{ERROR_MESSAGES.OUTBOX_SAVED}</p>}
    {current && <Report key={`${key}-${queued}`} onQueued={() => { setLocked(false); setQueued(q => q + 1); }} projectCode={current.project?.code ?? ''} dpr={dpr} observedDpr={observedDpr} projectId={projectId} date={date} ownerId={me.data.id}
      ctx={validContext ?? current.context} contextError={ctx.error || (!validContext && !ctx.isPending ? new Error('We could not check the site and day for this report. Check your internet connection and try again.') : null)}
      projectError={projects.error} projectAvailable={available} onLock={setLocked} onSaved={onSaved} onCancel={onCancel} />}
  </div>;
}

function Report({ dpr, observedDpr, projectId, projectCode, date, ctx, contextError, projectError, projectAvailable, ownerId, onLock, onSaved, onQueued, onCancel }: {
  dpr?: DprDetail; observedDpr?: DprDetail; projectId: string; projectCode: string; date: string; ctx: DprContext; contextError: unknown; projectError: unknown; projectAvailable: boolean;
  ownerId: string; onLock: (locked: boolean) => void; onSaved: (d: DprDetail) => void; onQueued: () => void; onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const contractors = (useContractors().data ?? []).filter((c) => c.active && c.model);
  const norms = (useNorms().data ?? []).filter((n) => n.active);
  // Each contractor's open orders on the site (Pass 8, 3.1): a material row names one when there are several.
  const ordersOf = new Map<string, Array<{ id: string; no: string; title: string }>>();
  for (const i of ctx.woItems) {
    const list = ordersOf.get(i.contractorId) ?? [];
    if (!list.some((o) => o.id === i.workOrderId)) list.push({ id: i.workOrderId, no: i.woNo ?? '', title: i.woTitle });
    ordersOf.set(i.contractorId, list);
  }
  const [weather, setWeather] = useState<Weather>(dpr?.weather ?? 'clear');
  const [weatherNote, setWeatherNote] = useState(dpr?.weatherNote ?? '');
  const [crews, setCrews] = useState<Crew[]>(() =>
    (dpr?.manpower ?? [])
      .filter((m) => m.source === 'contractor')
      .map((m) => ({
        key: k(),
        contractorId: m.contractorId ?? '',
        trade: m.trade,
        headcount: m.headcount,
        note: m.note ?? null,
      })),
  );
  const [work, setWork] = useState<Work[]>(() =>
    dpr
      ? dpr.work.map((w) => ({
          key: k(),
          activity: w.activity,
          location: w.location ?? '',
          woItemId: w.woItemId ?? '',
          contractorId: w.contractorId ?? '',
          qty: w.qty ?? '',
          uom: w.uom ?? '',
          pct: w.pctComplete == null ? '' : String(w.pctComplete),
          normId: w.normId ?? '',
          jobLineId: (w as { jobLineId?: string | null }).jobLineId ?? '',
        }))
      : [],
  );
  // A new report starts with the day's issues split as they were given out; a saved draft keeps its own rows.
  const [mats, setMats] = useState<Mat[]>(() =>
    dpr
      ? dpr.materials.map((m) => ({
          key: k(),
          itemId: m.itemId,
          qty: m.qty,
          contractorId: m.contractorId ?? '',
          workOrderId: m.workOrderId ?? '',
          note: m.note ?? null,
        }))
      : (ctx.issuedByContractor ?? []).map((i) => ({ key: k(), itemId: i.itemId, qty: trimQty(i.qty), contractorId: i.contractorId ?? '', workOrderId: i.workOrderId ?? '', note: null })),
  );
  const [blocks, setBlocks] = useState<Block[]>(() =>
    (dpr?.hindrances ?? []).map((h) => ({
      key: k(),
      id: h.id,
      category: h.category,
      description: h.description,
      hoursLost: h.hoursLost ?? '',
      resolved: h.status === 'resolved',
    })),
  );
  const [machinery, setMachinery] = useState(dpr?.machinery ?? '');
  const [notes, setNotes] = useState(dpr?.notes ?? '');
  const [photos, setPhotos] = useState<File[]>([]);
  type Saved = { id: string; uploaded: number; revision: string | null; ids: string[]; expected: DprBody; resolutions: ReturnType<typeof resolutionState> };
  const [draft, setDraft] = useState<Saved | null>(() => dpr ? { id: dpr.id, uploaded: 0, revision: dpr.updatedAt, ids: dpr.attachments.map(file => file.id), expected: reportBody(dpr), resolutions: resolutionState(dpr) } : null);
  const savedRef = useRef(draft);
  const putSaved = (next: Saved) => {
    savedRef.current = next; setDraft(next);
    // Draft writes replace child rows. Rekey only a confirmed matching row, never local wording or photos.
    setBlocks(previous => previous.map((block, index) => {
      const row = next.expected.hindrances[index];
      if (!row || row.category !== block.category || row.description !== block.description.trim()) return block;
      return { ...block, id: row.id, resolved: next.resolutions[index]?.status === 'resolved' };
    }));
  };
  const [reason, setReason] = useState<'needed' | 'ready' | 'photos' | 'changed' | 'blocked' | null>(null);
  const [review, setReview] = useState<{ report: DprDetail; saved: Saved } | null>(null);
  const [unsavedReady, setUnsavedReady] = useState(false);
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const stage = useRef<'create' | 'patch' | 'upload' | 'submit' | 'read'>('create');
  const pendingFile = useRef<File | null>(null);
  // Keep the key for the lifetime of this selection, including a retry while the original upload is still in flight.
  const uploadKeys = useRef(new WeakMap<File, string>());
  const busy = useRef(false), mounted = useRef(true);
  const [openingOwner] = useState(ownerId);
  const remote = useQuery({ queryKey: dprKey(draft?.id ?? ''), queryFn: () => api<DprDetail>(`/api/dpr/${draft!.id}`), enabled: false });
  const latest = useRef({ ctx, contextError, projectError, projectAvailable, ownerId, observedDpr });
  latest.current = { ctx, contextError, projectError, projectAvailable, ownerId, observedDpr };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const previews = usePreviews(photos);
  const [tried, setTried] = useState(false);

  const woItem = new Map(ctx.woItems.map((i) => [i.id, i]));
  const issued = new Map(ctx.issued.map((i) => [i.itemId, i]));
  const directTotal = contextError ? undefined : ctx.direct.reduce((s, d) => s + d.headcount, 0);
  const crewTotal = crews.reduce((s, c) => s + (c.headcount || 0), 0);

  // --- validation ---
  const crewErr = (c: Crew) => ({
    contractorId: !c.contractorId ? 'Choose' : undefined,
    trade: !c.trade.trim() ? 'Trade' : undefined,
  });
  const workErr = (w: Work) => {
    const e: {
      activity?: string;
      qty?: string;
      uom?: string;
      pct?: string;
      normId?: string;
    } = {};
    if (!w.activity.trim()) e.activity = 'Say what was done';
    if (w.qty.trim() && !QTY_RE.test(w.qty.trim())) e.qty = 'A number';
    if (w.qty.trim() && !w.uom.trim()) e.uom = 'Unit';
    if (!w.qty.trim() && w.uom.trim()) e.qty = 'Quantity';
    if (w.pct.trim() && !(/^\d{1,3}$/.test(w.pct.trim()) && Number(w.pct) <= 100)) e.pct = '0 to 100';
    if (w.normId && !w.qty.trim()) e.normId = 'Needs the quantity';
    return e;
  };
  const allocated = new Map<string, number>();
  for (const m of mats) if (m.itemId && QTY_RE.test(m.qty.trim())) allocated.set(m.itemId, (allocated.get(m.itemId) ?? 0) + Number(m.qty));
  const matErr = (m: Mat) => {
    const e: { itemId?: string; qty?: string } = {};
    if (!m.itemId) e.itemId = 'Choose';
    if (!QTY_RE.test(m.qty.trim()) || Number(m.qty) <= 0) e.qty = 'A number';
    else if (m.itemId && (allocated.get(m.itemId) ?? 0) > Number(issued.get(m.itemId)?.qty ?? 0) + 1e-9) e.qty = `Only ${fmtQty(issued.get(m.itemId)?.qty ?? '0')} issued`;
    return e;
  };
  const blockErr = (b: Block) => {
    const e: { description?: string; hoursLost?: string } = {};
    if (!b.description.trim()) e.description = 'Describe it';
    if (b.hoursLost.trim() && !(Number(b.hoursLost) >= 0 && Number(b.hoursLost) <= 24)) e.hoursLost = '0 to 24';
    return e;
  };
  const has = (o: object) => Object.values(o).some(Boolean);
  const invalid = crews.some((c) => has(crewErr(c))) || work.some((w) => has(workErr(w))) || mats.some((m) => has(matErr(m))) || blocks.some((b) => has(blockErr(b)));
  const hasPhoto = photos.length > 0 || (dpr?.attachments.length ?? 0) > 0;
  const empty = work.length === 0 && blocks.length === 0;

  const body = (): DprBody => ({
    weather,
    weatherNote: weatherNote.trim() || null,
    manpower: crews.map((c) => ({
      contractorId: c.contractorId,
      trade: c.trade.trim(),
      headcount: c.headcount,
      note: c.note,
    })),
    machinery: machinery.trim() || null,
    work: work.map((w) => ({
      activity: w.activity.trim(),
      location: w.location.trim() || null,
      qty: w.qty.trim() || null,
      uom: w.uom.trim() || null,
      pctComplete: w.pct.trim() ? Number(w.pct) : null,
      woItemId: w.woItemId || null,
      contractorId: w.contractorId || null,
      normId: w.normId || null,
      ...(w.jobLineId ? { jobLineId: w.jobLineId } : {}),
    })),
    materials: mats.map((m) => ({
      itemId: m.itemId,
      qty: m.qty.trim(),
      contractorId: m.contractorId || null,
      workOrderId: (m.contractorId && m.workOrderId) || null,
      note: m.note,
    })),
    hindrances: blocks.map((b) => ({
      ...(b.id ? { id: b.id } : {}),
      category: b.category,
      description: b.description.trim(),
      hoursLost: b.hoursLost.trim() ? Number(b.hoursLost) : null,
    })),
    notes: notes.trim() || null,
  });

  // Pass 13, 1.1: one request id for the report meant, kept until it changes, so a save the outbox sends again makes one report.
  const createId = useRequestId([projectId, date, body()]);
  const keyOf = (file: File) => {
    const key = uploadKeys.current.get(file) ?? crypto.randomUUID();
    uploadKeys.current.set(file, key);
    return key;
  };
  const [initialBody] = useState(() => JSON.stringify(body()));
  const dirty = JSON.stringify(body()) !== initialBody || photos.length > 0 || !!draft;
  useEffect(() => { onLock(dirty || busy.current); return () => onLock(false); }, [dirty, onLock]);
  const accessProblem = () => {
    const v = latest.current, known = savedRef.current;
    if (v.ownerId !== openingOwner || !v.projectAvailable || v.projectError || v.contextError || v.ctx.projectId !== projectId || v.ctx.date !== date) return true;
    if (v.observedDpr && known && (v.observedDpr.id !== known.id || v.observedDpr.projectId !== projectId || v.observedDpr.reportDate !== date || v.observedDpr.status !== 'draft')) return true;
    if (v.ctx.existing && (!known || v.ctx.existing.id !== known.id || v.ctx.existing.status !== 'draft')) return true;
    if (known) {
      const state = qc.getQueryState<DprDetail>(dprKey(known.id));
      const data = state?.data;
      if (state?.error || data && (data.id !== known.id || data.projectId !== projectId || data.reportDate !== date || data.status !== 'draft' || data.updatedAt !== known.revision)) return true;
    }
    return false;
  };
  const blocked = accessProblem();
  const ensureWritable = () => { if (!mounted.current || accessProblem()) throw new ApiError(409, 'REPORT_REVIEW_REQUIRED', 'Check the saved report and site before continuing.'); };
  const check = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const known = savedRef.current;
      const cacheBefore = known ? qc.getQueryData<DprDetail>(dprKey(known.id))?.updatedAt : undefined;
      const [permitted, freshContext, fresh] = await Promise.all([
        api<Project[]>('/api/projects'), api<DprContext>(`/api/projects/${projectId}/dpr-context/${date}`),
        known ? api<DprDetail>(`/api/dpr/${known.id}`) : Promise.resolve(null),
      ]);
      if (freshContext.projectId !== projectId || freshContext.date !== date) throw new Error('We could not check the site and day for this report. Check your internet connection and try again.');
      if (!known || !fresh) {
        const allowed = permitted.some(p => p.id === projectId && p.status === 'active') && ownerId === openingOwner;
        const unsaved = allowed && freshContext.existing === null;
        return { permitted, freshContext, fresh: null, next: null, outcome: unsaved ? 'ready' as const : 'blocked' as const, unsaved, candidateId: allowed ? freshContext.existing?.id ?? null : null };
      }
      if (fresh.id !== known.id || fresh.projectId !== projectId || fresh.reportDate !== date || fresh.createdBy !== openingOwner || typeof fresh.updatedAt !== 'string') throw new Error(RECOVERY.unexpectedReply('daily report'));
      let outcome: 'ready' | 'blocked' | 'changed' | 'photos' = 'ready';
      let next = { ...known, revision: fresh.updatedAt, expected: reportBody(fresh), resolutions: resolutionState(fresh) };
      if (!permitted.some(p => p.id === projectId && p.status === 'active') || !freshContext.existing || freshContext.existing.id !== known.id || freshContext.existing.status !== 'draft' || ownerId !== openingOwner) outcome = 'blocked';
      else if (fresh.status !== 'draft' || !sameReport(fresh, known.expected) || JSON.stringify(resolutionState(fresh)) !== JSON.stringify(known.resolutions)) outcome = 'changed';
      else {
        const ids = new Set(fresh.attachments.map(file => file.id));
        const unknown = fresh.attachments.filter(file => !known.ids.includes(file.id));
        if (known.ids.some(id => !ids.has(id))) outcome = 'photos';
        else if (unknown.length) {
          if (unknown.length !== 1 || stage.current !== 'upload' || !pendingFile.current || unknown[0]!.uploadedBy !== openingOwner) outcome = 'photos';
          else {
            try {
              const blob = await apiBlob(`/api/files/${unknown[0]!.id}`);
              if (await identicalPhoto(pendingFile.current, blob)) next = { ...next, uploaded: known.uploaded + 1, ids: [...known.ids, unknown[0]!.id] };
              else outcome = 'photos';
            } catch { outcome = 'photos'; }
          }
        }
      }
      const cacheAfter = qc.getQueryData<DprDetail>(dprKey(known.id))?.updatedAt;
      if (cacheAfter !== cacheBefore && cacheAfter !== fresh.updatedAt) outcome = 'changed';
      return { permitted, freshContext, fresh, next, outcome, unsaved: false, candidateId: known.id };
    },
    onMutate: () => { setReason('needed'); setReview(null); setUnsavedReady(false); setCandidateId(null); },
    onSuccess: result => {
      if (!mounted.current) return;
      setUnsavedReady(result.unsaved); setCandidateId(result.candidateId);
      qc.setQueryData(['projects'], result.permitted); qc.setQueryData(dprContextKey(projectId, date), result.freshContext);
      if (result.fresh && result.next) {
        const cached = qc.getQueryData<DprDetail>(dprKey(result.fresh.id));
        if (!cached || cached.updatedAt === savedRef.current?.revision || cached.updatedAt === result.fresh.updatedAt) qc.setQueryData(dprKey(result.fresh.id), result.fresh);
        setReview({ report: result.fresh, saved: result.next });
      }
      setReason(result.outcome);
    },
    onSettled: () => { busy.current = false; },
  });
  /** The save itself: create or change the draft, send its photos, then submit or read it back. */
  const run = async (submit: boolean, input: DprBody, createBody: DprBody & { projectId: string; reportDate: string; requestId: string }) => {
    let known = savedRef.current;
    if (known) {
      if (!known.revision) throw new ApiError(409, 'REPORT_REVIEW_REQUIRED', 'Check the saved report before saving again.');
      stage.current = 'patch';
      const response = await api<DprDetail>(`/api/dpr/${known.id}`, { method: 'PATCH', body: { ...input, expectedUpdatedAt: known.revision } });
      if (response.id !== known.id || !response.updatedAt) throw new Error(RECOVERY.unexpectedReply('daily report'));
      known = { ...known, expected: Array.isArray(response.work) ? reportBody(response) : input, resolutions: Array.isArray(response.hindrances) ? resolutionState(response) : known.resolutions, revision: response.updatedAt };
      putSaved(known); qc.setQueryData(dprKey(known.id), response);
      if (Array.isArray(response.attachments)) {
        const ids = response.attachments.map(file => file.id);
        if (ids.length !== known.ids.length || ids.some(id => !known!.ids.includes(id))) {
          // An interrupted upload can commit after the status check. Reconcile it before sending any file again.
          if (pendingFile.current) stage.current = 'upload';
          throw new ApiError(409, 'PHOTO_REVIEW_REQUIRED', 'Check the saved photos before continuing.');
        }
      }
    } else {
      stage.current = 'create';
      const response = await api<DprDetail>('/api/dpr', { method: 'POST', body: createBody });
      known = { id: response.id, uploaded: 0, revision: response.updatedAt ?? null, ids: (response.attachments ?? []).map(file => file.id), expected: Array.isArray(response.work) ? reportBody(response) : input, resolutions: Array.isArray(response.hindrances) ? resolutionState(response) : initialResolutions(input) };
      putSaved(known);
      if (response.projectId === projectId && response.reportDate === date) qc.setQueryData(dprKey(known.id), response);
    }
    for (const file of photos.slice(known.uploaded)) {
      ensureWritable(); stage.current = 'upload'; pendingFile.current = file;
      const accepted = await uploadAttachment('dpr', known.id, file, keyOf(file));
      known = { ...known, uploaded: known.uploaded + 1, ids: [...known.ids, accepted.id] };
      putSaved(known); pendingFile.current = null;
    }
    ensureWritable(); stage.current = submit ? 'submit' : 'read';
    const saved = submit ? await api<DprDetail>(`/api/dpr/${known.id}/submit`, { method: 'POST', headers: known.revision ? { 'if-match': JSON.stringify(known.revision) } : undefined, body: {} }) : await api<DprDetail>(`/api/dpr/${known.id}`);
    if (saved.id !== known.id) throw new Error(RECOVERY.unexpectedReply('daily report'));
    if (!submit && known.revision && (saved.status !== 'draft' || saved.updatedAt !== known.revision || !sameReport(saved, known.expected) || JSON.stringify(resolutionState(saved)) !== JSON.stringify(known.resolutions))) {
      throw new ApiError(409, 'DPR_CHANGED', CONFLICT_MESSAGES.DPR_CHANGED);
    }
    if (saved.updatedAt) putSaved({ ...known, revision: saved.updatedAt });
    return { saved, submit };
  };
  const save = useMutation({
    networkMode: 'always',
    mutationFn: async (submit: boolean) => {
      ensureWritable();
      const input = body();
      const createBody = { projectId, reportDate: date, ...input, requestId: createId };
      // Pass 13, 1.1: a new report that gets no answer waits in the phone's outbox with its photos.
      if (savedRef.current) return run(submit, input, createBody);
      return sendOrQueue({
        userId: ownerId,
        kind: 'dpr',
        label: `Daily report, ${projectCode || 'site'}, ${formatDateShort(date)}`,
        summary: [
          `Weather: ${WEATHER_LABEL[input.weather]}`,
          ...input.work.map((w) => `Work: ${w.activity}${w.qty ? `, ${w.qty} ${w.uom ?? ''}`.trimEnd() : ''}`),
          ...input.hindrances.map((h) => `Blocker: ${h.description}`),
          ...(input.machinery ? [`Machinery: ${input.machinery}`] : []),
          ...(input.notes ? [`Notes: ${input.notes}`] : []),
        ],
        createPath: '/api/dpr',
        body: createBody,
        docType: 'dpr',
        files: photos.map((file) => ({ blob: file, name: file.name, type: file.type, requestId: keyOf(file) })),
        submitPath: submit ? '/api/dpr/:id/submit' : null,
        openPath: '/dpr/:id',
      }, () => run(submit, input, createBody));
    },
    onError: error => {
      if (!mounted.current) return;
      if (stage.current === 'upload' && error instanceof ApiError && [413, 415, 422].includes(error.status)) pendingFile.current = null;
      const validation = error instanceof ApiError && error.status === 422 && ['create', 'patch'].includes(stage.current);
      // Pass 11, 3.9: the phone had no connection, so the save never left it: say "Not saved" once, with no check to make.
      const notSent = error instanceof ApiError && error.code === 'NOT_SAVED_NO_CONNECTION' && ['create', 'patch'].includes(stage.current);
      if (notSent) { setReason(null); setReview(null); setUnsavedReady(false); return; }
      setReason(validation ? null : error instanceof ApiError && error.code === 'DPR_CHANGED' ? 'changed' : 'needed'); setReview(null); setUnsavedReady(false);
    },
    onSuccess: async (result) => {
      if (isQueued(result)) { if (mounted.current) onQueued(); return; }
      const { saved, submit } = result;
      qc.setQueryData(dprKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: DPR_LISTS_KEY }), qc.invalidateQueries({ queryKey: DPR_SUMMARY_KEY }), qc.invalidateQueries({ queryKey: ['dpr-context'] })]);
      toast.success(submit ? `Report ${saved.docNo ?? ''} sent for review` : 'Draft saved');
      if (mounted.current) onSaved(saved);
    },
    onSettled: () => { busy.current = false; },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (busy.current || reason || blocked || invalid || submit && (empty || !hasPhoto)) return;
    busy.current = true; save.mutate(submit);
  };
  const notice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!reason && !blocked) return;
    notice.current?.focus({ preventScroll: true }); notice.current?.scrollIntoView?.({ block: 'start' });
  }, [reason, blocked, check.status]);

  // "Start from the last report": only on a new report that has nothing typed yet (issued material
  // is filled in for the supervisor and does not count). Photos, weather, blockers and quantities stay out.
  const previous = !dpr ? ctx.previous ?? null : null;
  const untouched = crews.length === 0 && work.length === 0 && blocks.length === 0 && !machinery.trim() && !notes.trim() && photos.length === 0;
  const copyPrevious = () => {
    if (!previous) return;
    setCrews(previous.crews.map((c) => ({ key: k(), contractorId: c.contractorId, trade: c.trade, headcount: c.headcount, note: null })));
    setMachinery(previous.machinery ?? '');
    setWork(
      previous.workLines.map((l) => {
        const i = l.woItemId ? woItem.get(l.woItemId) : undefined;
        return { key: k(), activity: l.description, location: '', woItemId: i?.id ?? '', contractorId: i?.contractorId ?? '', qty: '', uom: i?.uom ?? '', pct: '', normId: i?.normId ?? '', jobLineId: '' };
      }),
    );
  };

  const setW = (key: number, p: Partial<Work>) => setWork((ws) => ws.map((w) => (w.key === key ? { ...w, ...p } : w)));
  // Pass 12, 1.7: picking a job line fills "Painting: Interior paint" and the line's unit.
  const jobLineChoices: JobLineChoice[] = (ctx as DprContext & { jobLines?: JobLineChoice[] }).jobLines ?? [];
  const jobLineById = new Map(jobLineChoices.map((l) => [l.id, l]));
  const jobLineName = (l: JobLineChoice) => `${TRADE_LABEL[l.trade]}: ${l.description}`;
  const pickJobLine = (key: number, id: string) => {
    const l = jobLineById.get(id);
    setW(key, l ? { jobLineId: id, activity: jobLineName(l), uom: l.unitLabel, woItemId: '' } : { jobLineId: '' });
  };
  const severalJobs = new Set(jobLineChoices.map((l) => l.bookingNo)).size > 1;
  const pickWoItem = (key: number, id: string) => {
    const i = woItem.get(id);
    setWork((ws) =>
      ws.map((w) =>
        w.key === key
          ? {
              ...w,
              woItemId: id,
              contractorId: i ? i.contractorId : w.contractorId,
              uom: i ? i.uom : w.uom,
              normId: i ? (i.normId ?? '') : w.normId,
              activity: w.activity || (i?.description ?? ''),
            }
          : w,
      ),
    );
  };

  const canContinue = reason === 'ready' && !projectError && !contextError && projectAvailable && ownerId === openingOwner && (
    unsavedReady && !savedRef.current && !ctx.existing ||
    !!review && !remote.error && ctx.existing?.id === review.saved.id && ctx.existing.status === 'draft' && remote.data?.updatedAt === review.saved.revision && remote.data.status === 'draft'
  );
  const recoveryTitle = check.isError ? 'Could not check this report'
    : canContinue ? (unsavedReady ? 'No saved report for this day' : 'Draft checked')
    : reason === 'photos' ? 'Photo upload needs review'
    : reason === 'changed' ? 'Saved report changed'
    : blocked || reason === 'blocked' ? 'Check the report and site'
    : 'Report save not confirmed';
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      {(reason || blocked) && <section ref={notice} tabIndex={-1} aria-label="Daily report recovery" className="scroll-mt-20 space-y-3 outline-none">
        <Callout tone={canContinue ? 'info' : 'warning'} role="alert" title={recoveryTitle}
          action={<div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={check.isPending} disabled={save.isPending} onClick={() => { if (!busy.current) { busy.current = true; check.mutate(); } }}>Check saved report</Button>
            {canContinue && <Button onClick={() => {
              if (busy.current) return;
              if (unsavedReady && !savedRef.current && !ctx.existing) { if (accessProblem()) return; }
              else if (review) { if (review.saved.uploaded > (savedRef.current?.uploaded ?? 0)) pendingFile.current = null; putSaved(review.saved); }
              else return;
              setReason(null); setReview(null); setUnsavedReady(false); save.reset(); check.reset();
            }}>{unsavedReady ? 'Continue editing' : 'Continue saved report'}</Button>}
            {(review?.report.id || draft?.id || candidateId) && <a href={`/dpr/${review?.report.id ?? draft?.id ?? candidateId}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center font-semibold text-blue-700 underline">Open saved report</a>}
          </div>}>
          {canContinue
            ? 'Continue to review your entries and photos. Choose Save draft or Submit when ready.'
            : 'Your entries and photos stay in this open form. Check the saved report before trying again.'}
        </Callout>
        {photos.length > 0 && <div className="flex flex-wrap gap-3 text-sm">{previews.map((url, index) => <a key={url} href={url} download={photos[index]?.name} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">Save photo {index + 1}</a>)}</div>}
      </section>}
      <fieldset disabled={save.isPending || check.isPending} className="space-y-5">
      {previous && untouched && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-blue-50/70 p-3 ring-1 ring-blue-200">
          <p className="text-sm text-blue-950">Same crews and work as the last report? Copy them, then change what is different today.</p>
          <Button variant="secondary" icon={Copy} className="min-h-11 w-full sm:w-auto" onClick={copyPrevious}>
            Start from {formatDateShort(previous.date)} report
          </Button>
        </div>
      )}
      <Card title="Weather">
        <div role="radiogroup" aria-label="Weather" className="grid grid-cols-4 gap-2 sm:grid-cols-7">
          {WEATHER.map((w) => {
            const Icon = WEATHER_ICON[w];
            const on = weather === w;
            return (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setWeather(w)}
                className={cn(
                  'flex min-h-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-label font-medium ring-1 transition-colors ring-inset',
                  on ? 'bg-blue-50 text-blue-800 ring-blue-500' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50',
                )}
              >
                <Icon className="size-5" aria-hidden="true" />
                {WEATHER_LABEL[w]}
              </button>
            );
          })}
        </div>
        <Input
          className="mt-3"
          value={weatherNote}
          maxLength={200}
          aria-label="Weather note"
          placeholder="Note, e.g. rain from 2 pm, work stopped 2 hours"
          onChange={(e) => setWeatherNote(e.target.value)}
        />
      </Card>

      <Section title="People on site" description={directTotal === undefined ? 'Attendance could not be checked. Contractor entries are kept.' : `${directTotal + crewTotal} today: ${directTotal} direct (from attendance), ${crewTotal} with contractors.`} icon={HardHat}>
        <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70">
          <p className="text-label font-medium text-slate-500">Direct labour (attendance)</p>
          {contextError ? <p role="status" className="mt-1 text-sm text-amber-900">Attendance unavailable</p> : ctx.direct.length ? (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {ctx.direct.map((d) => (
                <li key={d.trade} className="rounded-full bg-white px-2.5 py-1 text-sm text-slate-700 ring-1 ring-slate-200">
                  {d.trade} <span className="font-semibold tabular-nums">{d.headcount}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-slate-500">No one marked present yet. Mark attendance first.</p>
          )}
        </div>
        {crews.map((c, n) => {
          const e: { contractorId?: string; trade?: string } = tried ? crewErr(c) : {};
          return (
            <div key={c.key} className="grid grid-cols-[minmax(0,1fr)_6.25rem_2.75rem] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_9.5rem_2.75rem]">
              <Field compact className="col-span-2 min-w-0 sm:col-span-1" label="Contractor" error={e.contractorId}>
                <Select
                  className="min-h-11"
                  value={c.contractorId}
                  aria-invalid={!!e.contractorId}
                  onChange={(ev) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, contractorId: ev.target.value } : x)))}
                >
                  <option value="">Choose</option>
                  {contractors.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove crew ${n + 1}`} className="size-11 sm:order-last" onClick={() => setCrews((cs) => cs.filter((x) => x.key !== c.key))} />
              <Field compact className="min-w-0" label="Trade" error={e.trade}>
                <Input
                  inputSize="lg"
                  list="dpr-trades"
                  value={c.trade}
                  aria-invalid={!!e.trade}
                  placeholder="Mason"
                  onChange={(ev) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, trade: ev.target.value } : x)))}
                />
              </Field>
              <Field compact className="col-span-2 sm:col-span-1" label="Headcount">
                <Stepper value={c.headcount} label={`Crew ${n + 1} headcount`} onChange={(v) => setCrews((cs) => cs.map((x) => (x.key === c.key ? { ...x, headcount: v } : x)))} />
              </Field>
            </div>
          );
        })}
        <datalist id="dpr-trades">
          {['Mason', 'Helper', 'Bar bender', 'Carpenter', 'Plumber', 'Electrician', 'Painter', 'Tile fixer', 'Welder'].map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <AddButton
          onClick={() =>
            setCrews((cs) => [
              ...cs,
              {
                key: k(),
                contractorId: cs[cs.length - 1]?.contractorId ?? '',
                trade: '',
                headcount: 1,
                note: null,
              },
            ])
          }
        >
          Add a contractor crew
        </AddButton>
      </Section>

      <Section title="Work done" description="Against a work-order line where there is one: the contractor and material norm follow." icon={ClipboardList} invalid={tried && empty}>
        {work.map((w, n) => {
          const e = tried ? workErr(w) : {};
          const unitNorms = norms.filter((x) => !w.uom.trim() || x.activityUom.toLowerCase() === w.uom.trim().toLowerCase());
          return (
            <div key={w.key} className="space-y-3 rounded-lg p-3 ring-1 ring-slate-200">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Activity {n + 1}</span>
                <IconButton icon={Trash2} label={`Remove activity ${n + 1}`} onClick={() => setWork((ws) => ws.filter((x) => x.key !== w.key))} />
              </div>
              {jobLineChoices.length > 0 && (
                <Field compact label="Pick from the job's lines">
                  <Select className="min-h-11" value={w.jobLineId} onChange={(ev) => pickJobLine(w.key, ev.target.value)}>
                    <option value="">Not on a job line</option>
                    {jobLineChoices.map((l) => (
                      <option key={l.id} value={l.id}>
                        {severalJobs ? `${l.bookingNo} · ` : ''}Line {l.lineNo} · {jobLineName(l)} ({l.unitLabel})
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {ctx.woItems.length > 0 && !w.jobLineId && (
                <Field compact label="Work-order line (optional)">
                  <Select className="min-h-11" value={w.woItemId} onChange={(ev) => pickWoItem(w.key, ev.target.value)}>
                    <option value="">Not on a work order</option>
                    {ctx.woItems.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.contractorName} · {i.description} ({i.uom})
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field compact label="What was done" error={e.activity}>
                  <Input
                    inputSize="lg"
                    value={w.activity}
                    maxLength={200}
                    aria-invalid={!!e.activity}
                    placeholder="e.g. Brickwork, 2nd floor"
                    onChange={(ev) => setW(w.key, { activity: ev.target.value })}
                  />
                </Field>
                <Field compact label="Where">
                  <Input inputSize="lg" value={w.location} maxLength={150} placeholder="e.g. Block A, grid 3–5" onChange={(ev) => setW(w.key, { location: ev.target.value })} />
                </Field>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field compact label="Quantity" error={e.qty}>
                  <Input inputMode="decimal" inputSize="lg" className="text-right tabular-nums" value={w.qty} aria-invalid={!!e.qty} onChange={(ev) => setW(w.key, { qty: ev.target.value })} />
                </Field>
                <Field compact label="Unit" error={e.uom}>
                  <Input inputSize="lg" value={w.uom} maxLength={20} disabled={!!w.woItemId || !!w.jobLineId} aria-invalid={!!e.uom} placeholder="sqm" onChange={(ev) => setW(w.key, { uom: ev.target.value })} />
                </Field>
                <Field compact label="% complete" error={e.pct}>
                  <Input
                    inputMode="numeric"
                    inputSize="lg"
                    className="text-right tabular-nums"
                    value={w.pct}
                    aria-invalid={!!e.pct}
                    placeholder="—"
                    onChange={(ev) => setW(w.key, { pct: ev.target.value })}
                  />
                </Field>
              </div>
              {w.jobLineId && w.qty.trim() && <p className="-mt-1 text-label text-slate-500">A rough figure for the Job screen. Only a measurement is billed.</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field compact label="Contractor">
                  <Select className="min-h-11" value={w.contractorId} disabled={!!w.woItemId} onChange={(ev) => setW(w.key, { contractorId: ev.target.value })}>
                    <option value="">Direct (own labour)</option>
                    {contractors.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field compact label="Material norm to check" error={e.normId}>
                  <Select className="min-h-11" value={w.normId} aria-invalid={!!e.normId} onChange={(ev) => setW(w.key, { normId: ev.target.value })}>
                    <option value="">No check</option>
                    {unitNorms.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} ({fmtQty(x.qtyPerUnit)} {x.itemUom}/{x.activityUom})
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>
          );
        })}
        {tried && empty && (
          <p role="alert" className="flex items-center gap-1.5 text-label font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Add the work done today, or a blocker that held it up.
          </p>
        )}
        <AddButton
          onClick={() =>
            setWork((ws) => [
              ...ws,
              {
                key: k(),
                activity: '',
                location: '',
                woItemId: '',
                contractorId: '',
                qty: '',
                uom: '',
                pct: '',
                normId: '',
                jobLineId: '',
              },
            ])
          }
        >
          Add work done
        </AddButton>
      </Section>

      <Section title="Material" description="Deliveries are read from the site's records; split today's issues by who used them." icon={Boxes}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Facts title="Received today" icon={Truck} empty="No deliveries recorded.">
            {ctx.received.map((r) => (
              <li key={`${r.grnId}-${r.itemId}`} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{r.itemName}</span>
                <span className="shrink-0 font-medium tabular-nums">{qtyUnit(r.acceptedQty, r.uom)}</span>
              </li>
            ))}
          </Facts>
          <Facts title="Issued to work today" icon={Boxes} empty="Nothing issued from site stock.">
            {ctx.issued.map((r) => (
              <li key={r.itemId} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{r.itemName}</span>
                <span className="shrink-0 text-right font-medium tabular-nums">
                  {qtyUnit(r.qty, r.uom)}
                  {/* Review I-5: the net of the day's returns, with both figures. */}
                  {r.returnedQty && <span className="block text-xs font-normal text-slate-500">{`${trimQty(r.issuedQty!)} issued, ${trimQty(r.returnedQty)} returned`}</span>}
                </span>
              </li>
            ))}
          </Facts>
        </div>
        {mats.map((m, n) => {
          const e = tried ? matErr(m) : {};
          const it = issued.get(m.itemId);
          return (
            <div key={m.key} className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[minmax(0,1fr)_8.5rem_minmax(0,1fr)_2.75rem] sm:items-end">
              <Field compact label="Material" error={e.itemId}>
                <Select className="min-h-11" value={m.itemId} aria-invalid={!!e.itemId} onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, itemId: ev.target.value } : x)))}>
                  <option value="">Choose</option>
                  {ctx.issued.map((i) => (
                    <option key={i.itemId} value={i.itemId}>
                      {i.itemName}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove material ${n + 1}`} className="size-11 sm:order-last" onClick={() => setMats((ms) => ms.filter((x) => x.key !== m.key))} />
              <Field compact className="col-span-2 sm:col-span-1" label={`Qty${it ? ` (${it.uom})` : ''}`} error={e.qty}>
                <Input
                  inputMode="decimal"
                  inputSize="lg"
                  className="text-right tabular-nums"
                  value={m.qty}
                  aria-invalid={!!e.qty}
                  onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, qty: ev.target.value } : x)))}
                />
              </Field>
              <Field compact className="col-span-2 sm:col-span-1" label="Used by">
                <Select className="min-h-11" value={m.contractorId} onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, contractorId: ev.target.value, workOrderId: '' } : x)))}>
                  <option value="">Direct work</option>
                  {contractors.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {(ordersOf.get(m.contractorId)?.length ?? 0) > 1 && (
                <Field compact className="col-span-2 sm:col-span-3" label={`Work order for material ${n + 1}`}>
                  <Select className="min-h-11" value={m.workOrderId} onChange={(ev) => setMats((ms) => ms.map((x) => (x.key === m.key ? { ...x, workOrderId: ev.target.value } : x)))}>
                    <option value="">Not named</option>
                    {ordersOf.get(m.contractorId)!.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.no} {o.title}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          );
        })}
        {ctx.issued.length > 0 && (
          <AddButton
            onClick={() => {
              const left = ctx.issued.find((i) => (allocated.get(i.itemId) ?? 0) < Number(i.qty));
              const rest = left ? Number(left.qty) - (allocated.get(left.itemId) ?? 0) : 0;
              setMats((ms) => [
                ...ms,
                {
                  key: k(),
                  itemId: left?.itemId ?? '',
                  qty: left ? String(Number(rest.toFixed(3))) : '',
                  contractorId: '',
                  workOrderId: '',
                  note: null,
                },
              ]);
            }}
          >
            Allocate an issue
          </AddButton>
        )}
      </Section>

      <Card title="Machinery and tools">
        <Textarea
          rows={2}
          aria-label="Machinery and tools"
          maxLength={1000}
          value={machinery}
          placeholder="e.g. Mixer 1 (8 h), vibrator 2, tower crane idle (no operator)"
          onChange={(e) => setMachinery(e.target.value)}
        />
      </Card>

      <Section title="Blockers" description="What held work up today. They stay open until resolved." icon={TriangleAlert}>
        {ctx.openHindrances.filter((h) => h.dprId !== dpr?.id).length > 0 && (
          <div className="rounded-lg bg-amber-50/70 p-3 ring-1 ring-amber-200">
            <p className="text-label font-semibold text-amber-900">Still open from earlier days</p>
            <ul className="mt-1 space-y-0.5 text-sm text-amber-950">
              {ctx.openHindrances
                .filter((h) => h.dprId !== dpr?.id)
                .map((h) => (
                  <li key={h.id}>
                    {HINDRANCE_LABEL[h.category]}: {h.description} <span className="text-label text-amber-800">(since {h.reportDate})</span>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {blocks.map((b, n) => {
          const e = tried ? blockErr(b) : {};
          if (b.resolved)
            return (
              <p key={b.key} className="rounded-lg bg-emerald-50/60 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-200">
                <span className="font-medium">Resolved:</span> {HINDRANCE_LABEL[b.category]}, {b.description}
              </p>
            );
          return (
            <div key={b.key} className="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[11rem_minmax(0,1fr)_7rem_2.75rem] sm:items-end">
              <Field compact label="Kind">
                <Select
                  className="min-h-11"
                  value={b.category}
                  onChange={(ev) =>
                    setBlocks((bs) =>
                      bs.map((x) =>
                        x.key === b.key
                          ? {
                              ...x,
                              category: ev.target.value as HindranceCategory,
                            }
                          : x,
                      ),
                    )
                  }
                >
                  {HINDRANCE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {HINDRANCE_LABEL[c]}
                    </option>
                  ))}
                </Select>
              </Field>
              <IconButton icon={Trash2} label={`Remove blocker ${n + 1}`} className="size-11 sm:order-last" onClick={() => setBlocks((bs) => bs.filter((x) => x.key !== b.key))} />
              <Field compact label="What happened" error={e.description}>
                <Input
                  inputSize="lg"
                  value={b.description}
                  maxLength={500}
                  aria-invalid={!!e.description}
                  placeholder="e.g. Cement not delivered"
                  onChange={(ev) => setBlocks((bs) => bs.map((x) => (x.key === b.key ? { ...x, description: ev.target.value } : x)))}
                />
              </Field>
              <Field compact label="Hours lost" error={e.hoursLost}>
                <Input
                  inputMode="decimal"
                  inputSize="lg"
                  className="text-right tabular-nums"
                  value={b.hoursLost}
                  placeholder="—"
                  aria-invalid={!!e.hoursLost}
                  onChange={(ev) => setBlocks((bs) => bs.map((x) => (x.key === b.key ? { ...x, hoursLost: ev.target.value } : x)))}
                />
              </Field>
            </div>
          );
        })}
        <AddButton
          onClick={() =>
            setBlocks((bs) => [
              ...bs,
              {
                key: k(),
                category: 'material',
                description: '',
                hoursLost: '',
              },
            ])
          }
        >
          Add a blocker
        </AddButton>
      </Section>

      <Card title="Site photos" description="At least one photo of the day's work is needed to submit.">
        {dpr && dpr.attachments.length > 0 && (
          <div className="mb-4">
            <AttachmentList files={dpr.attachments} />
          </div>
        )}
        <fieldset disabled={!!reason || blocked || !!pendingFile.current}><PhotoPicker photos={photos} onChange={setPhotos} uploaded={draft?.uploaded ?? 0} invalid={tried && !hasPhoto} /></fieldset>
        {tried && !hasPhoto && (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-label font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Take a photo before submitting (a draft can be saved without one).
          </p>
        )}
      </Card>

      <Card title="Notes (optional)">
        <Textarea rows={2} aria-label="Notes" maxLength={2000} value={notes} placeholder="Anything else the office should know" onChange={(e) => setNotes(e.target.value)} />
      </Card>

      </fieldset>
      {!reason && !blocked && <ErrorBanner error={save.error} />}
      <StickyBar>
        <div className="flex items-center justify-end gap-1.5 sm:gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{work.length}</span> {work.length === 1 ? 'activity' : 'activities'} ·{' '}
            <span className="font-semibold text-slate-900 tabular-nums">{directTotal === undefined ? '—' : directTotal + crewTotal}</span> people
          </p>
          {onCancel && (
            <Button variant="ghost" className="mr-auto max-sm:px-2 sm:mr-0" disabled={save.isPending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button variant="secondary" className="max-sm:px-2" disabled={save.isPending || check.isPending || !!reason || blocked} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" className="max-sm:px-2" icon={Send} disabled={save.isPending || check.isPending || !!reason || blocked} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

function Section({ title, description, icon: Icon, invalid, children }: { title: string; description?: string; icon: typeof Plus; invalid?: boolean; children: ReactNode }) {
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Icon className="size-4 text-slate-400" aria-hidden="true" />
          {title}
        </span>
      }
      description={description}
      className={invalid ? 'ring-1 ring-red-300' : undefined}
    >
      <div className="space-y-3">{children}</div>
    </Card>
  );
}

function Facts({ title, icon: Icon, empty, children }: { title: string; icon: typeof Plus; empty: string; children: ReactNode[] }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70">
      <p className="flex items-center gap-1.5 text-label font-medium text-slate-500">
        <Icon className="size-3.5" aria-hidden="true" />
        {title}
      </p>
      {children.length ? <ul className="mt-1.5 space-y-1 text-sm text-slate-700">{children}</ul> : <p className="mt-1 text-sm text-slate-500">{empty}</p>}
    </div>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="secondary" icon={Plus} className="min-h-11 w-full sm:w-auto" onClick={onClick}>
      {children}
    </Button>
  );
}

function Stepper({ value, label, onChange }: { value: number; label: string; onChange: (v: number) => void }) {
  return (
    <div role="group" aria-label={label} className="flex h-11 items-center rounded-lg bg-white ring-1 ring-slate-300 ring-inset">
      <button
        type="button"
        aria-label="One fewer"
        disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
        className="flex h-full w-11 items-center justify-center rounded-l-lg text-slate-600 hover:bg-slate-50 disabled:text-slate-300"
      >
        <Minus className="size-4" aria-hidden="true" />
      </button>
      <input
        aria-label={`${label} number`}
        inputMode="numeric"
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value.replace(/\D/g, ''));
          onChange(Math.max(1, Math.min(2000, v || 1)));
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-center text-base font-semibold text-slate-900 tabular-nums focus:outline-none"
      />
      <button
        type="button"
        aria-label="One more"
        onClick={() => onChange(Math.min(2000, value + 1))}
        className="flex h-full w-11 items-center justify-center rounded-r-lg text-slate-600 hover:bg-slate-50"
      >
        <Plus className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
