import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { ME_KEY, meQuery, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Checkbox, Drawer, Field, Input, Select, toast } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { useItems } from './parts';
import { VENDOR_ITEMS_KEY, vendorKey, VENDORS_KEY, type VendorItem, type VendorProfile } from './types';

const fields = ['ratePaise', 'gstBps', 'preferredRank', 'validFrom', 'active'] as const;
type Key = typeof fields[number];
type Terms = Pick<VendorItem, Key>;
const labels: Record<Key, string> = { ratePaise: 'Rate', gstBps: 'GST', preferredRank: 'Preference', validFrom: 'Valid from', active: 'In use' };
const terms = (r: Terms): Terms => Object.fromEntries(fields.map(key => [key, r[key]])) as Terms;
const sameTerms = (a: Terms, b: Terms) => fields.every(key => a[key] === b[key]);
const changed = (base: Terms, local: Terms): Partial<Terms> => Object.fromEntries(fields.filter(key => base[key] !== local[key]).map(key => [key, local[key]]));
const validRevision = (r: VendorItem | undefined) => !!r?.updatedAt && Number.isFinite(Date.parse(r.updatedAt));
const denied = (e: unknown) => e instanceof ApiError && [401, 403, 404].includes(e.status);
const operatorChanged = () => new ApiError(409, 'VENDOR_RATE_OPERATOR_CHANGED', 'Return to the account that opened this rate and check the saved rate.');

