import {
  amountInWords,
  bpsPct,
  DEFAULT_WORKS_STAGES,
  DEFAULT_WORKS_TERMS,
  formatINR,
  OPEN_LEAD_STAGES,
  quotationCreateSchema,
  TRADE_LABEL,
  TRADE_UNIT_LABEL,
  TRADE_UNITS,
  TRADES,
  WORKS_MAX_LINES,
  worksAmounts,
  worksDeepestCut,
  worksGstMismatches,
  type PaymentStage,
  type Trade,
  type TradeRate,
  type TradeUnit,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, ListPlus, MapPin, PenLine, Ruler, ScrollText, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea } from '../../components/ui';
import { useSettings } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { areaText, fieldErrors, livePaise, orNull } from './form';
import { fromDrafts, StagesEditor, stagesProblem, toDrafts } from './StagesEditor';
import { emptyMeasure, measureDrafts, measureInput, MeasureRows, measureTotals, totalText, type MeasureDraft } from './LineMeasures';
import { TradeRatePicker } from './TradeRatePicker';
import { LEADS_KEY, quoteKey, QUOTES_KEY, SALES_ROOT, type LeadRow, type QuoteDetail } from './types';
import { ListNowNote, WorksLineMargin, WorksMarginSummary } from './WorksLines';

const QTY_OK = /^\d{1,9}(\.\d{1,3})?$/;
let nextKey = 1;

