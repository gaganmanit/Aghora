import { specification } from './proposal';
import { bpsPct, can, formatINR, LOST_REASON_LABEL, marginLabel, QUOTE_TIERS, splitByStages, TIER_LABEL, TRADE_LABEL, tradesOf, type LostReason, type QuotationKind, type QuoteTier } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock, CalendarDays, Check, CircleX, Compass, CopyPlus, Handshake, Hammer, Home, ListChecks, MapPin, Pencil, Printer, Ruler, ScrollText, Send, ThumbsUp, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Button,
  buttonClass,
  Callout,
  Card,
  cn,
  DetailList,
  Dialog,
  DocPageSkeleton,
  Field,
  formatDate,
  PageHeader,
  Textarea,
  toast,
} from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { ConvertDrawer } from './ConvertDrawer';
import { QuoteStatusBadge, TierChip, tierStyle } from './parts';
import { QuotationForm } from './QuotationForm';
import { WorksQuotationForm } from './WorksQuotationForm';
import { WorksLineMargin, WorksLinesView } from './WorksLines';
import { lostChoice, LostReasonPicker } from './LostReasons';
import { readPreview, rememberPreview, TierChoice } from './TierChoice';
import { QuotationChangesSection } from './QuotationChanges';
import { QuotationCompanyNotice } from './QuotationCompany';
import { QuotationPdfButton } from './pdf/QuotationPdfButton';
import { canShareQuote, QuotationShareButton } from './QuotationShare';
import { CopyNotes, CopyQuotationButton } from './CopyQuotation';
import { bookingBlockReason, isWorksQuote, leadKey, quoteDisplayStatus, quoteKey, QUOTATIONS_PATH, QUOTES_KEY, SALES_ROOT, sqft, type LeadDetail, type QuoteDetail } from './types';

const STEPS = { approve: 'Approved', cancel: 'Cancelled' };
const statusOf = (s: string) => (s === 'posted' ? 'approved' : s);

