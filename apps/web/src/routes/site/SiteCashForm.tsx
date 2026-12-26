import { ERROR_MESSAGES, formatINR, SITE_CASH_PAID_FROM, SITE_CASH_PAID_FROM_LABEL, type SiteCashKind, type SiteCashPaidFrom } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError, isQueued, sendOrQueue } from '../../api';
import { useMe } from '../../auth';
import { uploadAttachment } from '../../components/Attachments';
import { useRequestId } from '../../components/useRequestId';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Button, Card, cn, Field, formatDateShort, Input, PageHeader, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst, type Attachment, type DocCreator, type HistoryStep } from '../../workflow';
import { PhotoPicker, SiteSelect } from './parts';

/** Pass 8, 3.7: site cash, as the API returns it. */
export interface SiteCashEntry extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  date: string;
  kind: SiteCashKind;
  accountId: string | null;
  headCode: string | null;
  headName: string | null;
  labourPartyId: string | null;
  labourName: string | null;
  amountPaise: number;
  note: string | null;
  /** Pass 12, 3.8: what a spend bought (all optional). */
  itemId?: string | null;
  itemName?: string | null;
  itemUom?: string | null;
  itemQty?: string | null;
  trade?: string | null;
  /** Pass 13, 1.2: paid from the site's cash, or from the supervisor's own UPI with its UTR. */
  paidFrom?: SiteCashPaidFrom;
  upiRef?: string | null;
  repaidByVoucherId?: string | null;
  status: 'draft' | 'submitted' | 'verified' | 'posted' | 'cancelled';
  journalEntryId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  photoCount: number;
}
export interface SiteCashDetail extends SiteCashEntry, DocCreator {
  attachments: Attachment[];
  history: HistoryStep[];
  /** Office only (review M-5): the day's site cash like this entry. */
  cashDay?: { totalPaise: number; entries: number };
}
export interface SiteCashSite {
  project: { id: string; code: string; name: string };
  cashHeldPaise: number;
  /** Pass 11, 3.7: how far the cash falls below zero once the entries waiting are approved (0 when it does not). */
  cashShortPaise?: number;
  /** Pass 11, 3.7: whether the site has ever been given cash. */
  floatGiven?: boolean;
  /** Office only (I-1): cash on 1160 that names no site, and the 1160 ledger to move it with. */
  unassignedPaise?: number;
  siteCashAccountId?: string;
  heads: Array<{ id: string; code: string; name: string }>;
  entries: SiteCashEntry[];
  /** Pass 13, 1.2: whether a spend may be paid from the supervisor's own UPI. */
  ownUpiAllowed?: boolean;
}

export const SITE_CASH_PATH: string = '/site-cash';
/** Under ['docs', 'site_cash'], so every workflow step refreshes the site's list and cash held. */
export const siteCashKey = (projectId: string) => ['docs', 'site_cash', 'site', projectId] as const;
/** The key the workflow actions refresh after a step (['doc', type, id]). */
export const siteCashDocKey = (id: string) => ['doc', 'site_cash', id] as const;

/** ₹3,300 (whole rupees without paise). */
export const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

export function useSiteCash(projectId: string) {
  return useQuery({ queryKey: siteCashKey(projectId), queryFn: () => api<SiteCashSite>(`/api/projects/${projectId}/site-cash`), enabled: !!projectId });
}

/** Codes the form explains next to its own fields, so the banner stays quiet for them. */
const EXPLAINED = ['PHOTO_REQUIRED', 'SITE_CASH_HEAD', 'SITE_CASH_LABOURER', 'UPI_REF_REQUIRED'] as const;

const KINDS: Array<{ id: SiteCashKind; label: string; sub: string }> = [
  { id: 'spend', label: 'Spend', sub: 'Diesel, tea, fares, small hardware' },
  { id: 'kharchi', label: 'Kharchi', sub: 'Cash given to a labourer' },
];

