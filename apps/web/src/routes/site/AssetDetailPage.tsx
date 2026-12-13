import { measuredPosition } from '../../geolocation';
import { ASSET_CONDITION_LABEL, assetDateMinimum, can, formatINR, WRITEOFF_REASON_LABEL, WRITEOFF_REASONS, type AssetCondition, type CustodianType, type WriteoffReason } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import {
  ArchiveX,
  ArrowLeftRight,
  CalendarClock,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  FileText,
  FolderKanban,
  Hash,
  IndianRupee,
  MapPin,
  PackagePlus,
  ScanEye,
  Settings2,
  UserRound,
  UserRoundCog,
  Wrench,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { AttachmentList, FileCapture, uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, Callout, Card, cn, DetailList, Dialog, DocPageSkeleton, DropdownMenu, Field, formatDate, Input, PageHeader, Select, StatusBadge, Textarea, toast } from '../../components/ui';
import { formatIstDateTime, todayIst } from '../../workflow';
import { useAssetActionReview, type AssetActionPrivacy } from './AssetActionReview';
import { assetDateError } from './assetDates';
import { ContractorSelect, PersonSelect, PhotoPicker, QtyStepper } from './parts';
import { ASSETS_PATH, docKey, listKey, type AssetDetail, type AssetEvent, type AssetVerification, type WriteoffDetail } from './types';

const key = (id: string) => docKey('asset', id);
const deniedRead = (error: unknown): error is ApiError => error instanceof ApiError && [401, 403, 404].includes(error.status);
function retainReadError(qc: QueryClient, id: string, error: unknown) {
  if (deniedRead(error)) qc.getQueryCache().find({ queryKey: key(id) })?.setState({ status: 'error', error });
}

export function AssetDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: key(id), queryFn: () => api<AssetDetail>(`/api/assets/${id}`), refetchOnWindowFocus: 'always' });
  const me = useMe().data;
  if (q.error && !q.data) return <DocLoadError error={q.error} backTo={ASSETS_PATH} backLabel="Site assets" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <>
    {q.error && <Callout tone="warning" title="Could not refresh this asset" className="mb-5"
      action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Check asset again</Button>}>
      Your open observation and saved check-ins are kept.
    </Callout>}
    <AssetView a={q.data} readError={q.error} />
  </>;
}

type DialogKind = 'checkin' | 'transfer' | 'custody' | 'condition' | 'writeoff';

