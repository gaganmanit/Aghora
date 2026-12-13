import { bpsPct, can, formatINR, splitByStages, TIER_LABEL, type QuoteTier } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock, CalendarDays, Check, CircleX, Compass, CopyPlus, Download, Handshake, MapPin, Pencil, Ruler, Send, Share2, Star, ThumbsUp, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, apiDownload } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Button,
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
import { leadKey, quoteDisplayStatus, quoteKey, QUOTATIONS_PATH, QUOTES_KEY, SALES_ROOT, sqft, type LeadDetail, type QuoteDetail } from './types';

const STEPS = { approve: 'Approved', cancel: 'Cancelled' };
const statusOf = (s: string) => (s === 'posted' ? 'approved' : s);

export function QuotationDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: quoteKey(id), queryFn: () => api<QuoteDetail>(`/api/quotations/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={QUOTATIONS_PATH} backLabel="All quotations" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <QuoteView quote={q.data} />;
}

/** /quotations/new?leadId= */
export function NewQuotationPage({ leadId }: { leadId?: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={leadId ? `/leads/${leadId}` : QUOTATIONS_PATH}>{leadId ? 'Back to the lead' : 'All quotations'}</BackLink>}
        title="New quotation"
        description="Offer one, two or all three tiers on the same built-up area and mark the one you recommend; the client picks one."
      />
      <QuotationForm leadId={leadId} onSaved={(q) => void navigate({ to: '/quotations/$id', params: { id: q.id } })} onCancel={() => window.history.back()} />
    </div>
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
  const [converting, setConverting] = useState(false);
  const today = todayIst();
  const display = quoteDisplayStatus(quote, today);
  const limit = settings.data?.get('sales.manager_discount_limit_bps') as number | null | undefined;
  const canQuote = can(me.role, 'quotes.create');
  const isDraft = quote.status === 'draft';
  const open = quote.status === 'posted' && !quote.outcome && !quote.superseded;
  const needsOwner = (quote.status === 'submitted' || quote.status === 'verified') && quote.discountBps > 0 && (limit == null || quote.discountBps > limit);
  const accepted = quote.acceptedTier;
  const lead = useQuery({ queryKey: leadKey(quote.leadId), queryFn: () => api<LeadDetail>(`/api/leads/${quote.leadId}`), enabled: !!accepted && !quote.booking });

  const workflow = useWorkflowActions({
    docType: 'quotation',
    doc: { ...quote, amountPaise: quote.tiers.find((t) => t.tier === quote.recommendedTier)?.totalPaise, rules: { discountBps: quote.discountBps, discountLimitBps: limit ?? null } },
    only: quote.booking ? ['submit', 'approve', 'reject', 'discard'] : undefined,
    labels: { submit: 'Send for approval', cancel: 'Withdraw' },
    dialogs: { cancel: { title: 'Withdraw this quotation?', description: 'It stays on record as cancelled; the client should be told.', label: 'Reason', confirm: 'Withdraw', comment: true } },
  });

  const refresh = async (saved: QuoteDetail) => {
    qc.setQueryData(quoteKey(quote.id), saved);
    await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
  };
  const send = useMutation({ mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/send`, { method: 'POST', body: {} }), onSuccess: async (s) => (await refresh(s), toast.success('Marked as sent to the client')) });
  const revise = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/revise`, { method: 'POST', body: {} }),
    onSuccess: async (s) => {
      await refresh(s);
      toast.success(`Version ${s.version} started`);
      void navigate({ to: '/quotations/$id', params: { id: s.id } });
    },
  });

  if (editing) {
    return (
      <div>
        <PageHeader eyebrow={<BackLink to={QUOTATIONS_PATH}>All quotations</BackLink>} title={quote.version > 1 ? `Edit ${quote.docNo} v${quote.version}` : 'Edit draft quotation'} />
        <QuotationForm quote={quote} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </div>
    );
  }

  const title = quote.docNo ? `Quotation ${quote.docNo}${quote.version > 1 ? ` v${quote.version}` : ''}` : 'Draft quotation';
  const scheduleTier: QuoteTier = accepted ?? quote.recommendedTier;
  const scheduleTaxable = (quote.tiers.find((t) => t.tier === scheduleTier) ?? quote.tiers[0]!).taxablePaise;
  const many = quote.tiers.length > 1;
  const cols = quote.tiers.length === 1 ? 'md:grid-cols-2' : quote.tiers.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3';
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
            <span>{sqft(quote.builtUpSqft)}</span>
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
            <ProposalPdfButtons quote={quote} />
            {canQuote && quote.status === 'posted' && !quote.superseded && quote.outcome !== 'accepted' && (
              <Button variant="secondary" icon={CopyPlus} loading={revise.isPending} onClick={() => revise.mutate()}>
                Revise
              </Button>
            )}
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
            {accepted && !quote.booking && can(me.role, 'bookings.manage') && (
              <Button icon={Handshake} disabled={!lead.data} onClick={() => setConverting(true)}>
                Convert to booking
              </Button>
            )}
          </>
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <ErrorBanner error={send.error ?? revise.error} />

      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {needsOwner && (
          <Callout tone="info" title="Owner approval needed">
            <p>
              The deepest discount is {bpsPct(quote.discountBps)}
              {limit == null ? '; every discounted quotation is approved by the owner.' : `, above the ${bpsPct(limit)} managers may approve.`}
            </p>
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
          <Callout tone="danger" title="Declined by the client">
            <p>{quote.outcomeNote}</p>
          </Callout>
        )}
        {accepted && (
          <Callout tone="success" title={`Client accepted the ${TIER_LABEL[accepted]} tier`}>
            <p>
              {quote.outcomeNote ? `${quote.outcomeNote}. ` : ''}
              {quote.booking ? (
                <>
                  Booked as{' '}
                  <Link to="/bookings/$id" params={{ id: quote.booking.id }} className="font-medium underline">
                    {quote.booking.bookingNo}
                  </Link>
                  .
                </>
              ) : (
                'Convert it to open the project and the payment schedule.'
              )}
            </p>
          </Callout>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <section aria-label="Tier prices" className={cn('grid gap-4', cols)}>
            {quote.tiers.map((t) => {
              const st = tierStyle(t.tier);
              const isAccepted = accepted === t.tier;
              const isRec = !accepted && many && quote.recommendedTier === t.tier;
              return (
                <div key={t.tier} className={cn('overflow-hidden rounded-xl border bg-white shadow-card', isAccepted ? 'border-emerald-400 ring-2 ring-emerald-200' : isRec ? 'border-blue-400 ring-2 ring-blue-200' : 'border-slate-200')}>
                  <div className={cn('min-h-[4.75rem] border-b border-slate-200 px-4 py-3', isAccepted ? 'bg-emerald-50' : st.head)}>
                    <div className="flex items-center justify-between gap-2">
                      <TierChip tier={t.tier} />
                      {isAccepted && (
                        <span className="inline-flex items-center gap-1 text-label font-semibold text-emerald-700">
                          <Check className="size-3.5" aria-hidden="true" />
                          Accepted
                        </span>
                      )}
                      {isRec && (
                        <span className="inline-flex items-center gap-1 text-label font-semibold text-blue-700">
                          <Star className="size-3.5 fill-current" aria-hidden="true" />
                          Recommended
                        </span>
                      )}
                    </div>
                    {t.tagline && <p className="mt-1.5 text-label text-slate-600">{t.tagline}</p>}
                  </div>
                  <div className="p-4">
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">{formatINR(t.totalPaise).replace(/\.00$/, '')}</p>
                    <p className="text-label text-slate-500">incl. GST {bpsPct(quote.gstBps)}</p>
                    <dl className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-sm tabular-nums">
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Rate</dt>
                        <dd className="font-medium text-slate-900">
                          {t.ratePaise < t.listRatePaise && <span className="mr-1.5 text-label font-normal text-slate-400 line-through">{formatINR(t.listRatePaise).replace(/\.00$/, '')}</span>}
                          {formatINR(t.ratePaise).replace(/\.00$/, '')}/sq ft
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Construction</dt>
                        <dd>{formatINR(t.constructionPaise)}</dd>
                      </div>
                      {t.extrasPaise > 0 && (
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Extras</dt>
                          <dd>{formatINR(t.extrasPaise)}</dd>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <dt className="text-slate-500">CGST + SGST</dt>
                        <dd>{formatINR(t.cgstPaise + t.sgstPaise)}</dd>
                      </div>
                    </dl>
                  </div>
                </div>
              );
            })}
          </section>

          <Card flush title="Specifications" description={many ? 'What each offered tier includes, as quoted.' : `What ${TIER_LABEL[quote.tiers[0]!.tier]} includes, as quoted.`}>
            <div className="overflow-x-auto">
              <table className={cn('w-full border-collapse text-sm', many && 'min-w-[640px]')}>
                <thead>
                  <tr className="bg-slate-50 text-left">
                    <th scope="col" className="w-40 px-4 py-2.5 text-micro font-semibold tracking-wide text-slate-500 uppercase md:px-5">
                      Item
                    </th>
                    {quote.tiers.map((t) => (
                      <th key={t.tier} scope="col" className="px-3 py-2.5">
                        <TierChip tier={t.tier} />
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
                      {quote.tiers.map((t) => (
                        <td key={t.tier} className={cn('px-3 py-2.5 text-slate-700', accepted === t.tier ? 'bg-emerald-50/50' : many && !accepted && quote.recommendedTier === t.tier && 'bg-blue-50/40')}>
                          {t.specs.find((s) => s.label === label)?.value ?? '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {quote.extras.length > 0 && (
            <Card flush title="Extras" description={many ? 'Included in every tier offered.' : 'Included in the price.'}>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {quote.extras.map((x, i) => (
                    <tr key={i}>
                      <td className="px-4 py-2.5 text-slate-800 md:px-5">{x.description}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-500 tabular-nums">
                        {Number(x.qty).toLocaleString('en-IN')} {x.unit} × {formatINR(x.ratePaise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium whitespace-nowrap text-slate-900 tabular-nums md:px-5">{formatINR(x.amountPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card flush title="Payment schedule" description={`Amounts for the ${TIER_LABEL[scheduleTier]} tier${accepted ? ' the client accepted' : many ? ' (recommended)' : ''}, before GST.`}>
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
                { label: 'Built-up', icon: Ruler, value: sqft(quote.builtUpSqft), sub: quote.floors.map((f) => `${f.name} ${Number(f.areaSqft).toLocaleString('en-IN')}`).join(' · ') },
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
                      <QuoteStatusBadge quote={{ status: v.status, outcome: v.outcome, sentAt: null, validUntil: '9999-12-31' }} size="sm" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <DocHistory title="Timeline" history={quote.history} created={{ at: quote.createdAt, by: quote.createdByName }} stepLabels={STEPS} statusOf={statusOf} />
        </div>
      </div>

      {accepting && <AcceptDialog quote={quote} onClose={() => setAccepting(false)} onDone={refresh} />}
      {declining && <DeclineDialog quote={quote} onClose={() => setDeclining(false)} onDone={refresh} />}
      {converting && lead.data && <ConvertDrawer lead={lead.data} quote={quote} onClose={() => setConverting(false)} />}
    </div>
  );
}

function AcceptDialog({ quote, onClose, onDone }: { quote: QuoteDetail; onClose: () => void; onDone: (q: QuoteDetail) => Promise<void> }) {
  const [tier, setTier] = useState<QuoteTier>(quote.tiers.some((t) => t.tier === quote.recommendedTier) ? quote.recommendedTier : quote.tiers[0]!.tier);
  const [note, setNote] = useState('');
  const accept = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/accept`, { method: 'POST', body: { tier, note: note.trim() || null } }),
    onSuccess: async (s) => {
      await onDone(s);
      toast.success(`${TIER_LABEL[tier]} tier accepted`);
      onClose();
    },
  });
  return (
    <Dialog
      title="Which tier did the client choose?"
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
        <div role="radiogroup" aria-label="Tier" className={cn('grid gap-2', quote.tiers.length === 3 ? 'sm:grid-cols-3' : quote.tiers.length === 2 ? 'sm:grid-cols-2' : '')}>
          {quote.tiers.map((t) => (
            <button
              key={t.tier}
              type="button"
              role="radio"
              aria-checked={tier === t.tier}
              onClick={() => setTier(t.tier)}
              className={cn('rounded-lg border p-3 text-left transition-colors', tier === t.tier ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-slate-200 hover:bg-slate-50')}
            >
              <span className="flex items-center justify-between gap-2">
                <TierChip tier={t.tier} />
                {quote.tiers.length > 1 && quote.recommendedTier === t.tier && <span className="text-micro font-medium text-blue-700">Recommended</span>}
              </span>
              <p className="mt-1.5 font-semibold text-slate-900 tabular-nums">{formatINR(t.totalPaise).replace(/\.00$/, '')}</p>
            </button>
          ))}
        </div>
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={500} value={note} placeholder="e.g. Accepted on WhatsApp; signed copy to follow" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function DeclineDialog({ quote, onClose, onDone }: { quote: QuoteDetail; onClose: () => void; onDone: (q: QuoteDetail) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const decline = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/decline`, { method: 'POST', body: { reason: reason.trim() } }),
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
          <Button variant="danger" loading={decline.isPending} disabled={!reason.trim()} onClick={() => decline.mutate()}>
            Record decline
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={decline.error} />
        <Field label="What did the client say?">
          <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * Download the client proposal as the server's designed PDF, and share it (WhatsApp, mail…)
 * through the phone's share sheet where the browser can share files.
 */
export function ProposalPdfButtons({ quote }: { quote: QuoteDetail }) {
  const fetchPdf = async () => {
    const { blob, filename } = await apiDownload(`/api/quotations/${quote.id}/pdf`);
    return { blob, filename: filename ?? `Proposal-${quote.docNo?.replace(/\W+/g, '-') ?? 'draft'}.pdf` };
  };
  const onError = (e: unknown) => toast.error('Could not make the PDF', e instanceof ApiError ? e.message : 'Check your connection and try again.');
  const download = useMutation({
    mutationFn: async () => {
      const { blob, filename } = await fetchPdf();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onError,
  });
  const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] });
  const share = useMutation({
    mutationFn: async () => {
      const { blob, filename } = await fetchPdf();
      const file = new File([blob], filename, { type: 'application/pdf' });
      try {
        await navigator.share({ files: [file], title: `Construction proposal for ${quote.lead.name}` });
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        throw e;
      }
    },
    onError,
  });
  const draft = quote.status !== 'posted';
  return (
    <>
      <Button variant="secondary" icon={Download} loading={download.isPending} title={draft ? 'Marked DRAFT until approved' : undefined} onClick={() => download.mutate()}>
        {draft ? 'Preview PDF' : 'Download PDF'}
      </Button>
      {canShareFiles && !draft && (
        <Button variant="secondary" icon={Share2} loading={share.isPending} onClick={() => share.mutate()}>
          Share
        </Button>
      )}
    </>
  );
}
