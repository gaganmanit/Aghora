import { measuredPosition } from '../../geolocation';
import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Camera,
  CircleCheck,
  CircleX,
  Clock3,
  Contact,
  ExternalLink,
  FileBadge,
  Landmark,
  LocateFixed,
  MapPin,
  Package,
  Pencil,
  Phone,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  BackLink,
  Button,
  Callout,
  Card,
  Checkbox,
  DataTable,
  DetailList,
  DocPageSkeleton,
  Drawer,
  Field,
  formatDate,
  IconButton,
  Input,
  PageHeader,
  SegmentedTabs,
  Select,
  Textarea,
  toast,
  type Column,
} from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { todayIst } from '../../workflow';
import { PartyForm } from '../masters/PartyForm';
import type { Party } from '../masters/types';
import { useItems, VerificationBadge } from './parts';
import { CATEGORY_LABEL, VENDOR_ITEMS_KEY, vendorKey, VENDORS_KEY, VENDORS_PATH, type VendorItem, type VendorProfile, type VendorVisit } from './types';

export const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;

/** A vendor's purchase profile: facts, verification visits with photos and location, and agreed rates. */
export function VendorDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: vendorKey(id), queryFn: () => api<VendorProfile>(`/api/vendors/${id}`) });
  const me = useMe().data;
  if (q.error && !q.data) return <DocLoadError error={q.error} backTo={VENDORS_PATH} backLabel="All vendors" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <VendorView key={q.data.id} v={q.data} />;
}