function AssetView({ a, readError }: { a: AssetDetail; readError: unknown }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const accessBusy = useRef(false);
  const [accessError, setAccessError] = useState<unknown>(null);
  const [open, setOpen] = useState<DialogKind | null>(null);
  const [openingActor]=useState(me);
  const [privateAction,setPrivateAction]=useState(false);
  const actorChanged=me.id!==openingActor.id||me.role!==openingActor.role||!me.active;
  const hidden=privateAction||actorChanged||deniedRead(readError);
  useEffect(()=>{if(actorChanged||deniedRead(readError))setPrivateAction(true);},[actorChanged,readError]);
  const recoverAccess = useMutation({
    mutationFn: async () => {
      const token = getTokens()?.accessToken;
      const generation = qc.getQueryState(ME_KEY)?.dataUpdateCount;
      const assertCurrent = () => {
        if (getTokens()?.accessToken !== token || qc.getQueryState(ME_KEY)?.dataUpdateCount !== generation) {
          throw new ApiError(409, 'ASSET_OPERATOR_CHANGED', 'The account check changed. Check asset access again.');
        }
      };
      const current = await api<SessionUser>('/api/me');
      assertCurrent();
      if (!current.active || current.id !== openingActor.id || current.role !== openingActor.role) {
        throw new ApiError(409, 'ASSET_OPERATOR_CHANGED', 'Return to the original authorised account and check asset access.');
      }
      const asset = await api<AssetDetail>(`/api/assets/${a.id}`);
      assertCurrent();
      if (asset.id !== a.id) throw new ApiError(403, 'FORBIDDEN', 'The current asset could not be confirmed.');
      return { current, asset, assertCurrent };
    },
    onSuccess: ({ current, asset, assertCurrent }) => {
      try { assertCurrent(); } catch (error) { setAccessError(error); setPrivateAction(true); return; }
      // Publishing follows both fresh reads. Background asset refetches never clear this latch.
      qc.setQueryData(ME_KEY, current);
      qc.setQueryData(key(asset.id), asset);
      if (open === 'checkin' || open === 'writeoff') setOpen(null);
      setPrivateAction(false);
      setAccessError(null);
    },
    onError: error => { setPrivateAction(true); setAccessError(error); },
    onSettled: () => { accessBusy.current = false; },
  });
  const privacy:AssetActionPrivacy={hidden,onConceal:()=>setPrivateAction(true),onReviewed:()=>setPrivateAction(false)};
  const live = a.condition !== 'written_off';
  const onSite = me.role !== 'supervisor' || me.projectIds.includes(a.projectId);
  const manage = can(me.role, 'assets.manage');
  const verify = can(me.role, 'assets.verify') && onSite;
  const handle = manage || verify;
  const money = a.costPaise !== undefined;
  const pendingChecks = a.verifications.filter((v) => v.status === 'draft' && v.createdBy === me.id);
  const pendingCheck = pendingChecks.find(v => !staleCheck(a, v));

  const menu = [
    handle && { label: 'Change holder', icon: UserRoundCog, onSelect: () => setOpen('custody') },
    handle && { label: 'Report condition', icon: Settings2, onSelect: () => setOpen('condition') },
    manage && { label: 'Move to another site', icon: ArrowLeftRight, onSelect: () => setOpen('transfer') },
    verify && { label: 'Write off', icon: ArchiveX, onSelect: () => setOpen('writeoff'), danger: true },
  ].filter(Boolean) as Array<{ label: string; icon: LucideIcon; onSelect: () => void; danger?: boolean }>;

  return (
    <div>
      {hidden?<>
        <DocLoadError error={readError??new ApiError(403,'FORBIDDEN','Asset access needs checking')} backTo={ASSETS_PATH} backLabel="Site assets"/>
        {open !== 'transfer' && open !== 'custody' && open !== 'condition' && <div className="mt-4 space-y-3">
          <Button loading={recoverAccess.isPending} onClick={() => { if (accessBusy.current) return; accessBusy.current = true; setAccessError(null); recoverAccess.mutate(); }}>Check asset access</Button>
          <ErrorBanner error={accessError}/>
        </div>}
      </>:<>
      <PageHeader
        eyebrow={<BackLink to={ASSETS_PATH}>Site assets</BackLink>}
        title={
          <span>
            {a.name}
            {a.qty > 1 && <span className="font-normal text-slate-500"> × {a.qty}</span>}
          </span>
        }
        badge={<StatusBadge status={a.condition} />}
        meta={
          <>
            <span className="font-mono font-medium text-slate-700">{a.tag}</span>
            <span aria-hidden="true">·</span>
            <span>{a.category === 'machinery' ? 'Machinery' : 'Tool'}</span>
            <span aria-hidden="true">·</span>
            <span>{a.projectCode}</span>
          </>
        }
        actions={
          live && (
            <>
              {menu.length > 0 && (
                <DropdownMenu
                  label="More actions"
                  trigger={(p) => (
                    <Button {...p} variant="secondary" iconRight={ChevronDown}>
                      More
                    </Button>
                  )}
                  items={menu.map((m) => ({ label: m.label, icon: m.icon, onSelect: m.onSelect, danger: m.danger }))}
                />
              )}
              {verify && !pendingCheck && (
                <Button icon={ScanEye} onClick={() => setOpen('checkin')}>
                  Check in
                </Button>
              )}
            </>
          )
        }
      />
      {a.verificationDue && live && (
        <Callout tone="warning" icon={CalendarClock} className="mb-5" title={`Check-in due since ${formatDate(a.verificationDueOn!)}`}>
          {a.lastVerifiedOn ? `Last seen on ${formatDate(a.lastVerifiedOn)}.` : 'Not checked since it was registered.'} A check-in records that it was seen, with a photo.
        </Callout>
      )}
      {pendingChecks.map(v => <PendingCheckIn key={v.id} a={a} checkId={v.id} />)}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Site', icon: FolderKanban, value: `${a.projectCode} ${a.projectName}` },
                { label: 'With', icon: UserRound, value: a.custodianName, sub: a.custodianType === 'contractor' ? 'Contractor' : 'Staff' },
                { label: 'Last seen', icon: ScanEye, value: a.lastVerifiedOn ? formatDate(a.lastVerifiedOn) : 'Not checked yet', sub: live && a.verificationDueOn ? `Next check-in by ${formatDate(a.verificationDueOn)}` : undefined },
                { label: 'Pieces', icon: Hash, value: a.qty === a.originalQty ? String(a.qty) : `${a.qty} of ${a.originalQty}`, sub: a.qty !== a.originalQty ? `${a.originalQty - a.qty} written off` : undefined },
                { label: 'In use since', icon: CalendarDays, value: formatDate(a.acquiredOn), sub: a.source === 'site_stock' ? 'Taken from site stock' : 'Entered directly' },
                money && {
                  label: 'Book cost',
                  icon: IndianRupee,
                  value: formatINR(a.costPaise ?? 0),
                  sub: a.capitalised ? (a.costInBooks ? `Capitalised (${a.category === 'machinery' ? '1210 Plant & Machinery' : '1220 Tools & Equipment'})` : 'Capitalised in the register; cost expensed in the books') : 'Expensed to the site (5630 Small Tools)',
                },
                (a.makeModel || a.serialNo) && { label: 'Make / serial', icon: Wrench, value: [a.makeModel, a.serialNo].filter(Boolean).join(' · ') },
                a.purchaseRef && { label: 'Purchase ref', icon: FileText, value: a.purchaseRef },
                a.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{a.notes}</span>, wide: true },
              ]}
            />
          </Card>
          <Card title="Check-ins" description="Each time someone saw it at site, with a photo.">
            {a.verifications.filter((v) => v.status === 'posted').length === 0 ? (
              <p className="text-sm text-slate-500">No check-ins yet.</p>
            ) : (
              <ul className="space-y-4">
                {a.verifications
                  .filter((v) => v.status === 'posted')
                  .map((v) => (
                    <li key={v.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium text-slate-900">
                            Found {v.foundQty} · {ASSET_CONDITION_LABEL[v.condition]}
                          </p>
                          <p className="text-label text-slate-500">
                            {formatIstDateTime(v.recordedAt ?? v.createdAt)} · {v.byName}
                            {v.lat !== null && v.lng !== null && (
                              <span className="ml-1 inline-flex items-center gap-0.5">
                                · <MapPin className="size-3" aria-hidden="true" /> {v.lat.toFixed(4)}, {v.lng.toFixed(4)}
                              </span>
                            )}
                          </p>
                        </div>
                        {v.foundQty < a.qty && (
                          <Badge tone="red" size="sm">
                            {a.qty - v.foundQty} missing
                          </Badge>
                        )}
                      </div>
                      {v.note && <p className="mt-2 text-sm text-slate-700">{v.note}</p>}
                      <div className="mt-3">
                        <AttachmentList files={v.attachments} />
                      </div>
                    </li>
                  ))}
              </ul>
            )}
          </Card>
          {a.writeoffs.length > 0 && (
            <Card title="Write-offs">
              <ul className="divide-y divide-slate-100">
                {a.writeoffs.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <Link to="/assets/write-offs/$id" params={{ id: w.id }} className="text-sm font-medium text-slate-900 hover:text-blue-700 hover:underline">
                        {w.docNo ?? 'Draft write-off'} · {w.qty} {w.qty === 1 ? 'piece' : 'pieces'} {WRITEOFF_REASON_LABEL[w.reason].toLowerCase()}
                      </Link>
                      <p className="text-label text-slate-500">{formatDate(w.writeoffDate)}</p>
                    </div>
                    <StatusBadge status={w.status} size="sm" />
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
        <EventTimeline events={a.events} />
      </div>

      </>}
      {!hidden && open === 'checkin' && <CheckInDialog a={a} onClose={() => setOpen(null)} />}
      {open === 'transfer' && <MoveDialog a={a} privacy={privacy} onClose={() => setOpen(null)} />}
      {open === 'custody' && <CustodyDialog a={a} privacy={privacy} onClose={() => setOpen(null)} />}
      {open === 'condition' && <ConditionDialog a={a} privacy={privacy} onClose={() => setOpen(null)} />}
      {!hidden && open === 'writeoff' && <WriteoffDialog a={a} onClose={() => setOpen(null)} />}
    </div>
  );
}

const EVENT: Record<AssetEvent['event'], { icon: LucideIcon; label: string; tone: string }> = {
  register: { icon: PackagePlus, label: 'Registered', tone: 'bg-blue-50 text-blue-600 ring-blue-200' },
  transfer: { icon: ArrowLeftRight, label: 'Moved site', tone: 'bg-sky-50 text-sky-600 ring-sky-200' },
  custody: { icon: UserRoundCog, label: 'Handed over', tone: 'bg-violet-50 text-violet-600 ring-violet-200' },
  condition: { icon: Settings2, label: 'Condition', tone: 'bg-amber-50 text-amber-600 ring-amber-200' },
  verify: { icon: ClipboardCheck, label: 'Checked in', tone: 'bg-emerald-50 text-emerald-600 ring-emerald-200' },
  write_off: { icon: ArchiveX, label: 'Written off', tone: 'bg-red-50 text-red-600 ring-red-200' },
};

const cond = (c: string | null) => (c ? (ASSET_CONDITION_LABEL[c as AssetCondition] ?? c) : '');

function eventText(e: AssetEvent): string {
  switch (e.event) {
    case 'register':
      return `At ${e.toProjectCode ?? ''}${e.toCustodian ? `, with ${e.toCustodian}` : ''}${e.qty ? ` (${e.qty} ${e.qty === 1 ? 'piece' : 'pieces'})` : ''}`;
    case 'transfer':
      return `${e.fromProjectCode} → ${e.toProjectCode}${e.toCustodian ? `, now with ${e.toCustodian}` : ''}`;
    case 'custody':
      return `${e.fromCustodian ?? '—'} → ${e.toCustodian}`;
    case 'condition':
      return `${cond(e.fromCondition)} → ${cond(e.toCondition)}`;
    case 'verify':
      return `Seen: ${e.qty ?? ''} ${e.toCondition ? `· ${cond(e.toCondition)}` : ''}`;
    case 'write_off':
      return `${e.qty ?? ''} ${e.qty === 1 ? 'piece' : 'pieces'} off the register`;
  }
}

function EventTimeline({ events }: { events: AssetEvent[] }) {
  return (
    <Card title="History" description="Every move, hand-over and check.">
      <ol>
        {events.map((e, i) => {
          const s = EVENT[e.event];
          return (
            <li key={e.id} className="relative flex gap-3 pb-5 last:pb-0">
              {i < events.length - 1 && <span aria-hidden="true" className="absolute top-8 bottom-0 left-[13px] w-px bg-slate-200" />}
              <span className={cn('relative flex size-7 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', s.tone)}>
                <s.icon className="size-3.5" aria-hidden="true" strokeWidth={2.2} />
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <p className="text-sm font-medium text-slate-900">{s.label}</p>
                <p className="text-sm text-slate-700">{eventText(e)}</p>
                <p className="mt-0.5 text-label text-slate-500">
                  {formatDate(e.date)} · {e.byName}
                </p>
                {e.note && <p className="mt-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700">{e.note}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function useRefresh(a: AssetDetail) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: key(a.id) }), qc.invalidateQueries({ queryKey: listKey('asset') })]);
}

function matchesSelectedFiles(files: AssetVerification['attachments'], picked: File[], confirmed: number) {
  return files.length >= confirmed && files.length <= picked.length && files.every((file, index) => {
    const choice = picked[index];
    return choice && file.filename === choice.name && file.size === choice.size && file.mime === choice.type;
  });
}

const staleCheck = (a: AssetDetail, v: AssetVerification) => !!v.stale || (v.projectId != null && v.projectId !== a.projectId);
const assignmentRefused = (error: unknown) => error instanceof ApiError && ['ASSET_CHECK_IN_STALE', 'PROJECT_FORBIDDEN'].includes(error.code);
const uncertainResponse = (error: unknown) => !(error instanceof ApiError) || error.status >= 500 || error.status === 408;
const sameObservation = (v: AssetVerification, expected: Pick<AssetVerification, 'foundQty' | 'condition' | 'note'>, projectId: string) =>
  (v.projectId == null || v.projectId === projectId) && v.foundQty === expected.foundQty && v.condition === expected.condition && v.note === expected.note;

/** Keep an earlier site's draft readable without letting its photo attest to a new assignment. */
function PendingCheckIn({ a, checkId }: { a: AssetDetail; checkId: string }) {
  const refresh = useRefresh(a);
  const qc = useQueryClient();
  const v = a.verifications.find((x) => x.id === checkId)!;
  const [refused, setRefused] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const stale = refused || staleCheck(a, v);
  const record = useMutation({
    mutationFn: () => api(`/api/asset-verifications/${checkId}/record`, { method: 'POST', body: {} }),
    onError: error => {
      if (assignmentRefused(error)) { setRefused(true); void refresh(); }
      else if (uncertainResponse(error)) setUncertain(true);
    },
    onSuccess: async () => { await refresh(); toast.success('Check-in recorded'); },
  });
  const check = useMutation({
    networkMode: 'always',
    mutationFn: () => api<AssetDetail>(`/api/assets/${a.id}`),
    onError: error => { retainReadError(qc, a.id, error); if (assignmentRefused(error)) setRefused(true); setUncertain(true); },
    onSuccess: fresh => {
      if (fresh.id !== a.id) { setUncertain(true); return; }
      qc.setQueryData(key(a.id), fresh);
      const saved = fresh.verifications.find(candidate => candidate.id === checkId && candidate.createdBy === v.createdBy);
      if (!saved || !sameObservation(saved, v, v.projectId ?? a.projectId)) { setUncertain(true); return; }
      if (saved.status === 'posted') { setUncertain(false); toast.success('Check-in recorded'); }
      else if (saved.status === 'draft') {
        setRefused(staleCheck(fresh, saved)); setUncertain(false); record.reset();
      } else setUncertain(true);
    },
  });
  const discard = useMutation({ mutationFn: () => api(`/api/asset-verifications/${checkId}/discard`, { method: 'POST', body: {} }), onSuccess: refresh });
  return (
    <Callout tone={stale || uncertain ? 'warning' : 'info'} icon={ScanEye} className="mb-5"
      title={stale ? 'Check-in belongs to an earlier site assignment' : uncertain ? 'Check-in status not confirmed' : 'Your check-in is not recorded yet'}
      action={<div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" disabled={record.isPending || check.isPending} loading={discard.isPending} onClick={() => discard.mutate()}>Discard draft</Button>
        {!stale && !uncertain && <Button size="sm" disabled={discard.isPending} loading={record.isPending} onClick={() => record.mutate()}>Record check-in</Button>}
        {!stale && uncertain && <Button variant="secondary" size="sm" loading={check.isPending} disabled={discard.isPending} onClick={() => check.mutate()}>Check status</Button>}
      </div>}
    >
      <p>Found {v.foundQty}, {ASSET_CONDITION_LABEL[v.condition].toLowerCase()}. {v.attachments.length ? 'Photo attached.' : 'No photo attached yet.'}</p>
      {v.note && <p className="whitespace-pre-wrap">{v.note}</p>}
      {stale && <p>Keep this observation with its original site. Review the current assignment and start a fresh check-in.</p>}
      {uncertain && !stale && <p>Check this saved check-in before recording again. This check only reads its status.</p>}
      <div className="mt-3 space-y-3">
        <AttachmentList files={v.attachments} empty="No photo yet." />
        {!stale && !uncertain && !record.isPending && !discard.isPending && <FileCapture docType="asset_verification" docId={checkId} inputId={`chk-${checkId}`} onUploaded={() => void refresh()} />}
        {!stale && !uncertain && <ErrorBanner error={record.error ?? discard.error} />}
        {(stale || uncertain) && <ErrorBanner error={discard.error} />}
      </div>
    </Callout>
  );
}

function CheckInDialog({ a, onClose }: { a: AssetDetail; onClose: () => void }) {
  const refresh = useRefresh(a);
  const qc = useQueryClient();
  const observerId = useMe().data!.id;
  const [opened] = useState(() => ({ ...a }));
  const latest = useRef(a);
  latest.current = a;
  const changed = (current: AssetDetail) => current.id !== opened.id || current.projectId !== opened.projectId ||
    (opened.transferId != null && current.transferId !== opened.transferId);
  const [refused, setRefused] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const knownDraft = useRef<string | null>(null);
  const uploadedCount = useRef(0);
  const [uploaded, setUploaded] = useState(0);
  const [creationUncertain, setCreationUncertain] = useState(false);
  const [checked, setChecked] = useState<'draft' | 'unknown' | null>(null);
  const stale = refused || changed(a);
  const [found, setFound] = useState(String(a.qty));
  const [condition, setCondition] = useState<'active' | 'under_repair' | 'damaged'>(a.condition === 'written_off' ? 'active' : a.condition);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [geo, setGeo] = useState<{ lat: number; lng: number; accuracyM: number } | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'asking' | 'denied'>('idle');
  const [tried, setTried] = useState(false);
  const foundN = Number(found);
  const bad = !/^\d{1,6}$/.test(found) || foundN > opened.qty;

  const locate = () => {
    if (!navigator.geolocation) return setGeoState('denied');
    setGeoState('asking');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const point = measuredPosition(p.coords);
        if (!point) return setGeoState('denied');
        setGeo({ ...point, accuracyM: Math.round(point.accuracyM) });
        setGeoState('idle');
      },
      () => setGeoState('denied'),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  const expected = () => ({ foundQty: foundN, condition, note: note.trim() || null });
  const ensureAssignment = () => {
    if (changed(latest.current)) throw new ApiError(409, 'ASSET_CHECK_IN_STALE', 'Asset site assignment changed.');
  };
  const save = useMutation({
    mutationFn: async (resume: boolean) => {
      ensureAssignment();
      let id = knownDraft.current;
      if (resume) {
        if (!id || checked !== 'draft' || stale) throw new ApiError(409, 'CHECK_IN_SAVED', 'Check the saved draft before continuing.');
        setChecked(null);
      } else {
        if (id || creationUncertain) throw new ApiError(409, 'CHECK_IN_SAVED', 'Review the existing check-in before continuing.');
        const v = await api<{ id: string }>(`/api/assets/${opened.id}/verifications`, { method: 'POST', body: {
          ...expected(), ...(geo ?? {}), expectedProjectId: opened.projectId,
          ...(opened.transferId != null ? { expectedTransferId: opened.transferId } : {}),
        } });
        id = v.id;
        knownDraft.current = id;
        setDraftId(id);
      }
      for (const f of photos.slice(uploadedCount.current)) {
        ensureAssignment();
        await uploadAttachment('asset_verification', id, f);
        uploadedCount.current += 1;
        setUploaded(uploadedCount.current);
      }
      ensureAssignment();
      await api(`/api/asset-verifications/${id}/record`, { method: 'POST', body: {} });
    },
    onError: error => {
      setChecked(null);
      if (assignmentRefused(error)) { setRefused(true); void refresh(); }
      else if (!knownDraft.current && uncertainResponse(error)) setCreationUncertain(true);
    },
    onSuccess: async () => { await refresh(); toast.success('Check-in recorded'); onClose(); },
  });
  const check = useMutation({
    networkMode: 'always',
    mutationFn: () => api<AssetDetail>(`/api/assets/${opened.id}`),
    onError: error => { retainReadError(qc, opened.id, error); if (assignmentRefused(error)) setRefused(true); setChecked('unknown'); },
    onSuccess: async fresh => {
      if (fresh.id !== opened.id) { setChecked('unknown'); return; }
      qc.setQueryData(key(opened.id), fresh);
      if (!draftId) { setChecked('unknown'); return; }
      const saved = fresh.verifications.find(v => v.id === draftId && v.createdBy === observerId);
      if (!saved || !sameObservation(saved, expected(), opened.projectId)) { setChecked('unknown'); return; }
      if (staleCheck(fresh, saved) || changed(fresh)) { setRefused(true); setChecked('unknown'); return; }
      // A failed upload response can still have committed. Only a matching attachment
      // prefix proves which selected photos remain to be sent on this same draft.
      const attached = saved.attachments;
      if (!matchesSelectedFiles(attached, photos, uploadedCount.current)) { setChecked('unknown'); return; }
      uploadedCount.current = attached.length;
      setUploaded(attached.length);
      if (saved.status === 'posted' && attached.length === photos.length) { toast.success('Check-in recorded'); onClose(); }
      else if (saved.status === 'draft') setChecked('draft');
      else setChecked('unknown');
    },
  });

  const close = () => {
    if (knownDraft.current || creationUncertain || save.isPending) void refresh();
    onClose();
  };

  return (
    <Dialog
      title={`Check in ${opened.tag}`}
      description={`${opened.name} at ${opened.projectCode}, with ${opened.custodianName}`}
      icon={ScanEye}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
          <Button
            loading={save.isPending}
            disabled={stale || !!draftId || creationUncertain || check.isPending}
            onClick={() => {
              setTried(true);
              if (!stale && !knownDraft.current && !creationUncertain && !bad && photos.length > 0) save.mutate(false);
            }}
          >
            Record check-in
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {stale && <Callout tone="warning" title="Check-in belongs to an earlier site assignment">
          This observation stays with {opened.projectCode}. Close and review the current site before starting a fresh check-in.
        </Callout>}
        {!stale && (draftId || creationUncertain) && <Callout tone="warning" title={draftId && checked === 'draft' ? 'Check-in saved as draft' : 'Check-in status not confirmed'}
          action={<div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={check.isPending} disabled={save.isPending} onClick={() => check.mutate()}>Check status</Button>
            {draftId && checked === 'draft' && <Button loading={save.isPending} disabled={check.isPending} onClick={() => save.mutate(true)}>Finish saved check-in</Button>}
          </div>}>
          {checked === 'draft' ? 'Draft confirmed. Your note and photos are kept. Finish this saved check-in when ready.' : checked === 'unknown' ? 'Could not confirm this check-in. Check again before continuing.' : draftId ? 'Check the saved check-in before continuing. Your observation and photos are kept.' : 'Close and review the asset’s saved check-ins before starting another observation.'}
        </Callout>}
        {(draftId || creationUncertain) && photos.length > uploaded && <p className="text-sm text-amber-800">
          {photos.length - uploaded} {photos.length - uploaded === 1 ? 'photo is' : 'photos are'} still on this device. Keep this dialog open to send {photos.length - uploaded === 1 ? 'it' : 'them'}.
        </p>}
        <fieldset disabled={stale || !!draftId || creationUncertain || save.isPending} className="space-y-4">
        <div>
          <span className="mb-1.5 block text-sm font-medium text-slate-700" aria-hidden="true">
            How many did you see?
          </span>
          <QtyStepper label="Pieces seen" value={found} onChange={setFound} unit={`of ${opened.qty}`} invalid={tried && bad} />
          {foundN < opened.qty && !bad && <p className="mt-1.5 text-label font-medium text-amber-800">{opened.qty - foundN} not found: say where they are, or raise a write-off.</p>}
        </div>
        <Field label="Condition">
          <Select value={condition} onChange={(e) => setCondition(e.target.value as typeof condition)}>
            <option value="active">Working</option>
            <option value="under_repair">Under repair</option>
            <option value="damaged">Damaged</option>
          </Select>
        </Field>
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" icon={MapPin} loading={geoState === 'asking'} onClick={locate}>
            {geo ? 'Location added' : 'Add my location'}
          </Button>
          <span className="text-label text-slate-500">{geo ? `${geo.lat.toFixed(4)}, ${geo.lng.toFixed(4)} (±${geo.accuracyM} m)` : geoState === 'denied' ? 'Location not available' : 'Optional, from the phone'}</span>
        </div>
        <PhotoPicker files={photos} onChange={setPhotos} uploaded={uploaded} required invalid={tried && photos.length === 0} />
        </fieldset>
        {!stale && !draftId && !creationUncertain && <ErrorBanner error={save.error} />}
      </div>
    </Dialog>
  );
}

function CustodianFields({
  projectId,
  type,
  setType,
  userId,
  setUserId,
  contractorId,
  setContractorId,
}: {
  projectId: string;
  type: CustodianType;
  setType: (t: CustodianType) => void;
  userId: string;
  setUserId: (v: string) => void;
  contractorId: string;
  setContractorId: (v: string) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Held by">
        <Select value={type} onChange={(e) => setType(e.target.value as CustodianType)}>
          <option value="user">Our staff</option>
          <option value="contractor">A contractor</option>
        </Select>
      </Field>
      <Field label={type === 'user' ? 'Person' : 'Contractor'}>
        {type === 'user' ? <PersonSelect projectId={projectId} value={userId} onChange={setUserId} /> : <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Choose the contractor" />}
      </Field>
    </div>
  );
}

function useCustodian(a: AssetDetail) {
  const [type, setType] = useState<CustodianType>(a.custodianType);
  const [userId, setUserId] = useState(a.custodianUserId ?? '');
  const [contractorId, setContractorId] = useState(a.custodianContractorId ?? '');
  const ready = type === 'user' ? !!userId : !!contractorId;
  const body = { custodianType: type, custodianUserId: type === 'user' ? userId : null, custodianContractorId: type === 'contractor' ? contractorId : null };
  return { type, setType, userId, setUserId, contractorId, setContractorId, ready, body };
}

function ActionDialog({ title, icon, onClose, onSave, pending, error, ready, confirm, children }: { title: string; icon: LucideIcon; onClose: () => void; onSave: () => void; pending: boolean; error: unknown; ready: boolean; confirm: string; children: React.ReactNode }) {
  return (
    <Dialog
      title={title}
      icon={icon}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button disabled={!ready} loading={pending} onClick={onSave}>
            {confirm}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {children}
        <ErrorBanner error={error} />
      </div>
    </Dialog>
  );
}

interface Site {
  id: string;
  code: string;
  name: string;
}

function MoveDialog({ a, onClose, privacy }: { a: AssetDetail; onClose: () => void; privacy: AssetActionPrivacy }) {
  const refresh = useRefresh(a);
  const guard=useAssetActionReview(a,'transfer',privacy);
  const base=guard.opened;
  const sites = useQuery({ queryKey: ['site', 'sites'], queryFn: () => api<Site[]>('/api/site/sites') });
  const [toProjectId, setTo] = useState('');
  const [date, setDate] = useState(todayIst());
  const minDate = assetDateMinimum(base.acquiredOn, base.events, 'transfer');
  const dateError = assetDateError(date, minDate);
  const [note, setNote] = useState('');
  const c = useCustodian(a);
  const save = useMutation({
    mutationFn: async () => api(`/api/assets/${a.id}/transfer`, { method: 'POST', headers:await guard.before(), body: { toProjectId, date, note: note.trim() || null, ...c.body } }),
    onError:guard.failed,
    onSettled:()=>{guard.busy.current=false;},
    onSuccess: async () => {
      await refresh();
      toast.success(`${a.tag} moved`);
      onClose();
    },
  });
  return (
    <ActionDialog title={`Move ${a.tag} to another site`} icon={ArrowLeftRight} onClose={onClose} onSave={() => {if(guard.busy.current||guard.blocked)return;guard.busy.current=true;save.mutate();}} pending={save.isPending||guard.checking} error={null} ready={!guard.blocked && !dateError && !!toProjectId && toProjectId!==base.projectId && c.ready} confirm="Move">
      {guard.feedback}
      {!guard.hidden && <fieldset disabled={save.isPending||guard.checking} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="To site">
          <Select value={toProjectId} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose the site</option>
            {(sites.data ?? [])
              .filter((p) => p.id !== base.projectId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Date" error={dateError}>
          <Input type="date" aria-invalid={!!dateError} min={minDate} value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <CustodianFields projectId={toProjectId} {...c} />
      <Field label="Note (optional)">
        <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      </fieldset>}
    </ActionDialog>
  );
}

function CustodyDialog({ a, onClose, privacy }: { a: AssetDetail; onClose: () => void; privacy: AssetActionPrivacy }) {
  const refresh = useRefresh(a);
  const guard=useAssetActionReview(a,'custody',privacy);
  const base=guard.opened;
  const [date, setDate] = useState(todayIst());
  const minDate = assetDateMinimum(base.acquiredOn, base.events, 'custody');
  const dateError = assetDateError(date, minDate);
  const [note, setNote] = useState('');
  const c = useCustodian(a);
  const save = useMutation({
    mutationFn: async () => api(`/api/assets/${a.id}/custody`, { method: 'POST', headers:await guard.before(), body: { date, note: note.trim() || null, ...c.body } }),
    onError:guard.failed,
    onSettled:()=>{guard.busy.current=false;},
    onSuccess: async () => {
      await refresh();
      toast.success('Holder changed');
      onClose();
    },
  });
  return (
    <ActionDialog title={`Hand ${a.tag} to someone else`} icon={UserRoundCog} onClose={onClose} onSave={() => {if(guard.busy.current||guard.blocked)return;guard.busy.current=true;save.mutate();}} pending={save.isPending||guard.checking} error={null} ready={!guard.blocked && !dateError && c.ready && !(c.body.custodianType===base.custodianType && c.body.custodianUserId===base.custodianUserId && c.body.custodianContractorId===base.custodianContractorId)} confirm="Save">
      {guard.feedback}
      {!guard.hidden && <fieldset disabled={save.isPending||guard.checking} className="space-y-4">
      <CustodianFields projectId={base.projectId} {...c} />
      <Field label="Date" error={dateError}>
        <Input type="date" aria-invalid={!!dateError} min={minDate} value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Note (optional)">
        <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      </fieldset>}
    </ActionDialog>
  );
}

function ConditionDialog({ a, onClose, privacy }: { a: AssetDetail; onClose: () => void; privacy: AssetActionPrivacy }) {
  const refresh = useRefresh(a);
  const guard=useAssetActionReview(a,'condition',privacy);
  const base=guard.opened;
  const [condition, setCondition] = useState<'active' | 'under_repair' | 'damaged'>(a.condition === 'active' ? 'under_repair' : 'active');
  const [date, setDate] = useState(todayIst());
  const minDate = assetDateMinimum(base.acquiredOn, base.events, 'condition');
  const dateError = assetDateError(date, minDate);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: async () => api(`/api/assets/${a.id}/condition`, { method: 'POST', headers:await guard.before(), body: { condition, date, note: note.trim() } }),
    onError:guard.failed,
    onSettled:()=>{guard.busy.current=false;},
    onSuccess: async () => {
      await refresh();
      toast.success('Condition updated');
      onClose();
    },
  });
  return (
    <ActionDialog title={`Condition of ${a.tag}`} icon={Settings2} onClose={onClose} onSave={() => {if(guard.busy.current||guard.blocked)return;guard.busy.current=true;save.mutate();}} pending={save.isPending||guard.checking} error={null} ready={!guard.blocked && !dateError && !!note.trim() && condition !== base.condition} confirm="Save">
      {guard.feedback}
      {!guard.hidden && <fieldset disabled={save.isPending||guard.checking} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Now">
          <Select value={condition} onChange={(e) => setCondition(e.target.value as typeof condition)}>
            <option value="active">Working</option>
            <option value="under_repair">Sent for repair</option>
            <option value="damaged">Damaged</option>
          </Select>
        </Field>
        <Field label="Date" error={dateError}>
          <Input type="date" aria-invalid={!!dateError} min={minDate} value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label="What happened">
        <Textarea rows={2} maxLength={300} value={note} placeholder="e.g. Motor burnt; sent to Sharma Electricals" onChange={(e) => setNote(e.target.value)} />
      </Field>
      </fieldset>}
    </ActionDialog>
  );
}

function WriteoffDialog({ a, onClose }: { a: AssetDetail; onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [opened] = useState(() => ({ ...a }));
  const latest = useRef(a); latest.current = a;
  const changed = (current: AssetDetail) => current.id !== opened.id || current.projectId !== opened.projectId ||
    (opened.transferId != null && current.transferId !== opened.transferId);
  const [refused, setRefused] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const knownId = useRef<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [checked, setChecked] = useState<'draft' | 'unknown' | null>(null);
  const reporter = useMe().data!.id;
  const [qty, setQty] = useState(String(opened.qty));
  const [reason, setReason] = useState<WriteoffReason>('lost');
  const [date, setDate] = useState(todayIst());
  const minDate = assetDateMinimum(opened.acquiredOn, opened.events, 'writeoff');
  const dateError = assetDateError(date, minDate);
  const [note, setNote] = useState('');
  const [contractorId, setContractorId] = useState(opened.custodianType === 'contractor' ? (opened.custodianContractorId ?? '') : '');
  const [photos, setPhotos] = useState<File[]>([]);
  const stale = refused || changed(a);
  const n = Number(qty);
  const ok = !dateError && !stale && !savedId && !uncertain && /^\d{1,6}$/.test(qty) && n >= 1 && n <= opened.qty && !!note.trim();
  const ensureAssignment = () => {
    if (changed(latest.current)) throw new ApiError(409, 'ASSET_WRITEOFF_STALE', 'Asset site assignment changed.');
  };
  const assignmentError = (error: unknown) => {
    if (error instanceof ApiError && ['ASSET_WRITEOFF_STALE', 'PROJECT_FORBIDDEN'].includes(error.code)) {
      setRefused(true);
      void qc.invalidateQueries({ queryKey: key(opened.id) });
      return true;
    }
    return false;
  };
  const showReport = async (w: WriteoffDetail) => {
    qc.setQueryData(docKey('asset_writeoff', w.id), w);
    await Promise.all([qc.invalidateQueries({ queryKey: key(opened.id) }), qc.invalidateQueries({ queryKey: listKey('asset_writeoff') }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
    toast.success('Write-off sent for approval');
    void navigate({ to: '/assets/write-offs/$id', params: { id: w.id } });
  };
  const check = useMutation({
    networkMode: 'always',
    mutationFn: (id: string) => api<WriteoffDetail>(`/api/asset-writeoffs/${id}`),
    onMutate: () => setChecked(null),
    onError: error => { if (!assignmentError(error)) setChecked('unknown'); },
    onSuccess: async w => {
      if (w.id !== savedId || w.assetId !== opened.id || w.createdBy !== reporter || w.projectId !== opened.projectId ||
          w.qty !== n || w.reason !== reason || w.writeoffDate !== date || w.note !== note.trim() || w.contractorId !== (contractorId || null)) {
        setChecked('unknown');
        return;
      }
      if (w.stale || changed(latest.current)) { setRefused(true); return; }
      if (!Array.isArray(w.attachments) || !matchesSelectedFiles(w.attachments, photos, uploaded)) {
        setChecked('unknown');
        return;
      }
      setUploaded(w.attachments.length);
      if (w.status === 'submitted' && w.attachments.length === photos.length) await showReport(w);
      else if (w.status === 'draft' && w.stale === false) setChecked('draft');
      else setChecked('unknown');
    },
  });
  const save = useMutation({
    mutationFn: async (resume: boolean) => {
      ensureAssignment();
      let id = knownId.current;
      if (resume) {
        if (!id || stale || checked !== 'draft') throw new ApiError(409, 'WRITEOFF_SAVED', 'Check the saved write-off first.');
        setChecked(null);
      } else {
        if (id || uncertain) throw new ApiError(409, 'WRITEOFF_SAVED', 'Review the saved write-off before continuing.');
        const w = await api<WriteoffDetail>('/api/asset-writeoffs', { method: 'POST', body: {
          assetId: opened.id, expectedProjectId: opened.projectId, ...(opened.transferId != null ? { expectedTransferId: opened.transferId } : {}),
          writeoffDate: date, qty: n, reason, note: note.trim(), contractorId: contractorId || null,
        } });
        id = w.id;
        knownId.current = id;
        setSavedId(id);
      }
      for (const f of photos.slice(uploaded)) {
        ensureAssignment();
        await uploadAttachment('asset_writeoff', id, f);
        setUploaded(count => count + 1);
      }
      ensureAssignment();
      return api<WriteoffDetail>(`/api/asset-writeoffs/${id}/submit`, { method: 'POST', body: {} });
    },
    onError: error => {
      setChecked(null);
      if (!assignmentError(error) && !knownId.current && uncertainResponse(error)) setUncertain(true);
    },
    onSuccess: showReport,
  });
  const close = () => {
    if (knownId.current || uncertain) { void qc.invalidateQueries({ queryKey: key(opened.id) }); void qc.invalidateQueries({ queryKey: listKey('asset_writeoff') }); }
    onClose();
  };
  return (
    <ActionDialog title={`Write off ${opened.tag}`} icon={ArchiveX} onClose={close} onSave={() => { if (ok && !knownId.current) save.mutate(false); }} pending={save.isPending} error={stale || savedId || uncertain ? null : save.error} ready={ok} confirm="Send for approval">
      {stale && <Callout tone="warning" title="Write-off belongs to an earlier site assignment">Your note and photos are kept with this observation. Review the current site before starting a fresh write-off.</Callout>}
      {(savedId || uncertain) && !save.isPending && <Callout tone="warning" title={stale ? 'Original write-off' : checked === 'draft' ? 'Draft confirmed' : 'Write-off status not confirmed'}
        action={savedId && !stale && (checked === 'draft'
          ? <Button disabled={check.isPending || !!dateError} onClick={() => save.mutate(true)}>Finish saved write-off</Button>
          : <Button variant="secondary" loading={check.isPending} onClick={() => check.mutate(savedId)}>Check status</Button>)}>
        {checked === 'unknown' && <p>Could not match the saved write-off. Review it before continuing.</p>}
        {savedId ? <Link to="/assets/write-offs/$id" params={{ id: savedId }} className="font-medium text-blue-700 underline">Open saved write-off</Link>
          : <p>Close and review the asset’s saved write-offs before creating another.</p>}
      </Callout>}
      {photos.length > uploaded && savedId && !save.isPending && <p className="text-sm text-amber-800">
        {photos.length - uploaded} {photos.length - uploaded === 1 ? 'photo is' : 'photos are'} still in this form. Leaving now will clear unsent photos.
      </p>}
      <Callout tone="warning">An owner or manager approves it. {opened.capitalised && opened.costInBooks ? 'Its book cost is then charged to 5640 Loss on Assets Written Off.' : 'Its cost was expensed, so nothing more is posted.'}</Callout>
      <fieldset disabled={stale || !!savedId || uncertain || save.isPending} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reason"><Select value={reason} onChange={e => setReason(e.target.value as WriteoffReason)}>
            {WRITEOFF_REASONS.map(r => <option key={r} value={r}>{WRITEOFF_REASON_LABEL[r]}</option>)}
          </Select></Field>
          <Field label={`Pieces (of ${opened.qty})`}><Input inputMode="numeric" value={qty} onChange={e => setQty(e.target.value)} /></Field>
          <Field label="Date" error={dateError}><Input type="date" aria-invalid={!!dateError} min={minDate} value={date} max={todayIst()} onChange={e => setDate(e.target.value)} /></Field>
          <Field label="Recover from contractor (optional)"><ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Nobody" /></Field>
        </div>
        <Field label="What happened"><Textarea rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></Field>
        <PhotoPicker files={photos} onChange={setPhotos} uploaded={uploaded} hint="A photo of the damage, or the police complaint for a theft (optional)" />
      </fieldset>
    </ActionDialog>
  );
}