/** A line being edited. A line from the list keeps its trade and unit; a typed line chooses them. */
export interface WorksLineDraft {
  key: number;
  tradeRateId: string | null;
  trade: Trade;
  description: string;
  unit: TradeUnit;
  qty: string;
  ratePaise: number | null;
  /** The list's selling rate and our cost, for the hints (never sent; the server reads the list). */
  listRatePaise: number | null;
  costRatePaise: number | null;
  gstBps: number | null;
  /** Pass 12, 1.2: the rows behind the quantity; with rows, their total is the quantity. */
  measures: MeasureDraft[];
  measuring: boolean;
  /** 1.3: what the list says now, when it moved since this line was priced. */
  listNow?: { sellRatePaise: number | null; active: boolean } | null;
  /** Pass 13, 2.1: offered, not in the total unless the client takes it at booking. */
  optional?: boolean;
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

export const lineFromRate = (r: TradeRate): WorksLineDraft => ({
  key: nextKey++,
  tradeRateId: r.id,
  trade: r.trade,
  description: r.description,
  unit: r.unit,
  qty: '',
  ratePaise: r.sellRatePaise,
  listRatePaise: r.sellRatePaise,
  costRatePaise: r.costRatePaise ?? null,
  gstBps: r.gstBps,
  measures: [],
  measuring: false,
});

const typedLine = (): WorksLineDraft => ({ key: nextKey++, tradeRateId: null, trade: 'other', description: '', unit: 'sqft', qty: '', ratePaise: null, listRatePaise: null, costRatePaise: null, gstBps: null, measures: [], measuring: false });

/** Pass 12, 3.3: a unit as the land owner's unit picker reads it. */
interface LandownerUnit { id: string; unitNo: string; projectId: string; projectName: string; share: 'sale' | 'landowner' }

/**
 * Pass 11, 2b.3: a trade works quotation. The client and the site, then priced lines: from the
 * trade rate list (the selling rate is copied and may be changed here) or typed. One GST rate on
 * the total, the payment schedule, terms and the note. Saves a draft.
 */
export function WorksQuotationForm({ quote, leadId, onSaved, onCancel }: { quote?: QuoteDetail; leadId?: string; onSaved: (q: QuoteDetail) => void; onCancel?: () => void }) {
  const settings = useSettings();
  const leads = useQuery({ queryKey: LEADS_KEY, queryFn: () => api<LeadRow[]>('/api/leads') });
  const error = settings.error ?? leads.error;
  if (!settings.data || !leads.data) return error ? <ErrorBanner error={error} /> : <LoadingState />;
  return <Inner quote={quote} leadId={leadId} settings={settings.data} leads={leads.data} onSaved={onSaved} onCancel={onCancel} />;
}

function Inner({ quote, leadId: initialLead, settings, leads, onSaved, onCancel }: { quote?: QuoteDetail; leadId?: string; settings: Map<string, unknown>; leads: LeadRow[]; onSaved: (q: QuoteDetail) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const [expectedUpdatedAt] = useState(quote?.updatedAt);
  // A draft keeps the GST rate it was priced at; the server refuses a save after the rate changes.
  const gstBps = quote?.gstBps ?? (settings.get('sales.gst_bps') as number | undefined) ?? 1800;
  const validityDays = (settings.get('sales.quote_validity_days') as number | undefined) ?? 30;
  const limit = settings.get('sales.manager_discount_limit_bps') as number | null | undefined;

  const candidates = leads.filter((l) => l.path === 'turnkey' && (OPEN_LEAD_STAGES.includes(l.stage) || l.id === (quote?.leadId ?? initialLead)));
  const [leadId, setLeadId] = useState(quote?.leadId ?? initialLead ?? '');
  const lead = leads.find((l) => l.id === leadId);
  const [quoteDate, setQuoteDate] = useState(quote?.quoteDate ?? todayIst());
  const [validUntil, setValidUntil] = useState(quote?.validUntil ?? shiftDays(todayIst(), validityDays));
  const [siteLocation, setSite] = useState(quote?.siteLocation ?? lead?.location ?? '');
  const [lines, setLines] = useState<WorksLineDraft[]>(() =>
    (quote?.lines ?? []).map((l) => ({
      key: nextKey++,
      tradeRateId: l.tradeRateId,
      trade: l.trade,
      description: l.description,
      unit: l.unit,
      qty: String(Number(l.qty)),
      ratePaise: l.ratePaise,
      listRatePaise: l.listRatePaise,
      costRatePaise: l.costRatePaise ?? null,
      gstBps: l.gstBps,
      measures: measureDrafts(l.measures ?? []),
      measuring: (l.measures ?? []).length > 0,
      listNow: l.listNow ?? null,
      optional: l.optional ?? false,
    })),
  );
  const [stages, setStages] = useState(toDrafts(quote?.stages ?? (DEFAULT_WORKS_STAGES as PaymentStage[])));
  const [terms, setTerms] = useState(quote?.terms ?? DEFAULT_WORKS_TERMS);
  const [notes, setNotes] = useState(quote?.notes ?? '');
  // Pass 12, 3.3: work for a land owner in their own unit of a JV project.
  const [forUnitId, setForUnitId] = useState<string>((quote as { forUnitId?: string | null } | undefined)?.forUnitId ?? '');
  const ownerUnits = useQuery({ queryKey: ['units', 'landowner'], queryFn: () => api<LandownerUnit[]>('/api/units') });
  const landownerUnits = (ownerUnits.data ?? []).filter((u) => u.share === 'landowner');
  const forUnit = landownerUnits.find((u) => u.id === forUnitId);
  // Pass 12, 3.11: the defect repair period the quotation offers, 0 by default.
  const [defectMonths, setDefectMonths] = useState(String((quote as { defectMonths?: number | null } | undefined)?.defectMonths ?? 0));
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);

  const pickLead = (id: string) => {
    setLeadId(id);
    // Never send one lead's address to another customer.
    if (!quote) setSite(leads.find((x) => x.id === id)?.location ?? '');
  };
  const setLine = (key: number, patch: Partial<WorksLineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addLine = (l: WorksLineDraft) => setLines((ls) => (ls.length >= WORKS_MAX_LINES ? ls : [...ls, l]));

  // Live money: a line mid-typing counts as zero until its quantity and rate parse.
  const live = lines.map((l) => ({ qty: QTY_OK.test(areaText(l.qty)) ? areaText(l.qty) : '0', ratePaise: livePaise(l.ratePaise), optional: !!l.optional }));
  const money = worksAmounts(live, gstBps);
  // Review M-3: the approval limit is checked against the deepest cut on any line of the list.
  const deepest = worksDeepestCut(lines.map((l, i) => ({ listRatePaise: l.listRatePaise, ratePaise: live[i]!.ratePaise > 0 ? live[i]!.ratePaise : (l.listRatePaise ?? 0) })));
  const cut = deepest.bps;
  // Review M-17: each line whose list GST differs from the one rate this quotation charges.
  const gstNotes = worksGstMismatches(lines, gstBps);

  const body = {
    leadId,
    kind: 'works' as const,
    quoteDate,
    validUntil,
    siteLocation: orNull(siteLocation),
    lines: lines.map((l) => ({
      tradeRateId: l.tradeRateId, trade: l.trade, description: l.description.trim(), unit: l.unit, qty: areaText(l.qty), ratePaise: l.ratePaise ?? 0,
      ...(l.measures.length ? { measures: l.measures.map((m) => measureInput(l.unit, m)) } : {}),
      ...(l.optional ? { optional: true } : {}),
    })),
    stages: fromDrafts(stages),
    terms: orNull(terms),
    notes: orNull(notes),
    forUnitId: forUnitId || null,
    defectMonths: /^\d{1,3}$/.test(defectMonths.trim()) ? Number(defectMonths.trim()) : -1,
  };
  const parsed = quotationCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const stageProblem = stagesProblem(stages);

  const save = useMutation({
    mutationFn: () => {
      const { leadId: _l, kind: _k, ...patch } = body;
      return quote ? api<QuoteDetail>(`/api/quotations/${quote.id}`, { method: 'PATCH', body: { ...patch, expectedUpdatedAt } }) : api<QuoteDetail>('/api/quotations', { method: 'POST', body });
    },
    onSuccess: async (saved) => {
      qc.setQueryData(quoteKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
      onSaved(saved);
    },
  });
  const conflict = save.error instanceof ApiError && save.error.code === 'QUOTE_DRAFT_CHANGED';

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
      {conflict && quote ? (
        <Callout role="alert" tone="warning" title="This draft changed in another tab">
          Your entries are still here. Compare them with the saved draft before continuing in the new tab.{' '}
          <a className="font-medium underline" href={'/quotations/' + quote.id} target="_blank" rel="noopener noreferrer">Open saved draft</a>
        </Callout>
      ) : (
        <ErrorBanner error={save.error} />
      )}

      <Card title="Client and site" description="Who the work is for, where, and how long the prices hold.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Lead" required className="sm:col-span-2" error={errors.leadId && 'Choose the lead'} hint={lead ? `${lead.leadNo} · ${lead.phone}` : undefined}>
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
          <Field label="Site" className="sm:col-span-2 lg:col-span-4" error={errors.siteLocation}>
            <Input icon={MapPin} value={siteLocation} placeholder="House no., colony, city" onChange={(e) => setSite(e.target.value)} />
          </Field>
          {(landownerUnits.length > 0 || forUnitId) && (
            <Field
              label="For a land owner's unit"
              className="sm:col-span-2 lg:col-span-4"
              hint={forUnit ? `Work for the land owner in unit ${forUnit.unitNo} of ${forUnit.projectName}. It is booked on that project; the unit stays the land owner's.` : 'Optional. Only units of the land owner\'s share are listed.'}
            >
              <Select aria-label="For a land owner's unit" value={forUnitId} onChange={(e) => setForUnitId(e.target.value)}>
                <option value="">Not for a land owner's unit</option>
                {landownerUnits.map((u) => (
                  <option key={u.id} value={u.id}>{`Unit ${u.unitNo} · ${u.projectName}`}</option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      </Card>

      <Card
        flush
        title={<span id="w-lines-h">Work and rates</span>}
        description="Each kind of work with its quantity and rate. A rate from the list can be changed here; the list stays as it is."
        aria-labelledby="w-lines-h"
        actions={<span className="text-sm text-slate-500 tabular-nums">{lines.length} {lines.length === 1 ? 'line' : 'lines'}</span>}
      >
        {lines.length === 0 ? (
          <p className={tried && errors.lines ? 'px-4 py-4 text-sm font-medium text-red-700 md:px-5' : 'px-4 py-4 text-sm text-slate-500 md:px-5'} role={tried && errors.lines ? 'alert' : undefined}>
            {tried && errors.lines ? errors.lines : 'No work yet. Add lines from the rate list, or type a line.'}
          </p>
        ) : (
          <ol className="divide-y divide-slate-100" aria-label="Lines of work">
            {lines.map((l, i) => (
              <WorksLineRow
                key={l.key}
                index={i}
                line={l}
                amountPaise={money.linePaise[i]!}
                errors={(k) => errors[`lines.${i}.${k}`]}
                onChange={(patch) => setLine(l.key, patch)}
                onRemove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
              />
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-1 border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={ListPlus} className="text-blue-700" disabled={lines.length >= WORKS_MAX_LINES} onClick={() => setPicking(true)}>
            Add from the rate list
          </Button>
          <Button variant="ghost" size="sm" icon={PenLine} className="text-blue-700" disabled={lines.length >= WORKS_MAX_LINES} onClick={() => addLine(typedLine())}>
            Type a line
          </Button>
          {lines.length >= WORKS_MAX_LINES && <span className="self-center text-label text-slate-500">Up to {WORKS_MAX_LINES} lines on one quotation</span>}
        </div>
        <div className="border-t border-slate-200 px-4 py-3 md:px-5">
          <dl className="ml-auto max-w-sm space-y-1 text-sm tabular-nums [&_dd]:text-right">
            <div className="flex justify-between gap-3 text-slate-600">
              <dt>Work before GST</dt>
              <dd>{formatINR(money.taxablePaise)}</dd>
            </div>
            <div className="flex justify-between gap-3 text-slate-600">
              <dt>CGST + SGST ({bpsPct(gstBps)})</dt>
              <dd>{formatINR(money.gstPaise)}</dd>
            </div>
            {money.roundOffPaise !== 0 && (
              <div className="flex justify-between gap-3 text-slate-600">
                <dt>Round off</dt>
                <dd>{formatINR(money.roundOffPaise)}</dd>
              </div>
            )}
            <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 text-base font-semibold text-slate-900">
              <dt>Total</dt>
              <dd>{formatINR(money.totalPaise)}</dd>
            </div>
            {money.optionalPaise > 0 && (
              <div className="flex justify-between gap-3 text-slate-600">
                <dt>Optional, not in the total</dt>
                <dd>{formatINR(money.optionalPaise)} + GST</dd>
              </div>
            )}
          </dl>
          <WorksMarginSummary lines={lines.map((l, i) => ({ amountPaise: money.linePaise[i]!, qty: live[i]!.qty, costRatePaise: l.costRatePaise, optional: !!l.optional }))} />
        </div>
      </Card>

      {gstNotes.length > 0 && (
        <Callout tone="info" title="GST on this quotation">
          <ul className="list-disc pl-4">{gstNotes.map((n) => <li key={n}>{n}</li>)}</ul>
          <p className="mt-1">A works contract is usually one supply at one rate, so this quotation adds {bpsPct(gstBps)} on the total. CA to confirm.</p>
        </Callout>
      )}
      {cut > 0 && (limit == null || cut > limit) && (
        <Callout tone="info" title="Owner approval needed">
          <p>
            Line {deepest.lineNo} is {bpsPct(cut)} below the list
            {limit == null ? '; every discounted quotation goes to the owner.' : `, above the ${bpsPct(limit)} managers may approve, so only the owner can approve it.`}
          </p>
        </Callout>
      )}

      <Card title={<span className="flex items-center gap-2"><Layers className="size-4 text-slate-400" aria-hidden="true" />Payment schedule</span>} description="Amounts before GST.">
        <StagesEditor value={stages} onChange={setStages} amountPaise={money.taxablePaise || undefined} defaults={DEFAULT_WORKS_STAGES as PaymentStage[]} showError={tried} />
      </Card>

      <div className="grid gap-5 md:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><ScrollText className="size-4 text-slate-400" aria-hidden="true" />Terms</span>} description="Printed on the quotation, one per line.">
          <Textarea aria-label="Terms" rows={7} maxLength={4000} value={terms} onChange={(e) => setTerms(e.target.value)} />
          <Field
            className="mt-3"
            label="Defect repair period (months)"
            error={errors.defectMonths}
            hint={defectMonths.trim() === '0' ? 'Prints "No defect repair period is offered."' : /^\d{1,3}$/.test(defectMonths.trim()) ? `Prints "Defect repair: ${Number(defectMonths)} months after completion."` : '0 to 120 months'}
          >
            <Input aria-label="Defect repair period (months)" inputMode="numeric" className="w-28" value={defectMonths} onChange={(e) => setDefectMonths(e.target.value)} />
          </Field>
        </Card>
        <Card title="Note for the approver" description="Why the rates, what the client asked. Not printed.">
          <Textarea aria-label="Note for the approver" rows={7} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Card>
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p aria-label="Quotation total" aria-live="polite" className="mr-auto min-w-0 text-sm text-slate-500">
            <span className="block sm:inline">Total </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(money.totalPaise)}</span>
            <span className="ml-2 hidden text-label italic lg:inline">{money.totalPaise > 0 ? amountInWords(money.totalPaise) : ''}</span>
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

      {picking && <TradeRatePicker picked={new Set(lines.map((l) => l.tradeRateId).filter((x): x is string => !!x))} onPick={(r) => addLine(lineFromRate(r))} onClose={() => setPicking(false)} />}
    </form>
  );
}

/** One line: a card on a phone, a row from a tablet up. */
function WorksLineRow({
  index,
  line: l,
  amountPaise,
  errors,
  onChange,
  onRemove,
}: {
  index: number;
  line: WorksLineDraft;
  amountPaise: number;
  errors: (k: string) => string | undefined;
  onChange: (patch: Partial<WorksLineDraft>) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const rate = livePaise(l.ratePaise);
  const changed = l.listRatePaise != null && rate > 0 && rate !== l.listRatePaise;
  const rateHint = l.listRatePaise == null ? (l.tradeRateId ? 'Rate not entered on the list' : undefined) : changed ? `List ${rupees(l.listRatePaise)} · Rate changed on this quote` : 'At list rate';
  return (
    <li className="space-y-2 px-4 py-3 md:px-5" aria-label={`Line ${n}`}>
      <div className="flex items-start gap-2">
        <span className="mt-2 w-6 shrink-0 text-label text-slate-400 tabular-nums">{n}.</span>
        <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
          {l.tradeRateId ? (
            <div className="sm:pt-2">
              <p className="text-sm font-medium text-slate-900">{TRADE_LABEL[l.trade]}</p>
              <p className="text-label text-slate-500">From the rate list</p>
            </div>
          ) : (
            <Field compact label="Trade" error={errors('trade')}>
              <Select aria-label={`Line ${n} trade`} value={l.trade} onChange={(e) => onChange({ trade: e.target.value as Trade })}>
                {TRADES.map((t) => (
                  <option key={t} value={t}>
                    {TRADE_LABEL[t]}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field compact label="Description" error={errors('description')}>
            <Input aria-label={`Line ${n} description`} value={l.description} maxLength={200} onChange={(e) => onChange({ description: e.target.value })} />
          </Field>
        </div>
        <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="mt-1" onClick={onRemove} />
      </div>
      <div className="grid grid-cols-2 gap-3 pl-8 sm:grid-cols-[7rem_8rem_10rem_minmax(0,1fr)] sm:items-start">
        <Field compact label="Quantity" error={errors('qty') && 'Enter the quantity'} hint={l.measures.length ? 'From the rows' : undefined}>
          <Input aria-label={`Line ${n} quantity`} inputMode="decimal" className="text-right tabular-nums" readOnly={l.measures.length > 0} value={l.qty} onChange={(e) => onChange({ qty: e.target.value })} />
        </Field>
        <Field compact label="Unit" error={errors('unit')}>
          {l.tradeRateId ? (
            <p className="pt-2 text-sm text-slate-700">{TRADE_UNIT_LABEL[l.unit]}</p>
          ) : (
            <Select aria-label={`Line ${n} unit`} value={l.unit} onChange={(e) => onChange({ unit: e.target.value as TradeUnit })}>
              {TRADE_UNITS.map((u) => (
                <option key={u} value={u}>
                  {TRADE_UNIT_LABEL[u]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field compact label="Rate" className="col-span-2 sm:col-span-1" error={errors('ratePaise') && 'Enter the rate'} hint={rateHint}>
          <MoneyInput align="right" aria-label={`Line ${n} rate`} value={l.ratePaise} onChange={(v) => onChange({ ratePaise: v })} />
        </Field>
        <div className="col-span-2 flex items-baseline justify-between gap-2 sm:col-span-1 sm:block sm:pt-6 sm:text-right">
          <span className="text-label text-slate-500 sm:hidden">Amount</span>
          <span className="text-sm font-semibold text-slate-900 tabular-nums" aria-label={`Line ${n} amount`}>
            {formatINR(amountPaise)}
          </span>
          <WorksLineMargin ratePaise={rate} costRatePaise={l.costRatePaise} />
        </div>
      </div>
      <ListNowNote className="pl-8" line={l} rate={rate} onUse={(ratePaise) => onChange({ ratePaise })} />
      <label className="flex items-start gap-2 pl-8 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5 size-4" aria-label={`Line ${n} optional`} checked={!!l.optional} onChange={(e) => onChange({ optional: e.target.checked })} />
        <span>
          Optional
          <span className="block text-label text-slate-500">Not in the total. Shown under "Optional, not included unless you ask"; added only if the client takes it at booking.</span>
        </span>
      </label>
      <div className="pl-8">
        {l.measuring ? (
          <MeasureRows label={`Line ${n}`} unit={l.unit} rows={l.measures} onChange={(measures) => {
            const total = measureTotals(l.unit, measures).totalMilli;
            onChange({ measures, ...(measures.length && total > 0n ? { qty: totalText(total) } : {}) });
          }} />
        ) : (
          <Button variant="ghost" size="sm" icon={Ruler} className="text-blue-700" aria-label={`Measure line ${n}`} onClick={() => onChange({ measuring: true, measures: l.measures.length ? l.measures : [emptyMeasure()] })}>
            Measure
          </Button>
        )}
      </div>
    </li>
  );
}