function VendorView({ v }: { v: VendorProfile }) {
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const [visiting, setVisiting] = useState<VendorProfile | null>(null);
  const [rate, setRate] = useState<VendorItem | 'new' | null>(null);
  const mayVerify = can(me.role, 'vendors.verify');
  const mayEdit = can(me.role, 'masters.write');
  const mayRates = can(me.role, 'purchase.manage');
  const visit = v.verification;
  const drafts = v.verifications.filter(x => x.status === 'draft');
  const past = v.verifications.filter((x) => x.status === 'posted' && x.id !== visit?.id);

  const columns: Column<VendorItem>[] = [
    {
      header: 'Item',
      cell: (r) => (
        <Link to="/items/$id" params={{ id: r.itemId }} className="group block min-w-44">
          <span className="font-medium text-slate-900 group-hover:text-blue-700 group-hover:underline">{r.itemName}</span>
          <span className="mt-0.5 block text-label text-slate-500">
            {r.itemCode} · {CATEGORY_LABEL[r.category]}
          </span>
        </Link>
      ),
    },
    { header: 'Rate', numeric: true, cell: (r) => <span className="font-medium text-slate-900">{formatINR(r.ratePaise)}</span> },
    { header: 'Per', cell: (r) => <span className="text-slate-600">{r.uom}</span>, width: '1px' },
    { header: 'GST', numeric: true, cell: (r) => bpsLabel(r.gstBps) },
    {
      header: 'Preference',
      hideOnSmall: true,
      cell: (r) =>
        r.preferredRank === 1 ? (
          <span className="inline-flex items-center gap-1 text-label font-medium text-emerald-700">
            <CircleCheck className="size-3.5" aria-hidden="true" /> Preferred
          </span>
        ) : (
          <span className="text-label text-slate-500">Choice {r.preferredRank}</span>
        ),
    },
    { header: 'Valid from', hideOnSmall: true, cell: (r) => <span className="whitespace-nowrap text-slate-600 tabular-nums">{formatDate(r.validFrom)}</span> },
    ...(mayRates
      ? [
          {
            header: 'Edit',
            srOnlyHeader: true,
            width: '1px',
            cell: (r: VendorItem) => <IconButton icon={Pencil} size="sm" label={`Edit rate for ${r.itemName}`} onClick={() => setRate(r)} />,
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={VENDORS_PATH}>All vendors</BackLink>}
        title={v.name}
        badge={<VerificationBadge status={v.verificationStatus} />}
        meta={
          <>
            {v.tradeName && <span className="font-medium text-slate-700">{v.tradeName}</span>}
            {v.tradeName && <span aria-hidden="true">·</span>}
            <span className="font-mono text-[13px]">{v.gstin ?? 'Unregistered'}</span>
            {!v.active && (
              <>
                <span aria-hidden="true">·</span>
                <span>Inactive</span>
              </>
            )}
          </>
        }
        actions={
          <>
            {mayEdit && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit details
              </Button>
            )}
            {mayVerify && (
              <Button icon={ShieldCheck} onClick={() => setVisiting(v)}>
                Record visit
              </Button>
            )}
          </>
        }
      />

      {v.verificationStatus !== 'verified' && (
        <Callout tone={v.verificationStatus === 'rejected' ? 'danger' : 'warning'} className="-mt-2 mb-5" title={v.verificationStatus === 'rejected' ? 'Vendor rejected at the last visit' : 'Not verified yet'}>
          <p>
            Purchase orders to this vendor cannot be approved until an owner or manager visits the shop or yard and records it with a photo and the
            phone&rsquo;s location.
          </p>
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'GSTIN', icon: FileBadge, value: v.gstin ?? <span className="text-slate-400">Unregistered</span>, sub: v.stateCode ? stateLabel(v.stateCode) : 'State not set' },
                { label: 'PAN', icon: Contact, value: v.pan ?? <span className="text-slate-400">Not given</span> },
                { label: 'Phone', icon: Phone, value: v.phone ? <a href={`tel:${v.phone}`} className="hover:text-blue-700 hover:underline">{v.phone}</a> : <span className="text-slate-400">Not given</span> },
                {
                  label: 'Bank',
                  icon: Landmark,
                  value: v.bank ? maskedBankAccount(v.bank.accountNo) : <span className="text-slate-400">Not given</span>,
                  sub: v.bank ? [v.bank.ifsc, v.bank.bankName].filter(Boolean).join(' · ') : undefined,
                },
                { label: 'Credit', icon: Clock3, value: v.creditDays != null ? `${v.creditDays} days` : <span className="text-slate-400">Not set</span> },
                {
                  label: 'Open orders',
                  icon: ShoppingCart,
                  value: v.orders.openValuePaise ? formatINR(v.orders.openValuePaise) : <span className="text-slate-400">None</span>,
                  sub: `${v.orders.issued} issued in all`,
                },
                { label: 'Shop / yard address', icon: MapPin, value: v.address ? <span className="font-normal whitespace-pre-wrap text-slate-700">{v.address}</span> : <span className="text-slate-400">Not given</span>, wide: true },
              ]}
            />
          </Card>

          <Card
            flush
            title={<span id="rates-h">Agreed rates</span>}
            description={`${v.items.length} ${v.items.length === 1 ? 'item' : 'items'} · prefilled on purchase orders`}
            aria-labelledby="rates-h"
            actions={
              mayRates && (
                <Button size="sm" variant="secondary" icon={Plus} onClick={() => setRate('new')}>
                  Add item rate
                </Button>
              )
            }
          >
            <DataTable
              bare
              label="Agreed rates"
              columns={columns}
              rows={v.items}
              rowKey={(r) => r.id}
              empty={{ icon: Package, title: 'No rates yet', description: 'Add the items this vendor supplies, with the agreed rate.' }}
            />
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card title={<span id="visit-h">Site verification</span>} aria-labelledby="visit-h" bodyClassName="space-y-4 p-4 md:p-5">
            {visit ? <VisitSummary visit={visit} /> : <p className="text-sm text-slate-500">No one has visited this vendor yet.</p>}
            {drafts.length > 0 && <details>
              <summary className="cursor-pointer text-sm font-medium">Visits awaiting review ({drafts.length})</summary>
              <div className="mt-3 space-y-4">{drafts.map(draft => <div key={draft.id} className="space-y-2 rounded-lg border border-slate-200 p-3"><VisitSummary visit={draft} /></div>)}</div>
            </details>}
          </Card>
          {past.length > 0 && (
            <Card title="Earlier visits" bodyClassName="divide-y divide-slate-100 p-0">
              {past.map((x) => (
                <div key={x.id} className="flex items-start gap-3 px-4 py-3 md:px-5">
                  {x.outcome === 'verified' ? <CircleCheck className="mt-0.5 size-4 text-emerald-600" aria-hidden="true" /> : <CircleX className="mt-0.5 size-4 text-red-600" aria-hidden="true" />}
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-slate-900">
                      {x.outcome === 'verified' ? 'Verified' : 'Rejected'} by {x.createdByName}
                    </p>
                    <p className="text-label text-slate-500 tabular-nums">{formatDate((x.recordedAt ?? x.createdAt).slice(0, 10))}</p>
                    {x.note && <p className="mt-1 text-slate-600">{x.note}</p>}
                  </div>
                </div>
              ))}
            </Card>
          )}
        </div>
      </div>

      {editing && (
        <Drawer title={`Edit ${v.name}`} onClose={() => setEditing(false)}>
          <PartyForm type="vendor" party={{ ...v, type: 'vendor', trade: null, dailyRatePaise: null, profitShareBps: null } as Party} onDone={() => setEditing(false)} />
        </Drawer>
      )}
      {visiting && <VisitDrawer vendor={visiting} onClose={() => setVisiting(null)} />}
      {rate && <RateDrawer vendor={v} row={rate === 'new' ? undefined : rate} onClose={() => setRate(null)} />}
    </div>
  );
}

