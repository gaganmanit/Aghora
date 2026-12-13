import {
  amountInWords,
  bpsPct,
  DEFAULT_PAYMENT_STAGES,
  DEFAULT_QUOTE_TERMS,
  defaultRecommendedTier,
  discountBps,
  extraLinePaise,
  formatINR,
  OPEN_LEAD_STAGES,
  QUOTE_TIERS,
  quotationCreateSchema,
  sumAreas,
  tierAmounts,
  TIER_LABEL,
  type PaymentStage,
  type QuoteTier,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, MapPin, Plus, ScrollText, Star, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, cn, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea } from '../../components/ui';
import { useSettings } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { areaText, fieldErrors, orNull } from './form';
import { TierChip, tierStyle, useTiers } from './parts';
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
  description: string;
  qty: string;
  unit: string;
  ratePaise: number | null;
}
const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Terrace room'];

/** The tiers a new quotation starts with: the lead's tier of interest, else all three. */
export const initialOffer = (interest: QuoteTier | null | undefined): QuoteTier[] => (interest ? [interest] : [...QUOTE_TIERS]);

/**
 * Quotation entry: the plot, built-up area floor by floor, the tiers to offer (one, two or all
 * three, starting from the lead's tier of interest) and the one recommended, each offered tier
 * priced from the rate card (a quoted rate below list is a discount), extras common to every
 * tier, the payment schedule (must total 100%; amounts for the recommended tier), validity and
 * terms. Saves a draft.
 */
export function QuotationForm({ quote, leadId, onSaved, onCancel }: { quote?: QuoteDetail; leadId?: string; onSaved: (q: QuoteDetail) => void; onCancel?: () => void }) {
  const tiers = useTiers();
  const settings = useSettings();
  const leads = useQuery({ queryKey: LEADS_KEY, queryFn: () => api<LeadRow[]>('/api/leads') });
  const error = tiers.error ?? settings.error ?? leads.error;
  if (error) return <ErrorBanner error={error} />;
  if (!tiers.data || !settings.data || !leads.data) return <LoadingState />;
  return <Inner quote={quote} leadId={leadId} rateCard={tiers.data} settings={settings.data} leads={leads.data} onSaved={onSaved} onCancel={onCancel} />;
}