/** /site-cash/new: a spend (head, amount, photo of the bill) or kharchi (labourer, amount), sent for approval. */
export function NewSiteCashPage({ projectId: initialProject }: { projectId?: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(initialProject ?? '');
  const [kind, setKind] = useState<SiteCashKind>('spend');
  const [date, setDate] = useState(todayIst());
  const [accountId, setAccountId] = useState('');
  const [labourPartyId, setLabourPartyId] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  // Pass 12, 3.8: what the spend bought, against the job; it is not taken into stock.
  const [itemId, setItemId] = useState('');
  const [itemQty, setItemQty] = useState('');
  const [trade, setTrade] = useState('');
  // Pass 13, 1.2: a spend paid from the supervisor's own UPI, with its UTR and a screenshot.
  const [paidFrom, setPaidFrom] = useState<SiteCashPaidFrom>('site_cash');
  const [upiRef, setUpiRef] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  // What is already on the server, so a retry neither saves the entry nor uploads a photo twice.
  const saved = useRef<{ id: string; uploaded: number } | null>(null);
  const [uploaded, setUploaded] = useState(0);
  const site = useSiteCash(projectId);
  const labour = useQuery({ queryKey: ['parties', 'labour'], queryFn: () => api<Array<{ id: string; name: string; active: boolean }>>('/api/parties?type=labour') });
  const itemList = useQuery({ queryKey: ['items', 'site-cash'], queryFn: () => api<Array<{ id: string; name: string; uom: string; active: boolean }>>('/api/items'), enabled: kind === 'spend' });
  const jobTrades = useQuery({
    queryKey: ['site-cash', 'trades', projectId],
    queryFn: () => api<{ trades: Array<{ trade: string; label: string }> }>(`/api/stock/issue-trades?projectId=${projectId}`),
    enabled: kind === 'spend' && !!projectId,
    retry: false,
  });
  const trades = jobTrades.data?.trades ?? [];
  const boughtItem = (itemList.data ?? []).find((i) => i.id === itemId);
  const ownUpi = kind === 'spend' && paidFrom === 'own_upi' && site.data?.ownUpiAllowed !== false;

  const errors = {
    projectId: !projectId ? 'Choose the site' : undefined,
    accountId: kind === 'spend' && !accountId ? 'Choose what it was for' : undefined,
    labourPartyId: kind === 'kharchi' && !labourPartyId ? 'Choose the labourer' : undefined,
    amount: !amount || amount <= 0 ? 'Enter the amount' : undefined,
    photos: kind === 'spend' && photos.length === 0 ? 'photo' : undefined,
    itemId: kind === 'spend' && !itemId && itemQty.trim() ? 'Choose the item bought, or clear the quantity' : undefined,
    itemQty: kind === 'spend' && itemId && !(/^\d{1,11}(\.\d{1,3})?$/.test(itemQty.trim()) && Number(itemQty) > 0) ? 'Enter the quantity bought' : undefined,
    upiRef: ownUpi && !upiRef.trim() ? ERROR_MESSAGES.UPI_REF_REQUIRED : undefined,
  };
  const valid = Object.values(errors).every((e) => !e);
  // Pass 11, 3.7: the site's cash after the entries waiting and this one, below zero.
  // Pass 13, 1.2: a spend from the supervisor's own UPI takes nothing from the site's cash.
  const waitingPaise = (site.data?.entries ?? []).filter((e) => e.paidFrom !== 'own_upi' && (e.status === 'draft' || e.status === 'submitted' || e.status === 'verified')).reduce((t, e) => t + e.amountPaise, 0);
  const shortAfter = site.data && !ownUpi && !saved.current && amount && amount > 0 ? Math.max(0, waitingPaise + amount - site.data.cashHeldPaise) : 0;
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);

  // Pass 13, 1.1: one request id for the entry meant, and one per photo, so a save sent again from the
  // phone's outbox makes one entry with each photo once.
  const me = useMe().data;
  const [queued, setQueued] = useState(false);
  const fields = {
    projectId,
    date,
    kind,
    amountPaise: amount!,
    ...(kind === 'spend' ? { accountId } : { labourPartyId }),
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(kind === 'spend' && itemId ? { itemId, itemQty: itemQty.trim() } : {}),
    ...(kind === 'spend' && trade && trades.some((t) => t.trade === trade) ? { trade } : {}),
    ...(ownUpi ? { paidFrom: 'own_upi' as const, upiRef: upiRef.trim() } : {}),
  };
  const requestId = useRequestId(fields);
  const photoKeys = useRef(new WeakMap<File, string>());
  const keyOf = (f: File) => {
    const k = photoKeys.current.get(f) ?? crypto.randomUUID();
    photoKeys.current.set(f, k);
    return k;
  };
  const clear = () => {
    saved.current = null;
    setUploaded(0);
    setAmount(null);
    setNote('');
    setItemId('');
    setItemQty('');
    setTrade('');
    setUpiRef('');
    setPhotos([]);
    setTried(false);
  };

  const send = useMutation({
    // Pass 13, 1.1: run with no signal too, so the save reaches the outbox instead of waiting paused.
    networkMode: 'always',
    onMutate: () => setQueued(false),
    mutationFn: async () => {
      const body = { ...fields, requestId };
      const code = site.data?.project.code ?? 'site';
      const draft = {
        userId: me?.id ?? '',
        kind: 'site_cash' as const,
        label: `${kind === 'spend' ? (ownUpi ? 'Own UPI spend' : 'Spend') : 'Kharchi'} ${rupees(amount!)}, ${code}, ${formatDateShort(date)}`,
        summary: [`Site: ${code}`, `Date: ${date}`, `${kind === 'spend' ? 'Spend' : 'Kharchi'}: ${rupees(amount!)}`, ...(note.trim() ? [`Note: ${note.trim()}`] : [])],
        createPath: '/api/site-cash',
        body,
        docType: 'site_cash' as const,
        files: photos.map((f) => ({ blob: f, name: f.name, type: f.type, requestId: keyOf(f) })),
        submitPath: '/api/site-cash/:id/submit',
        openPath: '/site-cash/:id',
      };
      return sendOrQueue(draft, async () => {
        if (!saved.current) {
          const e = await api<SiteCashEntry>('/api/site-cash', { method: 'POST', body });
          saved.current = { id: e.id, uploaded: 0 };
        }
        const s = saved.current;
        for (const f of photos.slice(s.uploaded)) {
          await uploadAttachment('site_cash', s.id, f, keyOf(f));
          s.uploaded++;
          setUploaded(s.uploaded);
        }
        return api<SiteCashEntry>(`/api/site-cash/${s.id}/submit`, { method: 'POST', body: {} });
      });
    },
    onSuccess: async (e) => {
      if (isQueued(e)) {
        clear();
        setQueued(true);
        return;
      }
      setQueued(false);
      await qc.invalidateQueries({ queryKey: siteCashKey(projectId) });
      toast.success(kind === 'spend' ? 'Spend sent for approval.' : 'Kharchi sent for approval.');
      void navigate({ to: '/site-cash/$id', params: { id: e.id } });
    },
  });
  const serverSays = (c: string) => (send.error instanceof ApiError && send.error.code === c ? send.error.message : undefined);
  // Once saved, the entry's kind, site and figures stay as sent; open the saved entry to change it.
  const locked = !!saved.current;

  return (
    <div className="pb-24 md:pb-0">
      <PageHeader
        eyebrow={<BackLink to={SITE_CASH_PATH}>Site cash</BackLink>}
        title="Pay from site cash"
        description="Record what you paid from the site's cash today. The office checks it before it reaches the books."
      />
      <Card bodyClassName="space-y-5 p-4 md:p-5">
        <fieldset disabled={locked} className="space-y-5">
          <legend className="sr-only">What was paid</legend>
          <div role="radiogroup" aria-label="Kind" className="grid grid-cols-2 gap-2">
            {KINDS.map((k) => (
              <label
                key={k.id}
                className={cn(
                  'flex min-h-16 cursor-pointer flex-col justify-center rounded-lg border px-3 py-2 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15',
                  kind === k.id ? 'border-blue-500 bg-blue-50/60' : 'border-slate-200 bg-white',
                )}
              >
                <input type="radio" name="site-cash-kind" value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} className="sr-only" />
                <span className="text-sm font-semibold text-slate-900">{k.label}</span>
                <span className="text-label text-slate-500" aria-hidden="true">
                  {k.sub}
                </span>
              </label>
            ))}
          </div>
          <Field label="Site" error={show('projectId')}>
            <SiteSelect value={projectId} onChange={setProjectId} />
          </Field>
          {site.data && (
            <p className="-mt-2 text-sm font-medium text-slate-700 tabular-nums">{`Cash at site: ${rupees(site.data.cashHeldPaise)}`}</p>
          )}
          {/* Pass 11, 3.7: the entry still saves; the supervisor and the office are told the site is short. */}
          {shortAfter > 0 && (
            <p role="status" className="-mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {ERROR_MESSAGES.SITE_CASH_SHORT(rupees(shortAfter))}
            </p>
          )}
          {kind === 'spend' && site.data?.ownUpiAllowed && (
            <div role="radiogroup" aria-label="Paid from" className="grid grid-cols-2 gap-2">
              {SITE_CASH_PAID_FROM.map((p) => (
                <label
                  key={p}
                  className={cn(
                    'flex min-h-11 cursor-pointer items-center justify-center rounded-lg border px-3 py-2 text-sm font-medium has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15',
                    paidFrom === p ? 'border-blue-500 bg-blue-50/60 text-blue-900' : 'border-slate-200 bg-white text-slate-700',
                  )}
                >
                  <input type="radio" name="site-cash-paid-from" value={p} checked={paidFrom === p} onChange={() => setPaidFrom(p)} className="sr-only" />
                  {SITE_CASH_PAID_FROM_LABEL[p]}
                </label>
              ))}
            </div>
          )}
          {ownUpi && (
            <Field label="UPI reference (UTR)" hint="The office pays you back. Site cash is not used." error={show('upiRef') ?? serverSays('UPI_REF_REQUIRED')}>
              <Input inputMode="numeric" maxLength={40} value={upiRef} onChange={(e) => setUpiRef(e.target.value)} />
            </Field>
          )}
          {kind === 'spend' ? (
            <Field label="What for" error={show('accountId') ?? serverSays('SITE_CASH_HEAD')}>
              <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Choose the head</option>
                {(site.data?.heads ?? []).map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Labourer" error={show('labourPartyId') ?? serverSays('SITE_CASH_LABOURER')}>
              <Select value={labourPartyId} onChange={(e) => setLabourPartyId(e.target.value)}>
                <option value="">Choose from the labour list</option>
                {(labour.data ?? [])
                  .filter((p) => p.active)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount" error={show('amount')}>
              <MoneyInput value={amount} onChange={setAmount} invalid={!!show('amount')} inputMode="decimal" />
            </Field>
            <Field label="Date">
              <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
          {kind === 'spend' && (
            <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-medium text-slate-700">What was bought (optional)</legend>
              <p className="text-label text-slate-500">Counted on the job by trade. Bought in cash, not in stock.</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Item" error={show('itemId')}>
                  <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
                    <option value="">No item</option>
                    {(itemList.data ?? []).filter((i) => i.active || i.id === itemId).map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={`Quantity${boughtItem ? ` (${boughtItem.uom})` : ''}`} error={show('itemQty')}>
                  <Input inputMode="decimal" value={itemQty} onChange={(e) => setItemQty(e.target.value)} />
                </Field>
              </div>
              {trades.length > 0 && (
                <Field label="For which trade?">
                  <Select value={trade} onChange={(e) => setTrade(e.target.value)}>
                    <option value="">Not assigned</option>
                    {trades.map((t) => (
                      <option key={t.trade} value={t.trade}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </fieldset>
          )}
          <Field label="Note (optional)">
            <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'spend' ? 'Diesel for the mixer' : 'Saturday kharchi'} />
          </Field>
        </fieldset>
        {kind === 'spend' && (
          <div>
            <p className="mb-1.5 text-sm font-medium text-slate-700">{ownUpi ? 'Screenshot of the UPI payment' : 'Photo of the bill or slip'}</p>
            {/* The server's own refusal (PHOTO_REQUIRED) is said here once, not again in the banner. */}
            <PhotoPicker files={photos} onChange={setPhotos} uploaded={uploaded} required invalid={!!show('photos') && !serverSays('PHOTO_REQUIRED')} />
            {serverSays('PHOTO_REQUIRED') && (
              <p role="alert" className="recovery mt-2 text-label font-medium text-red-700">
                {serverSays('PHOTO_REQUIRED')}
              </p>
            )}
          </div>
        )}
        <ErrorBanner error={send.error} shownBelow={EXPLAINED} />
        {queued && !send.error && (
          <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
            {ERROR_MESSAGES.OUTBOX_SAVED}
          </p>
        )}
      </Card>
      <StickyBar>
        <Button
          icon={Send}
          className="w-full md:w-auto"
          loading={send.isPending}
          onClick={() => {
            setTried(true);
            if (valid) send.mutate();
          }}
        >
          Send for approval
        </Button>
      </StickyBar>
    </div>
  );
}