/** Negotiated supplier terms remain local until a deliberate conditional save. */
export function VendorRateDrawer({ vendor, row, concealed = false, onAuthorized, onClose }: {
  vendor: VendorProfile; row?: VendorItem; concealed?: boolean; onAuthorized?: (profile: VendorProfile) => void; onClose: () => void;
}) {
  const qc = useQueryClient(), identity = useMe(), items = useItems(), settings = useSettings();
  const [opening] = useState(() => ({ actor: identity.data!.id, vendor: vendor.id, item: row?.itemId, rate: row?.id }));
  const eligible = (actor?: SessionUser) => !!actor && actor.id === opening.actor && actor.active && can(actor.role, 'purchase.manage');
  const [base, setBase] = useState(row);
  const [local, setLocal] = useState<Terms>(() => row ? terms(row) : { ratePaise: 0, gstBps: 1800, preferredRank: 1, validFrom: todayIst(), active: true });
  const [itemId, setItemId] = useState(row?.itemId ?? '');
  const [tried, setTried] = useState(false), [needsCheck, setNeedsCheck] = useState(!!row && !validRevision(row));
  const [privateDraft, setPrivateDraft] = useState(false);
  const [review, setReview] = useState<VendorItem | null>(null), [keep, setKeep] = useState<Set<Key>>(new Set());
  const busy = useRef(false), mounted = useRef(true), epoch = useRef(0), wasEligible = useRef(true);
  const profile = useQuery({ queryKey: vendorKey(vendor.id), queryFn: () => api<VendorProfile>('/api/vendors/' + vendor.id), enabled: false });
  const validActor = eligible(identity.data);
  if (wasEligible.current !== validActor) { if (!validActor) epoch.current++; wasEligible.current = validActor; }
  const hidden = concealed || privateDraft || !validActor;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (!validActor) { setPrivateDraft(true); setNeedsCheck(true); setReview(null); } }, [validActor]);
  const current = (profile.data ?? vendor).items.find(r => r.id === base?.id);
  const backgroundChanged = !!base && (!current || current.updatedAt !== base.updatedAt || !sameTerms(current, base));
  const blocked = hidden || needsCheck || !!review || backgroundChanged || !!profile.error || profile.isFetching || !!identity.error;
  const dirty = base ? changed(base, local) : local;
  const same = (value: number) => mounted.current && epoch.current === value && eligible(qc.getQueryData<SessionUser>(ME_KEY));
  const confirm = async (value: number) => {
    const fresh = await qc.fetchQuery({ ...meQuery, staleTime: 0 });
    if (!same(value) || !eligible(fresh)) throw operatorChanged();
  };
  const failed = (error: unknown) => {
    if (!mounted.current) return;
    setNeedsCheck(true);
    if (denied(error) || error instanceof ApiError && error.code === 'VENDOR_RATE_OPERATOR_CHANGED') { setPrivateDraft(true); setReview(null); }
  };
  const verify = (r: VendorItem | undefined): r is VendorItem => !!r && r.vendorId === opening.vendor && r.itemId === (opening.item ?? itemId)
    && (!opening.rate || r.id === opening.rate) && validRevision(r);
  const publish = (fresh: VendorItem) => qc.setQueryData<VendorProfile>(vendorKey(vendor.id), previous => previous
    ? { ...previous, items: [...previous.items.filter(r => r.id !== fresh.id), fresh] } : previous);
  const check = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async () => {
      const version = epoch.current;
      await confirm(version);
      const freshProfile = await api<VendorProfile>('/api/vendors/' + opening.vendor);
      if (freshProfile.id !== opening.vendor) throw new ApiError(409, 'VENDOR_RATE_IDENTITY', 'The supplier could not be confirmed. Your entries are kept.');
      if (!base && !itemId) {
        await confirm(version);
        return { fresh: null, version, freshProfile };
      }
      const rows = await api<VendorItem[]>('/api/vendor-items?' + new URLSearchParams({ vendorId: opening.vendor, itemId: opening.item ?? itemId }));
      // A dropped create may have stopped before insertion. Absence is
      // actionable only for a new mapping, never for an edit of a known rate.
      if (!base && Array.isArray(rows) && !rows.length && !freshProfile.items.some(row => row.itemId === itemId)) {
        await confirm(version);
        return { fresh: null, version, freshProfile };
      }
      const fresh = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
      if (!verify(fresh)) throw new ApiError(409, 'VENDOR_RATE_IDENTITY', 'The saved supplier rate could not be confirmed. Your entries are kept.');
      await confirm(version);
      return { fresh, version, freshProfile: { ...freshProfile, items: [...freshProfile.items.filter(r => r.id !== fresh.id), fresh] } };
    },
    onSuccess: ({ fresh, version, freshProfile }) => {
      if (!same(version)) return;
      onAuthorized?.(freshProfile);
      setPrivateDraft(false);
      save.reset();
      if (!fresh) {
        setNeedsCheck(false);
        setReview(null);
        return;
      }
      publish(fresh);
      if (base && sameTerms(base, fresh)) { setBase(fresh); setNeedsCheck(false); setReview(null); }
      else { setReview(fresh); setKeep(new Set()); setNeedsCheck(true); }
    },
    onError: failed,
    onSettled: () => { busy.current = false; },
  });
  const save = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (request: { patch: Partial<Terms>; version: number }) => {
      await confirm(request.version);
      const observed = qc.getQueryState<VendorProfile>(vendorKey(opening.vendor));
      const savedRow = observed?.data?.items.find(r => r.id === base?.id);
      if (base && (!validRevision(base) || !savedRow || savedRow.updatedAt !== base.updatedAt || !sameTerms(savedRow, base)
        || observed?.error || observed?.isInvalidated || observed?.fetchStatus !== 'idle')) {
        throw new ApiError(409, 'VENDOR_RATE_CHANGED', 'The saved supplier rate changed. Check it before saving.');
      }
      const body = { ...request.patch, expectedOperatorId: opening.actor };
      const response = await api<VendorItem>(base ? '/api/vendor-items/' + base.id : '/api/vendor-items', {
        method: base ? 'PATCH' : 'POST', ...(base ? { headers: { 'if-match': JSON.stringify(base.updatedAt) } } : {}),
        body: base ? body : { ...body, vendorId: opening.vendor, itemId },
      });
      await confirm(request.version);
      if (response.vendorId !== opening.vendor || response.itemId !== (opening.item ?? itemId) || base && response.id !== base.id || !response.updatedAt) {
        throw new ApiError(409, 'VENDOR_RATE_IDENTITY', 'The saved supplier rate could not be confirmed. Check it before continuing.');
      }
      return { response, version: request.version };
    },
    onSuccess: async ({ version }) => {
      if (!same(version)) return;
      await Promise.all([vendorKey(vendor.id), VENDOR_ITEMS_KEY, ['items'], VENDORS_KEY].map(queryKey => qc.invalidateQueries({ queryKey })));
      if (!same(version)) return;
      toast.success(base ? 'Rate updated' : 'Rate added'); onClose();
    },
    onError: failed,
    onSettled: () => { busy.current = false; },
  });
  const working = check.isPending || save.isPending;
  const item = (items.data ?? []).find(i => i.id === itemId);
  const errs = {
    item: !base && !itemId ? 'Choose an item' : undefined,
    rate: !Number.isInteger(local.ratePaise) || local.ratePaise <= 0 ? 'Enter the rate per unit, before GST' : undefined,
    rank: !Number.isInteger(local.preferredRank) || local.preferredRank < 1 || local.preferredRank > 99 ? 'A number from 1 to 99' : undefined,
    date: !/^\d{4}-\d{2}-\d{2}$/.test(local.validFrom) ? 'Choose a date' : undefined,
  };
  const formId = useId();
  const display = (value: Terms, key: Key) => key === 'ratePaise' ? formatINR(value.ratePaise) : key === 'gstBps' ? bpsLabel(value.gstBps)
    : key === 'active' ? value.active ? 'In use' : 'Not in use' : String(value[key]);
  const checkSaved = () => { if (!busy.current && !working) { busy.current = true; check.mutate(); } };
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); setTried(true);
    if (busy.current || blocked || working || Object.values(errs).some(Boolean) || !Object.keys(dirty).length) return;
    busy.current = true; save.mutate({ patch: dirty, version: epoch.current });
  };
  return <Drawer title={hidden ? 'Supplier rate review' : base ? `Rate for ${base.itemName}` : 'Add item rate'} description={hidden ? undefined : vendor.name} onClose={onClose}
    footer={<>
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
      {(blocked || check.error || save.error) && <Button variant="secondary" loading={check.isPending} disabled={save.isPending} onClick={checkSaved}>Check saved rate</Button>}
      {!hidden && !review && <Button type="submit" form={formId} disabled={blocked || working || !Object.keys(dirty).length} loading={save.isPending}>{base ? 'Save rate' : 'Add rate'}</Button>}
    </>}>
    <ErrorBanner error={check.error || save.error} />
    {hidden ? <Callout tone="warning" title="Rate account needs review">Your entries are kept privately. Return to the account that opened this rate and check the saved rate.</Callout>
      : <>
        {(blocked || save.error) && !review && <Callout tone="warning">Your entries are kept. Check the current supplier rate before continuing.</Callout>}
        {review && <section role="region" aria-label="Compare supplier rate" className="space-y-3 [overflow-wrap:anywhere]">
          <Callout title="Saved supplier rate changed">Compare the current saved terms with your entries. Choose which changes to keep. You can review them again before saving.</Callout>
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th className="p-2 text-left">Field</th><th className="p-2 text-left">Current saved</th><th className="p-2 text-left">Your entry</th></tr></thead>
            <tbody>{fields.map(key => <tr key={key} className="border-t border-slate-200"><th scope="row" className="whitespace-nowrap px-1 py-2 text-left sm:px-2">{labels[key]}</th><td className="whitespace-nowrap px-1 py-2 sm:px-2">{display(review, key)}</td><td className="space-y-1 px-1 py-2 sm:px-2">{display(local, key)}
              {Object.hasOwn(dirty, key) && local[key] !== review[key] ? <Checkbox label={'Keep my change to ' + labels[key]} checked={keep.has(key)} onChange={e => setKeep(current => { const next = new Set(current); if (e.target.checked) next.add(key); else next.delete(key); return next; })} /> : <p className="text-xs text-slate-500">Unchanged locally</p>}
            </td></tr>)}</tbody></table></div>
          <Button variant="secondary" disabled={working} onClick={() => {
            const next = terms(review);
            for (const key of keep) Object.assign(next, { [key]: local[key] });
            setBase(review); setLocal(next); setReview(null); setNeedsCheck(false); save.reset(); check.reset();
          }}>Continue with reviewed changes</Button>
        </section>}
        <form id={formId} onSubmit={submit} noValidate className="mt-4 grid gap-4 sm:grid-cols-2">
          <fieldset disabled={working || !!review || !base && needsCheck} className="contents">
            {!base && <Field label="Item" error={tried ? errs.item : undefined}><Select value={itemId} onChange={e => {
              setItemId(e.target.value); const chosen = (items.data ?? []).find(i => i.id === e.target.value);
              if (chosen) setLocal(current => ({ ...current, gstBps: chosen.gstBps }));
            }}><option value="">Choose an item</option>{(items.data ?? []).filter(i => i.active && !vendor.items.some(r => r.itemId === i.id)).map(i => <option key={i.id} value={i.id}>{i.name} ({i.uom})</option>)}</Select></Field>}
            <Field label={`Rate per ${base?.uom ?? item?.uom ?? 'unit'}`} hint="Before GST" error={tried ? errs.rate : undefined}><MoneyInput aria-label={`Rate per ${base?.uom ?? item?.uom ?? 'unit'}`} value={local.ratePaise || null} onChange={value => setLocal(current => ({ ...current, ratePaise: value ?? 0 }))} /></Field>
            <Field label="GST rate"><Select value={String(local.gstBps)} onChange={e => setLocal(current => ({ ...current, gstBps: Number(e.target.value) }))}>{docSettings(settings.data).gstRates.map(rate => <option key={rate} value={String(rate)}>{bpsLabel(rate)}</option>)}</Select></Field>
            <Field label="Preference" hint="1 = the vendor to pick first" error={tried ? errs.rank : undefined}><Input inputMode="numeric" value={local.preferredRank || ''} onChange={e => setLocal(current => ({ ...current, preferredRank: Number(e.target.value) }))} /></Field>
            <Field label="Valid from" error={tried ? errs.date : undefined}><Input type="date" value={local.validFrom} onChange={e => setLocal(current => ({ ...current, validFrom: e.target.value }))} /></Field>
            {base && <div className="sm:col-span-2"><Checkbox label="In use" aria-label="In use" description="Turn off to stop offering this rate on new orders." checked={local.active} onChange={e => setLocal(current => ({ ...current, active: e.target.checked }))} /></div>}
          </fieldset>
        </form>
      </>}
  </Drawer>;
}