function Inner({
  quote,
  leadId: initialLead,
  rateCard,
  settings,
  leads,
  onSaved,
  onCancel,
}: {
  quote?: QuoteDetail;
  leadId?: string;
  rateCard: RateTier[];
  settings: Map<string, unknown>;
  leads: LeadRow[];
  onSaved: (q: QuoteDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const gstBps = quote?.gstBps ?? ((settings.get('sales.gst_bps') as number | undefined) ?? 1800);
  const validityDays = (settings.get('sales.quote_validity_days') as number | undefined) ?? 30;
  const limit = settings.get('sales.manager_discount_limit_bps') as number | null | undefined;
  const defaultStages = (settings.get('sales.payment_stages') as PaymentStage[] | undefined) ?? DEFAULT_PAYMENT_STAGES;
  const listRate = (t: QuoteTier) => quote?.tiers.find((x) => x.tier === t)?.listRatePaise ?? rateCard.find((x) => x.tier === t)!.ratePaise;

  const candidates = leads.filter((l) => l.path === 'turnkey' && (OPEN_LEAD_STAGES.includes(l.stage) || l.id === (quote?.leadId ?? initialLead)));
  const [leadId, setLeadId] = useState(quote?.leadId ?? initialLead ?? '');
  const lead = leads.find((l) => l.id === leadId);
  const [quoteDate, setQuoteDate] = useState(quote?.quoteDate ?? todayIst());
  const [validUntil, setValidUntil] = useState(quote?.validUntil ?? shiftDays(todayIst(), validityDays));
  const [plotArea, setPlotArea] = useState(quote?.plotAreaSqft ? String(Number(quote.plotAreaSqft)) : lead?.plotAreaSqft ? String(Number(lead.plotAreaSqft)) : '');
  const [plotDimensions, setDims] = useState(quote?.plotDimensions ?? lead?.plotDimensions ?? '');
  const [facing, setFacing] = useState(quote?.facing ?? '');
  const [siteLocation, setSite] = useState(quote?.siteLocation ?? lead?.location ?? '');
  const [floors, setFloors] = useState<FloorDraft[]>(
    quote ? quote.floors.map((f) => ({ key: nextKey++, name: f.name, area: String(Number(f.areaSqft)) })) : [{ key: nextKey++, name: 'Ground floor', area: '' }, { key: nextKey++, name: 'First floor', area: '' }],
  );
  const [offered, setOffered] = useState<QuoteTier[]>(() => (quote ? quote.tiers.map((t) => t.tier) : initialOffer(lead?.tierInterest)));
  const [offerTouched, setOfferTouched] = useState(false);
  const [recommended, setRecommended] = useState<QuoteTier>(() => quote?.recommendedTier ?? defaultRecommendedTier(quote ? quote.tiers.map((t) => t.tier) : initialOffer(lead?.tierInterest)));
  const [rates, setRates] = useState<Record<QuoteTier, number | null>>(() => Object.fromEntries(QUOTE_TIERS.map((t) => [t, quote?.tiers.find((x) => x.tier === t)?.ratePaise ?? listRate(t)])) as Record<QuoteTier, number | null>);
  const [extras, setExtras] = useState<ExtraDraft[]>(quote ? quote.extras.map((e) => ({ key: nextKey++, description: e.description, qty: String(Number(e.qty)), unit: e.unit, ratePaise: e.ratePaise })) : []);
  const [stages, setStages] = useState(toDrafts(quote?.stages ?? defaultStages));
  const [terms, setTerms] = useState(quote?.terms ?? DEFAULT_QUOTE_TERMS);
  const [notes, setNotes] = useState(quote?.notes ?? '');
  const [tried, setTried] = useState(false);

  const pickLead = (id: string) => {
    setLeadId(id);
    const l = leads.find((x) => x.id === id);
    if (l && !quote) {
      if (!plotArea && l.plotAreaSqft) setPlotArea(String(Number(l.plotAreaSqft)));
      if (!plotDimensions && l.plotDimensions) setDims(l.plotDimensions);
      if (!siteLocation && l.location) setSite(l.location);
      if (!offerTouched) {
        const start = initialOffer(l.tierInterest);
        setOffered(start);
        setRecommended(defaultRecommendedTier(start));
      }
    }
  };

  const toggleOffer = (t: QuoteTier, on: boolean) => {
    setOfferTouched(true);
    const next = QUOTE_TIERS.filter((x) => (x === t ? on : offered.includes(x)));
    if (next.length === 0) return;
    setOffered(next);
    if (!next.includes(recommended)) setRecommended(defaultRecommendedTier(next));
    if (on && !next.includes(recommended)) setRecommended(t);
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
  // Only offered tiers count towards the discount the approver sees.
  const maxDiscount = Math.max(0, ...offered.map((t) => discounts[t]));

  const body = {
    leadId,
    quoteDate,
    validUntil,
    plotAreaSqft: plotArea.trim() ? areaText(plotArea) : null,
    plotDimensions: orNull(plotDimensions),
    facing: orNull(facing),
    siteLocation: orNull(siteLocation),
    floors: floors.map((f) => ({ name: f.name.trim(), areaSqft: areaText(f.area) })),
    tiers: offered.map((t) => ({ tier: t, ratePaise: rates[t] ?? 0 })),
    recommendedTier: recommended,
    extras: extras.map((e) => ({ description: e.description.trim(), qty: areaText(e.qty), unit: e.unit.trim(), ratePaise: e.ratePaise ?? 0 })),
    stages: fromDrafts(stages),
    terms: orNull(terms),
    notes: orNull(notes),
  };
  const parsed = quotationCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const stageProblem = stagesProblem(stages);
  // Problems with no box of their own on the form, so a failed save never goes silent.
  const SHOWN = /^(leadId|tiers|quoteDate|validUntil|siteLocation|plotAreaSqft|plotDimensions|floors\.\d+\.(name|areaSqft)|tiers\.\d+\.ratePaise|extras\.\d+\.\w+|stages(\..*)?|notes|terms)$/;
  const unshown = Object.entries(errors).filter(([k]) => !SHOWN.test(k));

  const save = useMutation({
    mutationFn: () => {
      const { leadId: _l, ...patch } = body;
      return quote ? api<QuoteDetail>(`/api/quotations/${quote.id}`, { method: 'PATCH', body: patch }) : api<QuoteDetail>('/api/quotations', { method: 'POST', body });
    },
    onSuccess: async (saved) => {
      qc.setQueryData(quoteKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
      onSaved(saved);
    },
  });

  const setFloor = (key: number, patch: Partial<FloorDraft>) => setFloors((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  const setExtra = (key: number, patch: Partial<ExtraDraft>) => setExtras((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (parsed.success && !stageProblem) save.mutate();
      }}
    >
      <ErrorBanner error={save.error} />
      {unshown.length > 0 && (
        <Callout tone="danger" title="Fix these before saving">
          <ul className="list-disc pl-5">
            {unshown.map(([k, m]) => (
              <li key={k}>{m}</li>
            ))}
          </ul>
        </Callout>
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
            <Field label="Facing">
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
                  <Input aria-label={`Floor ${i + 1} name`} value={f.name} maxLength={40} aria-invalid={!!errors[`floors.${i}.name`]} onChange={(e) => setFloor(f.key, { name: e.target.value })} />
                  {errors[`floors.${i}.name`] && <p className="mt-1 text-label font-medium text-red-700">Name the floor</p>}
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
              Tiers to offer
            </h2>
            <p className="text-label text-slate-500">
              Tick each tier this client should see and mark the one you recommend. Rates per sq ft before GST; quote below list to give a discount.
            </p>
          </div>
          <span className="text-label text-slate-500">GST {bpsPct(gstBps)} on every tier</span>
        </div>
        {errors.tiers && (
          <p role="alert" className="mb-2 text-label font-medium text-red-700">
            {errors.tiers}
          </p>
        )}
        <div role="radiogroup" aria-label="Recommended tier" className="grid gap-4 md:grid-cols-3">
          {QUOTE_TIERS.map((t) => {
            const on = offered.includes(t);
            const a = priced[t];
            const st = tierStyle(t);
            const d = discounts[t];
            const over = d > 0 && (limit == null || d > limit);
            const isRec = on && recommended === t;
            const idx = offered.indexOf(t);
            const onlyOne = on && offered.length === 1;
            return (
              <div
                key={t}
                className={cn(
                  'overflow-hidden rounded-xl border bg-white shadow-card transition-colors',
                  isRec ? 'border-blue-400 ring-2 ring-blue-200' : on ? 'border-slate-300' : 'border-dashed border-slate-300 bg-slate-50/60 shadow-none',
                )}
              >
                <div className={cn('flex items-center justify-between gap-2 border-b px-4 py-2.5', on ? cn('border-slate-200', st.head) : 'border-transparent')}>
                  <label className={cn('flex min-h-11 items-center gap-2.5 md:min-h-9', onlyOne ? 'cursor-not-allowed' : 'cursor-pointer')} title={onlyOne ? 'A quotation offers at least one tier' : undefined}>
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 cursor-pointer rounded border-slate-300 accent-blue-600 disabled:cursor-not-allowed"
                      aria-label={`Offer ${TIER_LABEL[t]}`}
                      checked={on}
                      disabled={onlyOne}
                      onChange={(e) => toggleOffer(t, e.target.checked)}
                    />
                    <TierChip tier={t} className={on ? undefined : 'opacity-70'} />
                  </label>
                  <span className="text-label text-slate-500 tabular-nums">List {formatINR(listRate(t)).replace(/\.00$/, '')}/sq ft</span>
                </div>
                {on ? (
                  <div className="space-y-3 p-4">
                    <Field compact label="Quoted rate per sq ft" error={errors[`tiers.${idx}.ratePaise`] ? 'Enter the rate' : undefined} hint={d > 0 ? `${bpsPct(d)} below list${over ? ' · owner approves' : ''}` : 'At list rate'}>
                      <MoneyInput align="right" aria-label={`${TIER_LABEL[t]} rate per sq ft`} value={rates[t]} onChange={(v) => setRates((r) => ({ ...r, [t]: v }))} />
                    </Field>
                    <dl className="space-y-1 text-sm tabular-nums">
                      <div className="flex justify-between text-slate-600">
                        <dt>Construction</dt>
                        <dd>{formatINR(a.constructionPaise)}</dd>
                      </div>
                      {a.extrasPaise > 0 && (
                        <div className="flex justify-between text-slate-600">
                          <dt>Extras</dt>
                          <dd>{formatINR(a.extrasPaise)}</dd>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-600">
                        <dt>GST</dt>
                        <dd>{formatINR(a.gstPaise)}</dd>
                      </div>
                      <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold text-slate-900">
                        <dt>Total</dt>
                        <dd>{formatINR(a.totalPaise)}</dd>
                      </div>
                    </dl>
                    <label
                      className={cn(
                        'flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors md:min-h-9',
                        isRec ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50',
                      )}
                    >
                      <input type="radio" name="recommended-tier" className="sr-only" aria-label={`Recommend ${TIER_LABEL[t]}`} checked={isRec} onChange={() => setRecommended(t)} />
                      <Star className={cn('size-4', isRec && 'fill-current')} aria-hidden="true" />
                      {isRec ? 'Recommended' : 'Recommend this tier'}
                    </label>
                  </div>
                ) : (
                  <p className="px-4 pt-1 pb-4 text-sm text-slate-500">Not offered. Tick to price it for this client.</p>
                )}
              </div>
            );
          })}
        </div>
        {lead?.tierInterest && !offered.includes(lead.tierInterest) && (
          <p className="mt-2 text-label text-amber-800">The lead said they like {TIER_LABEL[lead.tierInterest]}, which is not offered.</p>
        )}
        {maxDiscount > 0 && (limit == null || maxDiscount > limit) && (
          <Callout tone="info" title="Owner approval needed" className="mt-3">
            <p>
              The deepest discount on an offered tier is {bpsPct(maxDiscount)}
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
                    <Input value={x.unit} maxLength={20} onChange={(ev) => setExtra(x.key, { unit: ev.target.value })} />
                  </Field>
                  <Field compact label="Rate" error={e('ratePaise') && 'Enter the rate'}>
                    <MoneyInput align="right" value={x.ratePaise} onChange={(v) => setExtra(x.key, { ratePaise: v })} />
                  </Field>
                  <div className="sm:pt-6 sm:text-right">
                    <span className="text-sm font-medium text-slate-900 tabular-nums">{formatINR(amount)}</span>
                  </div>
                  <IconButton icon={Trash2} label={`Remove extra ${i + 1}`} size="sm" className="sm:mt-6" onClick={() => setExtras((xs) => xs.filter((y) => y.key !== x.key))} />
                </li>
              );
            })}
          </ol>
        )}
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700" disabled={extras.length >= 30} onClick={() => setExtras((xs) => [...xs, { key: nextKey++, description: '', qty: '1', unit: 'lot', ratePaise: null }])}>
            Add extra
          </Button>
        </div>
      </Card>

      <Card title={<span className="flex items-center gap-2"><Layers className="size-4 text-slate-400" aria-hidden="true" />Payment schedule</span>} description={`Construction-linked stages; amounts shown for the recommended ${TIER_LABEL[recommended]} tier before GST.`}>
        <StagesEditor value={stages} onChange={setStages} amountPaise={priced[recommended].taxablePaise || undefined} defaults={defaultStages} showError={tried} />
      </Card>

      <div className="grid gap-5 md:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><ScrollText className="size-4 text-slate-400" aria-hidden="true" />Terms</span>} description="Printed on the proposal, one per line.">
          <Textarea rows={7} maxLength={4000} aria-label="Terms" value={terms} aria-invalid={!!errors.terms} onChange={(e) => setTerms(e.target.value)} />
          {errors.terms && <p role="alert" className="mt-1.5 text-label font-medium text-red-700">{errors.terms}</p>}
        </Card>
        <Card title="Note for the approver" description="Why the discount, what the client asked. Not printed.">
          <Textarea rows={7} maxLength={1000} aria-label="Note for the approver" value={notes} aria-invalid={!!errors.notes} onChange={(e) => setNotes(e.target.value)} />
          {errors.notes ? (
            <p role="alert" className="mt-1.5 text-label font-medium text-red-700">{errors.notes}</p>
          ) : (
            <p className="mt-1.5 text-right text-label text-slate-400 tabular-nums">{notes.length.toLocaleString('en-IN')} / 1,000</p>
          )}
        </Card>
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto min-w-0 text-sm text-slate-500">
            <span className="hidden sm:inline">
              {TIER_LABEL[recommended]}
              {offered.length > 1 ? ' (recommended)' : ''}{' '}
            </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(priced[recommended].totalPaise)}</span>
            <span className="ml-2 hidden text-label italic xl:inline">{priced[recommended].totalPaise > 0 ? amountInWords(priced[recommended].totalPaise) : ''}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
