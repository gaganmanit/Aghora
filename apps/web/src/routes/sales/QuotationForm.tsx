import {
  amountInWords,
  bpsPct,
  DEFAULT_PAYMENT_STAGES,
  DEFAULT_QUOTE_TERMS,
  discountBps,
  extraLinePaise,
  formatINR,
  OPEN_LEAD_STAGES,
  QUOTE_TIERS,
  quotationCreateSchema,
  quotationPricing,
  sameQuotationPricing,
  sumAreas,
  tierAmounts,
  TIER_LABEL,
  TRADE_UNIT_LABEL,
  type PaymentStage,
  type QuoteTier,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, ListPlus, MapPin, Plus, ScrollText, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { QuotationPricingReview } from './QuotationPricingReview';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, cn, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea } from '../../components/ui';
import { useSettings } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { areaText, fieldErrors, livePaise, orNull } from './form';
import { TradeRatePicker } from './TradeRatePicker';
import { WorksLineMargin } from './WorksLines';
import { tierStyle, useTiers } from './parts';
import { TierNotice } from './TierNotice';
import { readPreview, rememberPreview, TierChoice } from './TierChoice';
import { fromDrafts, StagesEditor, stagesProblem, toDrafts } from './StagesEditor';
import { LEADS_KEY, quoteKey, QUOTES_KEY, SALES_ROOT, sqft, type LeadRow, type QuoteDetail, type RateTier } from './types';

const AREA_OK = /^\d{1,9}(\.\d{1,3})?$/;
let nextKey = 1;
interface FloorDraft {
  key: number;
  name: string;
  area: string;
}
interface ExtraDraft {
  key: number;
  /** Pass 11, 2b.5: from the trade rate list, with our cost then (shown to the owner and the manager). */
  tradeRateId: string | null;
  costRatePaise: number | null;
  description: string;
  qty: string;
  unit: string;
  ratePaise: number | null;
}
const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Terrace room'];

function rateHint(rate: number, list: number, discount: number, ownerApproval: boolean) {
  if (!rate) return undefined;
  if (rate === list) return 'At list rate';
  if (discount > 0) return `${bpsPct(discount)} below list${ownerApproval ? ' · owner approves' : ''}`;
  // The approval percentage rounds to basis points, including tiny reductions that round to zero.
  const difference = formatINR(Math.abs(rate - list));
  return `${difference}/sq ft ${rate > list ? 'above' : 'below'} list`;
}

/**
 * Quotation entry: the plot, built-up area floor by floor, all three tiers priced side by side
 * from the rate card (a quoted rate below list is a discount), extras common to every tier, the
 * payment schedule (must total 100%), validity and terms. Saves a draft.
 */
export function QuotationForm({ quote, leadId, onSaved, onCancel }: { quote?: QuoteDetail; leadId?: string; onSaved: (q: QuoteDetail) => void; onCancel?: () => void }) {
  const tiers = useTiers();
  const settings = useSettings();
  const leads = useQuery({ queryKey: LEADS_KEY, queryFn: () => api<LeadRow[]>('/api/leads') });
  const error = tiers.error ?? settings.error ?? leads.error;
  // A failed background refresh must not unmount the form or erase the user's work.
  if (!tiers.data || !settings.data || !leads.data) return error ? <ErrorBanner error={error} /> : <LoadingState />;
  const refreshPricing = async () => {
    const [card, tax] = await Promise.all([tiers.refetch(), settings.refetch()]);
    if (card.error || tax.error) throw card.error ?? tax.error;
  };
  return <Inner refreshPricing={refreshPricing} quote={quote} leadId={leadId} rateCard={tiers.data} settings={settings.data} leads={leads.data} onSaved={onSaved} onCancel={onCancel} />;
}