function VisitSummary({ visit }: { visit: VendorVisit }) {
  const ok = visit.outcome === 'verified';
  return (
    <>
      <div className="flex items-start gap-3">
        <span className={ok ? 'flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600' : 'flex size-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600'}>
          {ok ? <ShieldCheck className="size-5" aria-hidden="true" /> : <CircleX className="size-5" aria-hidden="true" />}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">
            {visit.status === 'draft' ? 'Draft visit' : ok ? 'Verified' : 'Rejected'} by {visit.createdByName}
          </p>
          <p className="text-label text-slate-500 tabular-nums">
            {formatDate((visit.recordedAt ?? visit.createdAt).slice(0, 10))}
            {visit.createdByRole ? ` · ${visit.createdByRole}` : ''}
          </p>
        </div>
      </div>
      {visit.note && <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{visit.note}</p>}
      <AttachmentList files={visit.attachments} empty="No photo from this visit." />
      {visit.lat != null && visit.lng != null && (
        <a
          href={mapUrl(visit.lat, visit.lng)}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-sm transition-colors hover:border-blue-300 hover:bg-blue-50/40"
        >
          <MapPin className="size-4 shrink-0 text-blue-600" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-slate-900">Open location in Maps</span>
            <span className="block truncate text-label text-slate-500 tabular-nums">
              {visit.lat.toFixed(5)}, {visit.lng.toFixed(5)}
              {visit.accuracyM != null ? ` · within ${Math.round(visit.accuracyM)} m` : ''}
            </span>
          </span>
          <ExternalLink className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
        </a>
      )}
    </>
  );
}

type Fix = { lat: number; lng: number; accuracyM: number };

/**
 * Records a visit to the vendor's shop or yard from a phone: the outcome, photos from the
 * camera, the phone's location and a note. Verified needs a photo and the location;
 * rejected needs a reason. Creates the visit, uploads the photos, then records it.
 */