export function QuotationDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: quoteKey(id), queryFn: () => api<QuoteDetail>(`/api/quotations/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={QUOTATIONS_PATH} backLabel="All quotations" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <QuoteView key={q.data.id} quote={q.data} />;
}

/** /quotations/new?leadId= — Pass 11, 2b.3: first, what is being quoted. */
export function NewQuotationPage({ leadId, kind: initialKind }: { leadId?: string; kind?: QuotationKind }) {
  const navigate = useNavigate();
  // The whole-house quotation stays the default; trade works is one choice away.
  const [kind, setKind] = useState<QuotationKind>(initialKind ?? 'turnkey');
  const saved = (q: QuoteDetail) => void navigate({ to: '/quotations/$id', params: { id: q.id } });
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={leadId ? `/leads/${leadId}` : QUOTATIONS_PATH}>{leadId ? 'Back to the lead' : 'All quotations'}</BackLink>}
        title="New quotation"
        description={kind === 'works' ? 'Each kind of work with its quantity and rate: one trade, a few, or the whole house trade by trade.' : 'All three tiers are priced on the same built-up area; the client picks one.'}
      />
      <KindChoice value={kind} onChange={setKind} />
      {kind === 'turnkey' && <QuotationForm leadId={leadId} onSaved={saved} onCancel={() => window.history.back()} />}
      {kind === 'works' && <WorksQuotationForm leadId={leadId} onSaved={saved} onCancel={() => window.history.back()} />}
    </div>
  );
}

const KINDS: ReadonlyArray<{ kind: QuotationKind; title: string; text: string; icon: typeof Home }> = [
  { kind: 'turnkey', title: 'Whole house (three tiers)', text: 'Built-up area by floor, priced per sq ft in Essential, Smart and Premium.', icon: Home },
  { kind: 'works', title: 'Trade works (priced list)', text: 'Brickwork, painting, flooring or any mix of trades, each with quantity and rate.', icon: ListChecks },
];

function KindChoice({ value, onChange }: { value: QuotationKind; onChange: (k: QuotationKind) => void }) {
  return (
    <fieldset className="mb-5">
      <legend className="mb-2 text-base font-semibold text-slate-900">What are you quoting?</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {KINDS.map((k) => {
          const on = value === k.kind;
          return (
            <label key={k.kind} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border bg-white p-4 shadow-card transition-colors', on ? 'border-blue-500 ring-2 ring-blue-200' : 'border-slate-200 hover:border-blue-300')}>
              <input type="radio" name="quote-kind" className="mt-1 size-4 accent-blue-600" checked={on} onChange={() => onChange(k.kind)} />
              <k.icon className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block font-medium text-slate-900">{k.title}</span>
                <span className="block text-label text-slate-500">{k.text}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function QuoteView({ quote }: { quote: QuoteDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const settings = useSettings();
  const [editing, setEditing] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [declining, setDeclining] = useState(false);
  // Keep the chosen version open while a recovery lookup refreshes the page behind the drawer.
  const [converting, setConverting] = useState<QuoteDetail | null>(null);
  const today = todayIst();
  const works = isWorksQuote(quote) ? { ...quote, works: quote.works! } : null;
  const display = quoteDisplayStatus(quote, today);
  const limit = settings.data?.get('sales.manager_discount_limit_bps') as number | null | undefined;
  const canQuote = can(me.role, 'quotes.create');
  const isDraft = quote.status === 'draft';
  const open = quote.status === 'posted' && !quote.outcome && !quote.superseded;
  const needsOwner = (quote.status === 'submitted' || quote.status === 'verified') && quote.discountBps > 0 && (limit == null || quote.discountBps > limit);
  const accepted = quote.acceptedTier;
  const liveBooking = quote.booking?.stage !== 'cancelled' ? quote.booking : null;
  const conversionCandidate = can(me.role, 'bookings.manage') && !bookingBlockReason(quote);
  const [preview, setPreview] = useState<QuoteTier>(() => readPreview(quote.id) ?? 'smart');
  const scheduleTier = accepted ?? preview;
  const selectPreview = (tier: QuoteTier) => {
    setPreview(tier);
    rememberPreview(quote.id, tier);
  };
  const lead = useQuery({ queryKey: leadKey(quote.leadId), queryFn: () => api<LeadDetail>(`/api/leads/${quote.leadId}`), enabled: conversionCandidate });
  const canConvert = conversionCandidate && lead.data?.stage !== 'lost' && !lead.data?.bookings.some((b) => b.stage !== 'cancelled');

  const workflow = useWorkflowActions({
    docType: 'quotation',
    doc: { ...quote, amountPaise: works ? works.works.totalPaise : quote.tiers.find((t) => t.tier === 'smart')?.totalPaise, rules: { discountBps: quote.discountBps, discountLimitBps: limit ?? null } },
    only: liveBooking ? ['submit', 'approve', 'reject', 'discard'] : undefined,
    labels: { submit: 'Send for approval', cancel: 'Withdraw' },
    dialogs: { cancel: { title: 'Withdraw this quotation?', description: 'It stays on record as cancelled; the client should be told.', label: 'Reason', confirm: 'Withdraw', comment: true } },
  });

  const refresh = async (saved: QuoteDetail) => {
    qc.setQueryData(quoteKey(saved.id), saved);
    // A revision creates a new document. The predecessor remains visible in history.
    if (saved.id !== quote.id) await qc.invalidateQueries({ queryKey: quoteKey(quote.id) });
    await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
  };
  const send = useMutation({ mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/send`, { method: 'POST', body: {} }), onSuccess: async (s) => (await refresh(s), toast.success('Marked as sent to the client')) });
  const revise = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/revise`, { method: 'POST', body: {} }),
    onSuccess: async (s) => {
      rememberPreview(s.id, scheduleTier);
      await refresh(s);
      toast.success(`Version ${s.version} started`);
      void navigate({ to: '/quotations/$id', params: { id: s.id } });
    },
  });

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={QUOTATIONS_PATH}>All quotations</BackLink>} title={quote.version > 1 ? `Edit ${quote.docNo} v${quote.version}` : 'Edit draft quotation'} />
        {works ? (
          <WorksQuotationForm quote={quote} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
        ) : (
          <QuotationForm quote={quote} onSaved={(saved) => { setPreview(readPreview(saved.id) ?? preview); setEditing(false); }} onCancel={() => setEditing(false)} />
        )}
      </div>
    );
  }

  const title = quote.docNo ? `Quotation ${quote.docNo}${quote.version > 1 ? ` v${quote.version}` : ''}` : 'Draft quotation';
  const scheduleTaxable = works ? works.works.taxablePaise : quote.tiers.find((t) => t.tier === scheduleTier)?.taxablePaise ?? 0;
  const trades = works ? tradesOf(quote.lines ?? []) : [];
  const parts = splitByStages(scheduleTaxable, quote.stages);
  const specLabels = [...new Set(quote.tiers.flatMap((t) => t.specs.map((s) => s.label)))];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={QUOTATIONS_PATH}>All quotations</BackLink>}
        title={title}
        badge={<QuoteStatusBadge quote={quote} />}
        meta={
          <>
            <Link to="/leads/$id" params={{ id: quote.leadId }} className="font-medium text-slate-700 hover:text-blue-700 hover:underline">
              {quote.lead.name}
            </Link>
            <span aria-hidden="true">·</span>
            <span>{works ? `Trade works · ${quote.lines?.length ?? 0} ${quote.lines?.length === 1 ? 'line' : 'lines'}` : sqft(quote.builtUpSqft)}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatDate(quote.quoteDate)}</span>
          </>
        }
        actions={
          <>
            {isDraft && quote.createdBy === me.id && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit draft
              </Button>
            )}
            <QuotationPdfButton quote={quote} />
            {canQuote && canShareQuote(quote, today) && <QuotationShareButton quote={quote} />}
            {!works && (
              <Link to="/quotations/$id/agreement" params={{ id: quote.id }} className={buttonClass({ variant: 'secondary' })}>
                <ScrollText className="size-4" aria-hidden="true" />
                Agreement
              </Link>
            )}
            <Link to="/quotations/$id/print" params={{ id: quote.id }} className={buttonClass({ variant: 'secondary' })}>
              <Printer className="size-4" aria-hidden="true" />
              {quote.status === 'posted' ? 'Proposal' : 'Preview'}
            </Link>
            {canQuote && quote.status === 'posted' && !quote.superseded && quote.outcome !== 'accepted' && (
              <Button variant="secondary" icon={CopyPlus} loading={revise.isPending} onClick={() => revise.mutate()}>
                Revise
              </Button>
            )}
            {canQuote && works && quote.status !== 'cancelled' && <CopyQuotationButton quote={quote} />}
            {workflow.buttons}
            {canQuote && open && !quote.sentAt && (
              <Button icon={Send} loading={send.isPending} onClick={() => send.mutate()}>
                Mark sent
              </Button>
            )}
            {canQuote && open && quote.sentAt && (
              <>
                <Button variant="danger-soft" icon={CircleX} onClick={() => setDeclining(true)}>
                  Declined
                </Button>
                <Button icon={ThumbsUp} disabled={quote.validUntil < today} onClick={() => setAccepting(true)}>
                  Record acceptance
                </Button>
              </>
            )}
            {canConvert && (
              <Button icon={Handshake} disabled={!lead.data} onClick={() => setConverting(quote)}>
                Convert to booking
              </Button>
            )}
          </>
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <ErrorBanner error={send.error ?? revise.error} />

      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        <CopyNotes id={quote.id} />
        <QuotationCompanyNotice quote={quote} />
        {needsOwner && (
          <Callout tone="info" title="Owner approval needed">
            <p>
              The deepest discount is {bpsPct(quote.discountBps)}
              {limit == null ? '; every discounted quotation is approved by the owner.' : `, above the ${bpsPct(limit)} managers may approve.`}
            </p>
          </Callout>
        )}
        {(quote.status === 'submitted' || quote.status === 'verified') && quote.tiers.some((t) => t.costRatePaise !== undefined) && (
          <Callout tone="info" title="Margin on our cost (not printed)">
            <ul className="space-y-0.5">
              {quote.tiers.map((t) => (
                <li key={t.tier}>
                  {TIER_LABEL[t.tier]}: {marginLabel(t.ratePaise, t.costRatePaise ?? null)}
                </li>
              ))}
            </ul>
          </Callout>
        )}
        {quote.superseded && quote.newerVersionId && (
          <Callout tone="info" title="A newer version exists">
            <p>
              This version is kept for the record.{' '}
              <Link to="/quotations/$id" params={{ id: quote.newerVersionId }} className="font-medium underline">
                Open the latest version
              </Link>
            </p>
          </Callout>
        )}
        {display === 'expired' && (
          <Callout tone="warning" title={`Expired on ${formatDate(quote.validUntil)}`}>
            <p>Revise it to quote current rates with a new validity date.</p>
          </Callout>
        )}
        {quote.outcome === 'declined' && quote.outcomeNote && (
          <Callout tone="danger" title={quote.declineReasonCode ? `Declined by the client: ${LOST_REASON_LABEL[quote.declineReasonCode]}` : 'Declined by the client'}>
            <p>{quote.outcomeNote}</p>
          </Callout>
        )}
        {(accepted || (works && quote.outcome === 'accepted')) && (
          <Callout tone="success" title={accepted ? `Client accepted the ${TIER_LABEL[accepted]} tier` : `Client accepted the trade works, ${formatINR(works!.works.totalPaise)}`}>
            <p>
              {quote.outcomeNote ? `${quote.outcomeNote}. ` : ''}
              {quote.booking ? (
                <>
                  {quote.booking.stage === 'cancelled' ? 'Cancelled booking ' : 'Booked as '}
                  <Link to="/bookings/$id" params={{ id: quote.booking.id }} className="font-medium underline">
                    {quote.booking.bookingNo}
                  </Link>
                  .
                </>
              ) : (
                canConvert ? 'Convert it to open the project and the payment schedule.' : 'Acceptance is recorded on this quotation.'
              )}
            </p>
          </Callout>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <QuotationChangesSection id={quote.id} revised={!!quote.parentId} />
          {works ? <WorksLinesView quote={works} /> : <>
          <section aria-label="Tier prices" className="space-y-2">
            {!accepted && <p className="text-sm text-slate-600" id="preview-hint">Choose a tier to compare payment stages. Client acceptance is recorded separately.</p>}
            <div role={accepted ? undefined : 'radiogroup'} aria-label={accepted ? undefined : 'Preview tier'} aria-describedby={accepted ? undefined : 'preview-hint'} className="grid gap-4 md:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
            {quote.tiers.map((t) => {
              const st = tierStyle(t.tier);
              const isAccepted = accepted === t.tier;
              return (
                <div key={t.tier} className={cn('relative min-w-0 overflow-hidden rounded-xl border bg-white shadow-card', isAccepted ? 'border-emerald-400 ring-2 ring-emerald-200' : scheduleTier === t.tier ? 'border-blue-500 ring-2 ring-blue-200' : 'border-slate-200 hover:border-blue-300')}>
                  <div className={cn('min-h-[4.75rem] border-b border-slate-200 px-4 py-3', isAccepted ? 'bg-emerald-50' : st.head)}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {accepted ? <TierChip tier={t.tier} /> : <TierChoice tier={t.tier} selected={scheduleTier} onChange={selectPreview} />}
                      {isAccepted && (
                        <span className="inline-flex items-center gap-1 text-label font-semibold text-emerald-700">
                          <Check className="size-3.5" aria-hidden="true" />
                          Accepted
                        </span>
                      )}
                    </div>
                    {t.tagline && <p className="mt-1.5 text-label text-slate-600">{t.tagline}</p>}
                  </div>
                  <div className="p-4">
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums wrap-anywhere">{formatINR(t.totalPaise).replace(/\.00$/, '')}</p>
                    <p className="text-label text-slate-500">incl. GST {bpsPct(quote.gstBps)}</p>
                    <dl className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-sm tabular-nums [&_dd]:ml-auto [&_dd]:max-w-full [&_dd]:text-right [&_dd]:wrap-anywhere">
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt className="text-slate-500">Rate</dt>
                        <dd className="font-medium text-slate-900">
                          {t.ratePaise < t.listRatePaise && <span className="mr-1.5 text-label font-normal text-slate-400 line-through">{formatINR(t.listRatePaise).replace(/\.00$/, '')}</span>}
                          {formatINR(t.ratePaise).replace(/\.00$/, '')}/sq ft
                        </dd>
                      </div>
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt className="text-slate-500">Construction</dt>
                        <dd>{formatINR(t.constructionPaise)}</dd>
                      </div>
                      {t.extrasPaise > 0 && (
                        <div className="flex flex-wrap justify-between gap-x-2">
                          <dt className="text-slate-500">Extras</dt>
                          <dd>{formatINR(t.extrasPaise)}</dd>
                        </div>
                      )}
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <dt className="text-slate-500">CGST + SGST</dt>
                        <dd>{formatINR(t.cgstPaise + t.sgstPaise)}</dd>
                      </div>
                    </dl>
                    {t.costRatePaise !== undefined && (
                      <p className="mt-3 border-t border-dashed border-slate-200 pt-2 text-label text-slate-600" title="Shown to owners and managers only. Never printed.">
                        {marginLabel(t.ratePaise, t.costRatePaise)}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
            </div>
          </section>

          <Card flush title="Specifications" description="What each tier includes, as quoted.">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left">
                    <th scope="col" className="w-40 px-4 py-2.5 text-micro font-semibold tracking-wide text-slate-500 uppercase md:px-5">
                      Item
                    </th>
                    {QUOTE_TIERS.map((t) => (
                      <th key={t} scope="col" className="px-3 py-2.5">
                        <TierChip tier={t} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {specLabels.map((label) => (
                    <tr key={label} className="align-top">
                      <th scope="row" className="px-4 py-2.5 text-left font-medium text-slate-700 md:px-5">
                        {label}
                      </th>
                      {QUOTE_TIERS.map((t) => (
                        <td key={t} className={cn('px-3 py-2.5 whitespace-pre-line text-slate-700', accepted === t && 'bg-emerald-50/50')}>
                          {specification(quote.tiers.find((x) => x.tier === t)?.specs ?? [], label)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {quote.extras.length > 0 && (
            <Card flush title="Extras" description="Included in every tier.">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {quote.extras.map((x, i) => (
                    <tr key={i}>
                      <td className="px-4 py-2.5 text-slate-800 md:px-5">{x.description}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-500 tabular-nums">
                        {Number(x.qty).toLocaleString('en-IN')} {x.unit} × {formatINR(x.ratePaise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium whitespace-nowrap text-slate-900 tabular-nums md:px-5">
                        {formatINR(x.amountPaise)}
                        {x.tradeRateId && <WorksLineMargin ratePaise={x.ratePaise} costRatePaise={x.costRatePaise} show />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          </>}

          <Card flush title="Payment schedule" description={works ? 'Amounts before GST.' : `Amounts for the ${TIER_LABEL[scheduleTier]} tier, before GST.`}>
            <ol className="divide-y divide-slate-100 text-sm">
              {quote.stages.map((s, i) => (
                <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5 md:px-5">
                  <span className="text-slate-800">
                    <span className="mr-2 inline-block w-5 text-slate-400 tabular-nums">{i + 1}.</span>
                    {s.name}
                  </span>
                  <span className="flex items-center gap-6 tabular-nums">
                    <span className="text-slate-500">{bpsPct(s.bps)}</span>
                    <span className="w-32 text-right font-medium text-slate-900">{formatINR(parts[i]!)}</span>
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              columns={2}
              items={[
                { label: 'Client', icon: UserRound, value: quote.lead.name, sub: quote.lead.phone },
                works
                  ? { label: 'Work', icon: Hammer, value: `${trades.length} ${trades.length === 1 ? 'trade' : 'trades'}`, sub: trades.map((t) => TRADE_LABEL[t]).join(' · ') }
                  : { label: 'Built-up', icon: Ruler, value: sqft(quote.builtUpSqft), sub: quote.floors.map((f) => `${f.name} ${Number(f.areaSqft).toLocaleString('en-IN')}`).join(' · ') },
                quote.siteLocation && { label: 'Site', icon: MapPin, value: quote.siteLocation, sub: [quote.plotAreaSqft && `Plot ${sqft(quote.plotAreaSqft)}`, quote.plotDimensions].filter(Boolean).join(' · ') || undefined },
                quote.facing && { label: 'Facing', icon: Compass, value: quote.facing },
                { label: 'Quoted on', icon: CalendarDays, value: formatDate(quote.quoteDate) },
                { label: 'Valid until', icon: CalendarClock, value: formatDate(quote.validUntil), sub: display === 'expired' ? 'Expired' : undefined },
                quote.notes && { label: 'Note for the approver', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{quote.notes}</span>, wide: true },
              ]}
            />
          </Card>
          {quote.versions.length > 1 && (
            <Card title="Versions" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {quote.versions.map((v) => (
                  <li key={v.id}>
                    <Link
                      to="/quotations/$id"
                      params={{ id: v.id }}
                      className={cn('flex items-center justify-between gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-slate-50 md:px-5', v.id === quote.id && 'bg-blue-50/60')}
                    >
                      <span className="font-medium text-slate-900">
                        Version {v.version}
                        <span className="ml-2 text-label font-normal text-slate-500">{formatDate(v.quoteDate)}</span>
                      </span>
                      <QuoteStatusBadge quote={{ status: v.status, outcome: v.outcome, sentAt: v.sentAt ?? null, validUntil: v.validUntil ?? '9999-12-31' }} size="sm" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <DocHistory title="Timeline" history={quote.history} created={{ at: quote.createdAt, by: quote.createdByName }} stepLabels={STEPS} statusOf={statusOf} />
        </div>
      </div>

      {accepting && <AcceptDialog initialTier={scheduleTier} quote={quote} onClose={() => setAccepting(false)} onDone={refresh} />}
      {declining && <DeclineDialog quote={quote} onClose={() => setDeclining(false)} onDone={refresh} />}
      {converting && lead.data && <ConvertDrawer lead={lead.data} quote={converting} onClose={() => setConverting(null)} />}
    </div>
  );
}

function AcceptDialog({ quote, initialTier, onClose, onDone }: { quote: QuoteDetail; initialTier: QuoteTier; onClose: () => void; onDone: (q: QuoteDetail) => Promise<void> }) {
  const [tier, setTier] = useState<QuoteTier>(initialTier);
  const [note, setNote] = useState('');
  // Pass 11, 2b.6: a works quotation is accepted whole, with no tier.
  const works = isWorksQuote(quote) ? quote.works : null;
  const accept = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/accept`, { method: 'POST', body: { ...(works ? {} : { tier }), note: note.trim() || null } }),
    onSuccess: async (s) => {
      await onDone(s);
      toast.success(works ? 'Trade works accepted' : `${TIER_LABEL[tier]} tier accepted`);
      onClose();
    },
  });
  return (
    <Dialog
      title={works ? 'Did the client accept the quotation?' : 'Which tier did the client choose?'}
      description="The lead moves to Negotiation; convert it to a booking when the agreement is ready."
      onClose={onClose}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={ThumbsUp} loading={accept.isPending} onClick={() => accept.mutate()}>
            Record acceptance
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={accept.error} />
        {works ? (
          <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
            The client accepts the whole priced list: {quote.lines?.length ?? 0} {quote.lines?.length === 1 ? 'line' : 'lines'},{' '}
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(works.totalPaise)}</span> with GST.
          </p>
        ) : (
          <div role="radiogroup" aria-label="Tier" className="grid gap-2 sm:grid-cols-3">
            {quote.tiers.map((t) => (
              <div key={t.tier} className={cn('relative flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 transition-colors sm:block', tier === t.tier ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-slate-200 hover:bg-slate-50')}>
                <TierChoice tier={t.tier} selected={tier} onChange={setTier} group="accept" />
                <p className="font-semibold text-slate-900 tabular-nums sm:mt-1.5">{formatINR(t.totalPaise).replace(/\.00$/, '')}</p>
              </div>
            ))}
          </div>
        )}
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={500} value={note} placeholder="e.g. Accepted on WhatsApp; signed copy to follow" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function DeclineDialog({ quote, onClose, onDone }: { quote: QuoteDetail; onClose: () => void; onDone: (q: QuoteDetail) => Promise<void> }) {
  const [code, setCode] = useState<LostReason | ''>('');
  const [note, setNote] = useState('');
  const choice = lostChoice(code, note);
  const decline = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/decline`, { method: 'POST', body: { reasonCode: choice!.reasonCode, reason: choice!.reason ?? null } }),
    onSuccess: async (s) => {
      await onDone(s);
      toast.success('Recorded as declined');
      onClose();
    },
  });
  return (
    <Dialog
      tone="danger"
      title="Client declined this quotation?"
      description="Revise it with new prices, or mark the lead lost from the lead page."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={decline.isPending} disabled={!choice} onClick={() => decline.mutate()}>
            Record decline
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={decline.error} />
        <LostReasonPicker legend="Why did the client decline?" code={code} onCode={setCode} note={note} onNote={setNote} maxLength={500} />
      </div>
    </Dialog>
  );
}