function Inner({
  refreshPricing,
  quote,
  leadId: initialLead,
  rateCard,
  settings,
  leads,
  onSaved,
  onCancel,
}: {
  refreshPricing: () => Promise<void>;
  quote?: QuoteDetail;
  leadId?: string;
  rateCard: RateTier[];
  settings: Map<string, unknown>;
  leads: LeadRow[];
  onSaved: (q: QuoteDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const current = quotationPricing((settings.get('sales.gst_bps') as number | undefined) ?? 1800, rateCard);
  // Keep the first observation with the edited fields even when another tab refreshes the cache.
  const [expectedUpdatedAt] = useState(quote?.updatedAt);
  const [pricingBasis, setPricingBasis] = useState(() => quote ? quotationPricing(quote.gstBps, quote.tiers) : current);
  const { gstBps } = pricingBasis;
  const check = useMutation({ mutationFn: refreshPricing });
  const review = !sameQuotationPricing(pricingBasis, current);
  const notice = useRef<HTMLDivElement>(null);
  const showNotice = () => {
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView?.({ block: 'start' });
  };
  const validityDays = (settings.get('sales.quote_validity_days') as number | undefined) ?? 30;
  const limit = settings.get('sales.manager_discount_limit_bps') as number | null | undefined;
  const defaultStages = (settings.get('sales.payment_stages') as PaymentStage[] | undefined) ?? DEFAULT_PAYMENT_STAGES;
  const listRate = (t: QuoteTier) => pricingBasis.tiers.find((x) => x.tier === t)!.listRatePaise;

  const candidates = leads.filter((l) => l.path === 'turnkey' && (OPEN_LEAD_STAGES.includes(l.stage) || l.id === (quote?.leadId ?? initialLead)));
  const [leadId, setLeadId] = useState(quote?.leadId ?? initialLead ?? '');
  const lead = leads.find((l) => l.id === leadId);
  const [preview, setPreview] = useState<QuoteTier>(() => (quote && readPreview(quote.id)) ?? lead?.tierInterest ?? 'smart');
  const [quoteDate, setQuoteDate] = useState(quote?.quoteDate ?? todayIst());
  const [validUntil, setValidUntil] = useState(quote?.validUntil ?? shiftDays(todayIst(), validityDays));
  const [plotArea, setPlotArea] = useState(quote?.plotAreaSqft ? String(Number(quote.plotAreaSqft)) : lead?.plotAreaSqft ? String(Number(lead.plotAreaSqft)) : '');
  const [plotDimensions, setDims] = useState(quote?.plotDimensions ?? lead?.plotDimensions ?? '');
  const [facing, setFacing] = useState(quote?.facing ?? '');
  const [siteLocation, setSite] = useState(quote?.siteLocation ?? lead?.location ?? '');
  const [floors, setFloors] = useState<FloorDraft[]>(
    quote ? quote.floors.map((f) => ({ key: nextKey++, name: f.name, area: String(Number(f.areaSqft)) })) : [{ key: nextKey++, name: 'Ground floor', area: '' }, { key: nextKey++, name: 'First floor', area: '' }],
  );
  const [rates, setRates] = useState<Record<QuoteTier, number | null>>(() => Object.fromEntries(QUOTE_TIERS.map((t) => [t, quote?.tiers.find((x) => x.tier === t)?.ratePaise ?? listRate(t)])) as Record<QuoteTier, number | null>);
  const [extras, setExtras] = useState<ExtraDraft[]>(quote ? quote.extras.map((e) => ({ key: nextKey++, tradeRateId: e.tradeRateId ?? null, costRatePaise: e.costRatePaise ?? null, description: e.description, qty: String(Number(e.qty)), unit: e.unit, ratePaise: e.ratePaise })) : []);
  const [stages, setStages] = useState(toDrafts(quote?.stages ?? defaultStages));
  const [terms, setTerms] = useState(quote?.terms ?? DEFAULT_QUOTE_TERMS);
  const [notes, setNotes] = useState(quote?.notes ?? '');
  const [tried, setTried] = useState(false);
  const [picking, setPicking] = useState(false);

  const pickLead = (id: string) => {
    setLeadId(id);
    const l = leads.find((x) => x.id === id);
    setPreview(l?.tierInterest ?? 'smart');
    if (!quote) {
      // Never send one lead's plot or address to another customer.
      setPlotArea(l?.plotAreaSqft ? String(Number(l.plotAreaSqft)) : '');
      setDims(l?.plotDimensions ?? '');
      setSite(l?.location ?? '');
      setFacing('');
    }
  };

  const goodFloors = floors.filter((f) => AREA_OK.test(areaText(f.area)) && Number(areaText(f.area)) > 0);
  const builtUp = goodFloors.length ? sumAreas(goodFloors.map((f) => areaText(f.area))) : '0';
  const goodExtras = extras.filter((e) => AREA_OK.test(areaText(e.qty)) && e.ratePaise != null && Number.isSafeInteger(e.ratePaise) && e.ratePaise > 0).map((e) => ({ qty: areaText(e.qty), ratePaise: e.ratePaise! }));
  // A rate mid-typing ("1472.") is NaN until it parses; price and discount only whole paise above zero.
  const goodRate = (t: QuoteTier) => {
    const r = rates[t];
    return r != null && Number.isSafeInteger(r) && r > 0 ? r : 0;
  };
  const priced = Object.fromEntries(QUOTE_TIERS.map((t) => [t, tierAmounts({ builtUpSqft: builtUp, ratePaise: goodRate(t), extras: goodExtras, gstBps })])) as Record<QuoteTier, ReturnType<typeof tierAmounts>>;
  const discounts = Object.fromEntries(QUOTE_TIERS.map((t) => [t, goodRate(t) ? discountBps(listRate(t), goodRate(t)) : 0])) as Record<QuoteTier, number>;
  const maxDiscount = Math.max(...Object.values(discounts));

  const body = {
    pricingBasis,
    leadId,
    quoteDate,
    validUntil,
    plotAreaSqft: plotArea.trim() ? areaText(plotArea) : null,
    plotDimensions: orNull(plotDimensions),
    facing: orNull(facing),
    siteLocation: orNull(siteLocation),
    floors: floors.map((f) => ({ name: f.name.trim(), areaSqft: areaText(f.area) })),
    tiers: QUOTE_TIERS.map((t) => ({ tier: t, ratePaise: rates[t] ?? 0 })),
    extras: extras.map((e) => ({ ...(e.tradeRateId ? { tradeRateId: e.tradeRateId } : {}), description: e.description.trim(), qty: areaText(e.qty), unit: e.unit.trim(), ratePaise: e.ratePaise ?? 0 })),
    stages: fromDrafts(stages),
    terms: orNull(terms),
    notes: orNull(notes),
  };
  const parsed = quotationCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const stageProblem = stagesProblem(stages);

  const save = useMutation({
    mutationFn: () => {
      const { leadId: _l, ...patch } = body;
      return quote ? api<QuoteDetail>(`/api/quotations/${quote.id}`, { method: 'PATCH', body: { ...patch, expectedUpdatedAt } }) : api<QuoteDetail>('/api/quotations', { method: 'POST', body });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'QUOTE_PRICING_CHANGED') check.mutate();
    },
    onSuccess: async (saved) => {
      rememberPreview(saved.id, preview);
      qc.setQueryData(quoteKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
      onSaved(saved);
    },
  });

  const conflict = save.error instanceof ApiError && save.error.code === 'QUOTE_DRAFT_CHANGED';
  const needsReview = check.isPending || check.isError || review;
  useEffect(() => {
    if (save.isError || check.isError) showNotice();
  }, [save.isError, check.isError, check.isPending]);

  const setFloor = (key: number, patch: Partial<FloorDraft>) => setFloors((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const setExtra = (key: number, patch: Partial<ExtraDraft>) => setExtras((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (needsReview || conflict) return showNotice();
        setTried(true);
        if (parsed.success && !stageProblem) save.mutate();
      }}
    >
      {!quote && <TierNotice tiers={rateCard} />}
      {(needsReview || save.isError) && (
        <div ref={notice} tabIndex={-1} className="scroll-mt-20 space-y-3 outline-none">
          {conflict && quote ? (
            <Callout role="alert" tone="warning" title="This draft changed in another tab">
              Your entries are still here. Compare them with the saved draft before continuing in the new tab.{' '}
              <a className="font-medium underline" href={'/quotations/' + quote.id} target="_blank" rel="noopener noreferrer">Open saved draft</a>
            </Callout>
          ) : check.isPending ? (
            <Callout role="status">Checking current prices and GST…</Callout>
          ) : check.isError ? (
            <Callout role="alert" tone="warning" title="Could not check current pricing"
              action={<Button variant="secondary" onClick={() => check.mutate()}>Retry pricing check</Button>}>
              Your entries are still here. Try again when connected.
            </Callout>
          ) : review ? (
            <QuotationPricingReview
              previous={pricingBasis} current={current} preview={preview} oldTotal={priced[preview].totalPaise}
              newTotal={tierAmounts({ builtUpSqft: builtUp, ratePaise: goodRate(preview), extras: goodExtras, gstBps: current.gstBps }).totalPaise}
              onApply={() => { setPricingBasis(current); save.reset(); check.reset(); }}
            />
          ) : <ErrorBanner error={save.error} />}
        </div>
      )}

      <Card title="Client and plot" description="Whose house, where it stands and how long the prices hold.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Lead" required className="sm:col-span-2" error={errors.leadId && 'Choose the lead'} hint={lead ? `${lead.leadNo} · ${lead.phone}${lead.tierInterest ? ` · likes ${TIER_LABEL[lead.tierInterest]}` : ''}` : undefined}>
            <Select value={leadId} disabled={!!quote} aria-invalid={!!errors.leadId} onChange={(e) => pickLead(e.target.value)}>
              <option value="">Choose a lead</option>
              {candidates.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} · {l.leadNo}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Quotation date" error={errors.quoteDate}>
            <Input type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />
          </Field>
          <Field label="Valid until" error={errors.validUntil}>
            <Input type="date" value={validUntil} min={quoteDate} aria-invalid={!!errors.validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
          <Field label="Site" className="sm:col-span-2" error={errors.siteLocation}>
            <Input icon={MapPin} value={siteLocation} placeholder="Plot no., colony, city" onChange={(e) => setSite(e.target.value)} />
          </Field>
          <Field label="Plot area (sq ft)" error={errors.plotAreaSqft}>
            <Input inputMode="decimal" className="tabular-nums" value={plotArea} aria-invalid={!!errors.plotAreaSqft} onChange={(e) => setPlotArea(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Size" error={errors.plotDimensions}>
              <Input value={plotDimensions} placeholder="30 x 50" onChange={(e) => setDims(e.target.value)} />
            </Field>
            <Field label="Facing" error={errors.facing}>
              <Input value={facing} placeholder="East" onChange={(e) => setFacing(e.target.value)} />
            </Field>
          </div>
        </div>
      </Card>

      <Card
        flush
        title={<span id="q-floors-h">Built-up area</span>}
        description="Each floor as on the drawings; every tier is priced on the total."
        aria-labelledby="q-floors-h"
        actions={<span className="text-sm font-semibold text-slate-900 tabular-nums">{sqft(builtUp)}</span>}
      >
        <ol className="divide-y divide-slate-100">
          {floors.map((f, i) => {
            const bad = tried && !(AREA_OK.test(areaText(f.area)) && Number(areaText(f.area)) > 0);
            return (
              <li key={f.key} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-start gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_9rem_auto] md:gap-3 md:px-5">
                <div>
                  <Input aria-label={`Floor ${i + 1} name`} value={f.name} maxLength={40} aria-invalid={tried && !f.name.trim()} onChange={(e) => setFloor(f.key, { name: e.target.value })} />
                  {tried && !f.name.trim() && <p role="alert" className="mt-1 text-label font-medium text-red-700">Enter a floor name</p>}
                </div>
                <div>
                  <div className="relative">
                    <Input aria-label={`Floor ${i + 1} area`} inputMode="decimal" className="pr-12 text-right tabular-nums" value={f.area} aria-invalid={bad} onChange={(e) => setFloor(f.key, { area: e.target.value })} />
                    <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-label text-slate-400">
                      sq ft
                    </span>
                  </div>
                  {bad && <p className="mt-1 text-label font-medium text-red-700">Enter the area</p>}
                </div>
                <IconButton icon={Trash2} label={`Remove floor ${i + 1}`} size="sm" className="mt-1" disabled={floors.length <= 1} onClick={() => setFloors((fs) => fs.filter((x) => x.key !== f.key))} />
              </li>
            );
          })}
        </ol>
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700" disabled={floors.length >= 10} onClick={() => setFloors((fs) => [...fs, { key: nextKey++, name: FLOOR_NAMES[fs.length] ?? `Floor ${fs.length + 1}`, area: '' }])}>
            Add floor
          </Button>
        </div>
      </Card>

      <section aria-labelledby="q-tiers-h">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="q-tiers-h" className="text-base font-semibold text-slate-900">
              Tier prices
            </h2>
            <p className="text-label text-slate-500">Select a tier to preview its total and payment schedule. All three rates are saved before GST.</p>
          </div>
          <span className="text-label text-slate-500">GST {bpsPct(gstBps)} on every tier</span>
        </div>
        <div role="radiogroup" aria-label="Preview tier" className="grid gap-4 md:grid-cols-3">
          {QUOTE_TIERS.map((t) => {
            const a = priced[t];
            const st = tierStyle(t);
            const d = discounts[t];
            const over = d > 0 && (limit == null || d > limit);
            return (
              <div key={t} className={cn('relative min-w-0 overflow-hidden rounded-xl border bg-white shadow-card transition-colors', preview === t ? 'border-blue-500 ring-2 ring-blue-200' : 'border-slate-200 hover:border-blue-300')}>
                <div className={cn('flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3', st.head)}>
                  <TierChoice tier={t} selected={preview} onChange={setPreview} />
                  <span className="text-label text-slate-500 tabular-nums">List {formatINR(listRate(t)).replace(/\.00$/, '')}/sq ft</span>
                </div>
                <div className="space-y-3 p-4">
                  <Field className="relative z-10" compact label="Quoted rate per sq ft" error={errors[`tiers.${QUOTE_TIERS.indexOf(t)}.ratePaise`] ? 'Enter the rate' : undefined} hint={rateHint(goodRate(t), listRate(t), d, over)}>
                    <MoneyInput align="right" aria-label={`${TIER_LABEL[t]} rate per sq ft`} value={rates[t]} onChange={(v) => setRates((r) => ({ ...r, [t]: v }))} />
                  </Field>
                  <dl className="space-y-1 text-sm tabular-nums [&_dd]:ml-auto [&_dd]:max-w-full [&_dd]:text-right [&_dd]:wrap-anywhere">
                    <div className="flex flex-wrap justify-between gap-x-2 text-slate-600">
                      <dt>Construction</dt>
                      <dd>{formatINR(a.constructionPaise)}</dd>
                    </div>
                    {a.extrasPaise > 0 && (
                      <div className="flex flex-wrap justify-between gap-x-2 text-slate-600">
                        <dt>Extras</dt>
                        <dd>{formatINR(a.extrasPaise)}</dd>
                      </div>
                    )}
                    <div className="flex flex-wrap justify-between gap-x-2 text-slate-600">
                      <dt>GST</dt>
                      <dd>{formatINR(a.gstPaise)}</dd>
                    </div>
                    <div className="flex flex-wrap justify-between gap-x-2 border-t border-slate-200 pt-2 text-base font-semibold text-slate-900">
                      <dt>Total</dt>
                      <dd>{formatINR(a.totalPaise)}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            );
          })}
        </div>
        {maxDiscount > 0 && (limit == null || maxDiscount > limit) && (
          <Callout tone="info" title="Owner approval needed" className="mt-3">
            <p>
              The deepest discount is {bpsPct(maxDiscount)}
              {limit == null ? '; every discounted quotation goes to the owner.' : `, above the ${bpsPct(limit)} managers may approve, so only the owner can approve it.`}
            </p>
          </Callout>
        )}
      </section>

      <Card flush title={<span id="q-extras-h">Extras</span>} description="Add-ons the client asked for, the same in every tier (boundary wall, tank, upgrades)." aria-labelledby="q-extras-h">
        {extras.length === 0 ? (
          <p className="px-4 py-4 text-sm text-slate-500 md:px-5">No extras.</p>
        ) : (
          <ol className="divide-y divide-slate-100">
            {extras.map((x, i) => {
              const e = (k: string) => errors[`extras.${i}.${k}`];
              const amount = AREA_OK.test(areaText(x.qty)) && x.ratePaise ? extraLinePaise({ qty: areaText(x.qty), ratePaise: x.ratePaise }) : 0;
              return (
                <li key={x.key} className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_6rem_6rem_9rem_7.5rem_auto] sm:items-start md:px-5">
                  <Field compact label="Description" error={e('description')}>
                    <Input value={x.description} maxLength={200} onChange={(ev) => setExtra(x.key, { description: ev.target.value })} />
                  </Field>
                  <Field compact label="Qty" error={e('qty')}>
                    <Input inputMode="decimal" className="text-right tabular-nums" value={x.qty} onChange={(ev) => setExtra(x.key, { qty: ev.target.value })} />
                  </Field>
                  <Field compact label="Unit" error={e('unit')}>
                    {x.tradeRateId ? <p className="pt-2 text-sm text-slate-700">{x.unit}</p> : <Input value={x.unit} maxLength={20} onChange={(ev) => setExtra(x.key, { unit: ev.target.value })} />}
                  </Field>
                  <Field compact label="Rate" error={e('ratePaise') && 'Enter the rate'}>
                    <MoneyInput align="right" value={x.ratePaise} onChange={(v) => setExtra(x.key, { ratePaise: v })} />
                  </Field>
                  <div className="sm:pt-6 sm:text-right">
                    <span className="text-sm font-medium text-slate-900 tabular-nums">{formatINR(amount)}</span>
                    {x.tradeRateId && <WorksLineMargin ratePaise={livePaise(x.ratePaise)} costRatePaise={x.costRatePaise} />}
                  </div>
                  <IconButton icon={Trash2} label={`Remove extra ${i + 1}`} size="sm" className="sm:mt-6" onClick={() => setExtras((xs) => xs.filter((y) => y.key !== x.key))} />
                </li>
              );
            })}
          </ol>
        )}
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700" disabled={extras.length >= 30} onClick={() => setExtras((xs) => [...xs, { key: nextKey++, tradeRateId: null, costRatePaise: null, description: '', qty: '1', unit: 'lot', ratePaise: null }])}>
            Add extra
          </Button>
          <Button variant="ghost" size="sm" icon={ListPlus} className="text-blue-700" disabled={extras.length >= 30} onClick={() => setPicking(true)}>
            Add from the rate list
          </Button>
        </div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><Layers className="size-4 text-slate-400" aria-hidden="true" />Payment schedule</span>} description={`Amounts for the ${TIER_LABEL[preview]} tier, before GST.`}>
        <StagesEditor value={stages} onChange={setStages} amountPaise={priced[preview].taxablePaise || undefined} defaults={defaultStages} showError={tried} />
      </Card>

      <div className="grid gap-5 md:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><ScrollText className="size-4 text-slate-400" aria-hidden="true" />Terms</span>} description="Printed on the proposal, one per line.">
          <Textarea rows={7} maxLength={4000} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </Card>
        <Card title="Note for the approver" description="Why the discount, what the client asked. Not printed.">
          <Textarea aria-label="Note for the approver" rows={7} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Card>
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p aria-label="Selected tier total" aria-live="polite" className="mr-auto min-w-0 text-sm text-slate-500">
            <span className="block sm:inline">{TIER_LABEL[preview]} tier </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(priced[preview].totalPaise)}</span>
            <span className="ml-2 hidden text-label italic lg:inline">{priced[preview].totalPaise > 0 ? amountInWords(priced[preview].totalPaise) : ''}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={save.isPending || check.isPending}>
            {save.isPending ? 'Saving…' : conflict ? 'Compare draft' : needsReview ? 'Review changes' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
      {picking && (
        <TradeRatePicker
          picked={new Set(extras.map((x) => x.tradeRateId).filter((x): x is string => !!x))}
          onPick={(r) => setExtras((xs) => (xs.length >= 30 ? xs : [...xs, { key: nextKey++, tradeRateId: r.id, costRatePaise: r.costRatePaise ?? null, description: r.description, qty: '1', unit: TRADE_UNIT_LABEL[r.unit], ratePaise: r.sellRatePaise }]))}
          onClose={() => setPicking(false)}
        />
      )}
    </form>
  );
}