function VisitDrawer({ vendor, onClose }: { vendor: VendorProfile; onClose: () => void }) {
  const qc = useQueryClient();
  const [basis, setBasis] = useState(vendor);
  const [attempt, setAttempt] = useState<{ id?: string; stage: 'create' | 'upload' | 'record' } | null>(null);
  const [earlier, setEarlier] = useState<{ photos: File[]; note: string; fix: Fix | null; outcome: 'verified' | 'rejected'; name: string }[]>([]);
  const alive = useRef(true);
  const locationRequest = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [outcome, setOutcome] = useState<'verified' | 'rejected'>('verified');
  const [photos, setPhotos] = useState<File[]>([]);
  const [fix, setFix] = useState<Fix | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const inputId = useId();
  const previews = usePreviews(photos);
  const earlierPhotos = useMemo(() => earlier.flatMap(entry => entry.photos), [earlier]);
  const earlierPreviews = usePreviews(earlierPhotos);

  const locate = () => {
    if (!('geolocation' in navigator)) return setGeoError('This browser cannot share its location.');
    setLocating(true);
    setGeoError(null);
    const request = ++locationRequest.current;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        if (!alive.current || request !== locationRequest.current) return;
        setLocating(false);
        const point = measuredPosition(p.coords);
        if (!point) return setGeoError('Could not get the location. Try again in the open.');
        setFix(point);
      },
      (e) => {
        if (!alive.current || request !== locationRequest.current) return;
        setLocating(false);
        setGeoError(e.code === e.PERMISSION_DENIED ? 'Location is blocked. Allow it for this site in the browser settings.' : 'Could not get the location. Try again in the open.');
      },
      { enableHighAccuracy: true, timeout: 20_000 },
    );
  };

  const review = useMutation({
    networkMode: 'always',
    mutationFn: () => api<VendorProfile>(`/api/vendors/${vendor.id}`),
    onSuccess: profile => qc.setQueryData(vendorKey(vendor.id), profile),
  });
  const save = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      setAttempt({ stage: 'create' });
      const created = await api<{ id: string }>(`/api/vendors/${vendor.id}/verifications`, {
        method: 'POST',
        body: { outcome, note: note.trim() || null, ...(fix ?? {}), expectedVerificationRevision: basis.verificationRevision },
      });
      setAttempt({ id: created.id, stage: 'upload' });
      for (const f of photos) await uploadAttachment('vendor_verification', created.id, f);
      setAttempt({ id: created.id, stage: 'record' });
      return api<VendorProfile>(`/api/vendor-verifications/${created.id}/record`, { method: 'POST', body: {} });
    },
    onSuccess: async profile => {
      qc.setQueryData(vendorKey(vendor.id), profile);
      await Promise.all([qc.invalidateQueries({ queryKey: VENDORS_KEY }), qc.invalidateQueries({ queryKey: VENDOR_ITEMS_KEY }), qc.invalidateQueries({ queryKey: ['parties'] })]);
      if (!alive.current) return;
      toast.success(outcome === 'verified' ? `${basis.name} verified` : `${basis.name} rejected`);
      onClose();
    },
  });
  const stale = save.error instanceof ApiError && save.error.code === 'VENDOR_VERIFICATION_STALE';
  const uncertain = !!save.error && (stale || attempt?.stage !== 'create' || !(save.error instanceof ApiError) || save.error.status >= 500 || save.error.status === 408);
  const recorded = !!attempt?.id && review.data?.verifications.some(visit => visit.id === attempt.id && visit.status === 'posted');
  const startFresh = () => {
    if (!review.data || review.isPending || save.isPending || recorded) return;
    setEarlier(entries => [...entries, { photos, note, fix, outcome, name: basis.name }]);
    setBasis(review.data);
    setOutcome('verified');
    setPhotos([]);
    setFix(null);
    locationRequest.current++;
    setLocating(false);
    setGeoError(null);
    setNote('');
    setTried(false);
    setAttempt(null);
    save.reset();
    review.reset();
  };

  const photoMissing = outcome === 'verified' && photos.length === 0;
  const fixMissing = outcome === 'verified' && !fix;
  const noteMissing = outcome === 'rejected' && !note.trim();
  const submit = () => {
    setTried(true);
    if (save.isPending || uncertain || photoMissing || fixMissing || noteMissing) return;
    save.mutate();
  };

  return (
    <Drawer
      title="Record a visit"
      description={`${basis.name}${basis.address ? ` · ${basis.address.split('\n')[0]}` : ''}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {!uncertain && <Button variant={outcome === 'rejected' ? 'danger' : 'primary'} loading={save.isPending} onClick={submit}>
            {save.isPending ? 'Saving…' : outcome === 'verified' ? 'Mark verified' : 'Mark rejected'}
          </Button>}
        </>
      }
    >
      <div className="space-y-6">
        <div className="space-y-2 rounded-lg border border-slate-200 p-3">
          <p className="text-sm font-semibold">Details at visit start</p>
          <p className="text-sm">{basis.gstin ?? 'Unregistered'}</p>
          <VisitBank bank={basis.bank} />
        </div>
        {!uncertain && <ErrorBanner error={save.error} />}
        {uncertain && <Callout role="alert" tone="warning" title={recorded ? 'Visit recorded' : stale ? 'Vendor details changed' : 'Visit needs review'}
          action={!recorded && <Button variant="secondary" loading={review.isPending} onClick={() => review.mutate()}>{attempt?.stage === 'record' && !stale ? 'Check visit result' : 'Review updated vendor'}</Button>}>
          {recorded ? 'The visit is on file. Review the current vendor details before continuing.' : stale ? 'This visit was started against earlier details. Your entries and any saved draft remain available. Review the updated vendor and record a fresh visit.' : 'Your entries and any saved draft remain available. Check the vendor before starting another visit.'}
        </Callout>}
        <ErrorBanner error={review.error} />
        {review.data && <div className="space-y-2 rounded-lg border border-slate-200 p-3">
          <p className="text-sm font-semibold">{review.data.name}</p>
          <p className="text-sm">{review.data.gstin ?? 'Unregistered'}</p>
          {review.data.address && <p className="text-sm">{review.data.address}</p>}
          <VerificationBadge status={review.data.verificationStatus} />
          <VisitBank bank={review.data.bank} />
          {!recorded && <Button variant="secondary" onClick={startFresh}>Start a fresh visit</Button>}
        </div>}
        {earlier.length > 0 && <details>
          <summary className="cursor-pointer text-sm font-medium">Earlier visit entries</summary>
          <p className="mt-2 text-sm text-slate-600">These entries belong to an earlier visit. They are kept for reference.</p>
          {earlier.map((entry, index) => <div key={index} className="mt-2 space-y-1 text-sm">
            <p className="font-medium">{entry.name} · {entry.outcome === 'verified' ? 'Genuine business' : 'Reject vendor'}</p>
            <p>{entry.note || 'No note entered.'}</p>
            {entry.fix && <a href={mapUrl(entry.fix.lat, entry.fix.lng)} target="_blank" rel="noreferrer" className="font-medium underline">Earlier visit location</a>}
          </div>)}
          <ul className="mt-2 flex flex-wrap gap-2">{earlierPreviews.map((entry, index) => <li key={entry.url}><img src={entry.url} alt={`Earlier visit photo ${index + 1}`} className="size-24 rounded-lg object-cover" /></li>)}</ul>
        </details>}
        <fieldset disabled={uncertain || save.isPending} className="space-y-6">
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">What did you find?</p>
          <SegmentedTabs
            label="Outcome"
            className="w-full [&>button]:flex-1 [&>button]:justify-center"
            tabs={[
              { id: 'verified', label: 'Genuine business', icon: CircleCheck },
              { id: 'rejected', label: 'Reject vendor', icon: CircleX },
            ]}
            value={outcome}
            onChange={setOutcome}
          />
        </div>

        <section aria-labelledby={`${inputId}-p`} className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 id={`${inputId}-p`} className="text-sm font-medium text-slate-700">
              Photos of the shop or yard
            </h3>
            {outcome === 'verified' && <span className="text-label text-slate-500">At least one</span>}
          </div>
          {previews.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {previews.map((p, i) => (
                <li key={p.url} className="relative">
                  <img src={p.url} alt={`Photo ${i + 1}`} className="size-24 rounded-lg object-cover ring-1 ring-slate-200" />
                  <IconButton
                    icon={Trash2}
                    size="sm"
                    label={`Remove photo ${i + 1}`}
                    className="absolute top-1 right-1 bg-white/90 shadow-sm ring-1 ring-slate-200 backdrop-blur-sm"
                    onClick={() => setPhotos((ps) => ps.filter((_, j) => j !== i))}
                  />
                </li>
              ))}
            </ul>
          )}
          <label
            htmlFor={inputId}
            className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15"
          >
            <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
              <Camera className="size-4" aria-hidden="true" />
            </span>
            <span className="text-sm">
              <span className="block font-medium text-slate-900">{photos.length ? 'Take another photo' : 'Take a photo'}</span>
              <span className="block text-label text-slate-500">The signboard, the stock, the yard</span>
            </span>
            <input
              id={inputId}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                setPhotos((ps) => [...ps, ...files]);
              }}
            />
          </label>
          {tried && photoMissing && (
            <p role="alert" className="text-label font-medium text-red-700">
              Add a photo before marking the vendor verified.
            </p>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-medium text-slate-700">Location</h3>
          {fix ? (
            <a href={mapUrl(fix.lat, fix.lng)} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5 text-sm">
              <MapPin className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-slate-900">Location captured</span>
                <span className="block text-label text-slate-600 tabular-nums">
                  {fix.lat.toFixed(5)}, {fix.lng.toFixed(5)} · within {Math.round(fix.accuracyM)} m
                </span>
              </span>
              <ExternalLink className="size-4 text-slate-400" aria-hidden="true" />
            </a>
          ) : null}
          <Button variant="secondary" icon={LocateFixed} loading={locating} onClick={locate} className="w-full sm:w-auto">
            {fix ? 'Capture again' : "Use this phone's location"}
          </Button>
          {geoError && (
            <p role="alert" className="text-label font-medium text-red-700">
              {geoError}
            </p>
          )}
          {tried && fixMissing && !geoError && (
            <p role="alert" className="text-label font-medium text-red-700">
              Capture the location at the shop or yard.
            </p>
          )}
        </section>

        <Field label={outcome === 'rejected' ? 'Why is the vendor rejected?' : 'Note (optional)'} error={tried && noteMissing ? 'Say why the vendor is rejected' : undefined}>
          <Textarea rows={3} maxLength={500} value={note} aria-invalid={tried && noteMissing} onChange={(e) => setNote(e.target.value)} placeholder={outcome === 'rejected' ? 'e.g. No shop at the address' : 'e.g. Owner met, stock seen'} />
        </Field>
        </fieldset>
      </div>
    </Drawer>
  );
}

function maskedBankAccount(accountNo: string) {
  const account = accountNo.trim();
  return 'A/c ••••' + (account.length > 4 ? account.slice(-4) : '');
}

/** Match the masked bank details shown on the vendor profile. */
function VisitBank({ bank }: { bank: VendorProfile['bank'] }) {
  return <div className="space-y-0.5 text-sm">
    <p className="text-slate-500">Bank</p>
    <p>{bank ? maskedBankAccount(bank.accountNo) : 'Not given'}</p>
    {bank?.accountName && <p className="break-words">{bank.accountName}</p>}
    {bank && <p className="break-words text-slate-600">{[bank.ifsc, bank.bankName].filter(Boolean).join(' · ')}</p>}
  </div>;
}

function usePreviews(files: File[]) {
  const [urls, setUrls] = useState<{ url: string }[]>([]);
  useEffect(() => {
    const made = files.map((f) => ({ url: URL.createObjectURL(f) }));
    setUrls(made);
    return () => made.forEach((m) => URL.revokeObjectURL(m.url));
  }, [files]);
  return urls;
}

/** Adds or changes a vendor's rate for one item. */
function RateDrawer({ vendor, row, onClose }: { vendor: VendorProfile; row?: VendorItem; onClose: () => void }) {
  const qc = useQueryClient();
  const items = useItems();
  const settings = useSettings();
  const gstRates = docSettings(settings.data).gstRates;
  const mapped = new Set(vendor.items.map((i) => i.itemId));
  const choices = (items.data ?? []).filter((i) => i.active && !mapped.has(i.id));
  const [itemId, setItemId] = useState(row?.itemId ?? '');
  const [ratePaise, setRatePaise] = useState<number | null>(row?.ratePaise ?? null);
  const [gstBps, setGstBps] = useState(row ? String(row.gstBps) : '');
  const [rank, setRank] = useState(String(row?.preferredRank ?? 1));
  const [validFrom, setValidFrom] = useState(row?.validFrom ?? todayIst());
  const [active, setActive] = useState(row?.active ?? true);
  const [tried, setTried] = useState(false);
  const item = (items.data ?? []).find((i) => i.id === itemId);

  const errs = {
    item: !row && !itemId ? 'Choose an item' : undefined,
    rate: ratePaise == null || Number.isNaN(ratePaise) || ratePaise <= 0 ? 'Enter the rate per unit, before GST' : undefined,
    rank: !/^\d{1,2}$/.test(rank) || Number(rank) < 1 ? 'A number from 1 (preferred)' : undefined,
    date: !/^\d{4}-\d{2}-\d{2}$/.test(validFrom) ? 'Choose a date' : undefined,
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { ratePaise: ratePaise!, gstBps: Number(gstBps || item?.gstBps || 0), preferredRank: Number(rank), validFrom };
      return row
        ? api(`/api/vendor-items/${row.id}`, { method: 'PATCH', body: { ...body, active } })
        : api('/api/vendor-items', { method: 'POST', body: { ...body, vendorId: vendor.id, itemId } });
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: vendorKey(vendor.id) }), qc.invalidateQueries({ queryKey: VENDOR_ITEMS_KEY }), qc.invalidateQueries({ queryKey: ['items'] }), qc.invalidateQueries({ queryKey: VENDORS_KEY })]);
      toast.success(row ? 'Rate updated' : 'Rate added');
      onClose();
    },
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errs).some(Boolean)) return;
    save.mutate();
  };
  const formId = useId();

  return (
    <Drawer
      title={row ? `Rate for ${row.itemName}` : 'Add item rate'}
      description={vendor.name}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={save.isPending}>
            {row ? 'Save rate' : 'Add rate'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <ErrorBanner error={save.error} />
        {!row && (
          <Field label="Item" className="sm:col-span-2" error={tried ? errs.item : undefined} hint={item ? `${item.code} · per ${item.uom}` : undefined}>
            <Select
              value={itemId}
              aria-invalid={tried && !!errs.item}
              onChange={(e) => {
                setItemId(e.target.value);
                const it = (items.data ?? []).find((i) => i.id === e.target.value);
                if (it) setGstBps(String(it.gstBps));
              }}
            >
              <option value="">{items.isPending ? 'Loading items…' : 'Choose an item'}</option>
              {choices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.uom})
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={`Rate per ${row?.uom ?? item?.uom ?? 'unit'}`} hint="Before GST" error={tried ? errs.rate : undefined}>
          <MoneyInput value={ratePaise} onChange={setRatePaise} invalid={tried && !!errs.rate} />
        </Field>
        <Field label="GST rate">
          <Select value={gstBps} onChange={(e) => setGstBps(e.target.value)}>
            {!gstBps && <option value="">Item&rsquo;s rate</option>}
            {gstRates.map((r) => (
              <option key={r} value={String(r)}>
                {bpsLabel(r)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Preference" hint="1 = the vendor to pick first" error={tried ? errs.rank : undefined}>
          <Input inputMode="numeric" className="tabular-nums" value={rank} aria-invalid={tried && !!errs.rank} onChange={(e) => setRank(e.target.value)} />
        </Field>
        <Field label="Valid from" error={tried ? errs.date : undefined}>
          <Input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </Field>
        {row && (
          <div className="sm:col-span-2">
            <Checkbox label="In use" description="Turn off to stop offering this rate on new orders." checked={active} onChange={(e) => setActive(e.target.checked)} />
          </div>
        )}
      </form>
    </Drawer>
  );
}
