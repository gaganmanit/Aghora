import {
  agreementAmounts,
  agreementDraftSchema,
  bpsPct,
  can,
  defaultAgreement,
  formatINR,
  splitByStages,
  TIER_LABEL,
  type AgreementDraft,
  type AgreementState,
  type QuoteTier,
} from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { Download, Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, meQuery, useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, Card, DocPageSkeleton, Field, Input, PageHeader, Select, Tabs, toast } from '../../components/ui';
import { docSettings, useSettings, type DocSettings } from '../../masterData';
import { AgreementDetails, AgreementPreview, PriceItems, Sections } from './AgreementFields';
import { agreementsKey } from './AgreementsPage';
import { fieldErrors } from './form';
import { SignedDownloadButton } from './SignedAgreement';
import { readPreview } from './TierChoice';
import { AGREEMENTS_PATH, SALES_ROOT, sqft, type QuoteDetail } from './types';

type Tab = 'pricing' | 'sections' | 'details' | 'preview' | 'history';
const tabs = [
  { id: 'pricing', label: 'Pricing' },
  { id: 'sections', label: 'Sections' },
  { id: 'details', label: 'Details' },
  { id: 'preview', label: 'Preview' },
  { id: 'history', label: 'History' },
] as const;
const agreementUrl = (id: string) => '/api/quotations/' + id + '/agreement';
const agreementKey = (id: string) => [...SALES_ROOT, 'agreement', id] as const;
type RecordData = AgreementState & { currentQuote: QuoteDetail; quoteSnapshot: QuoteDetail };
const getAgreement = (id: string, revision?: number) => api<RecordData>(agreementUrl(id) + (revision ? '?revision=' + revision : ''));

function initialDraft(record: RecordData, settings: DocSettings) {
  const q = record.currentQuote;
  if (record.draft) return record.stale && record.editable && q.acceptedTier ? { ...record.draft, tier: q.acceptedTier } : record.draft;
  const draft = defaultAgreement(q.acceptedTier ?? readPreview(q.id) ?? 'smart');
  draft.details.office = settings.companyAddress;
  draft.details.gstin = settings.companyGstin ?? '';
  draft.details.site = q.siteLocation ?? q.lead.location ?? '';
  return draft;
}

function canPrint(q: QuoteDetail, draft: AgreementDraft) {
  return q.status === 'posted' && q.outcome === 'accepted' && q.acceptedTier === draft.tier && !q.superseded;
}

const accessDenied = (error: unknown) => error instanceof ApiError &&
  ([401, 403, 404].includes(error.status) || error.code === 'AGREEMENT_OPERATOR_CHANGED');
const officeAccessRemoved = new ApiError(403, 'FORBIDDEN', 'Agreement access is unavailable for this account.');
const correctAgreement = (record: RecordData | undefined, id: string) => !!record && record.currentQuote?.id === id && record.quoteSnapshot?.id === id;
// Saved revisions are immutable. Include live authority/status fields separately from
// commercial basis so a booking or withdrawal never silently adopts local terms.
const agreementIdentity = (record: RecordData) => JSON.stringify({
  id: record.currentQuote.id, snapshotId: record.quoteSnapshot.id, basis: record.basis, revision: record.revision,
  draft: record.draft, editable: record.editable, stale: record.stale, signed: !!record.signedCopyOnFile,
  status: record.currentQuote.status, outcome: record.currentQuote.outcome, acceptedTier: record.currentQuote.acceptedTier,
  superseded: record.currentQuote.superseded, booking: record.currentQuote.booking,
});

export function AgreementPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const session = useMe();
  const me = session.data;
  // Only this mounted page retains the opening record/operator and the editor's
  // local state. Denied content is never rendered or written to browser storage.
  const retained = useRef<{ id: string; record: RecordData; operator: SessionUser; settings: DocSettings } | null>(null);
  if (retained.current?.id !== id) retained.current = null;
  const [denied, setDenied] = useState<unknown>(null);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [confirmed, setConfirmed] = useState(0);
  const changedOperator = !!me && !!retained.current && retained.current.operator.id !== me.id;
  const result = useQuery({
    queryKey: agreementKey(id), queryFn: () => getAgreement(id),
    enabled: !denied && !changedOperator && me?.role !== 'supervisor',
    retry: false, refetchOnMount: 'always', refetchOnWindowFocus: false,
  });
  const operatorError = changedOperator ? new ApiError(409, 'AGREEMENT_OPERATOR_CHANGED', 'The signed-in account changed. Return with the account that started this edit.') : null;
  const hardError = accessDenied(result.error) ? result.error : accessDenied(session.error) ? session.error
    : denied || (me?.role === 'supervisor' ? officeAccessRemoved : operatorError);
  const hide = (error: unknown) => {
    qc.removeQueries({ queryKey: agreementKey(id), exact: true });
    setDenied(error);
  };
  useEffect(() => {
    if (hardError) {
      // Preserve the editor instance in memory but purge its shared query cache.
      setDenied((error: unknown) => error || hardError);
      qc.removeQueries({ queryKey: agreementKey(id), exact: true });
    }
  }, [result.error, result.data, hardError, qc, id]);
  const check = async (): Promise<RecordData> => {
    setChecking(true); setCheckError(null);
    try {
      // Refresh the shared identity query as well as the document. A plain /me
      // request leaves an earlier query.error in place and cannot restore access.
      const active = await qc.fetchQuery({ ...meQuery, staleTime: 0 });
      if (active.role === 'supervisor') throw officeAccessRemoved;
      const memory = retained.current;
      if (memory && active.id !== memory.operator.id) throw new ApiError(409, 'AGREEMENT_OPERATOR_CHANGED', 'The signed-in account changed. Return with the account that started this edit.');
      const latest = await getAgreement(id);
      if (!correctAgreement(latest, id)) throw new ApiError(409, 'AGREEMENT_IDENTITY', 'The saved agreement could not be confirmed. Your local terms are kept.');
      if (hardError && memory && agreementIdentity(latest) !== agreementIdentity(memory.record)) {
        throw new ApiError(409, 'AGREEMENT_CHANGED', 'The saved agreement changed while access was unavailable. Open its latest revision from All agreements.');
      }
      qc.setQueryData(agreementKey(id), latest);
      setDenied(null);
      setConfirmed(value => value + 1);
      return latest;
    } catch (error) {
      if (accessDenied(error)) hide(error);
      else if (hardError) qc.removeQueries({ queryKey: agreementKey(id), exact: true });
      setCheckError(error);
      throw error;
    } finally { setChecking(false); }
  };
  if (!retained.current && me && !session.error && !settings.isPending && result.data && !result.error
    && !result.isFetching && result.isFetchedAfterMount && !hardError && correctAgreement(result.data, id)) {
    retained.current = { id, record: result.data, operator: me, settings: docSettings(settings.data) };
  }
  const memory = retained.current;
  const hidden = !!hardError || !me;
  const unavailable = hardError || (!memory && result.error);
  const recovery = unavailable ? <div className="space-y-3">
    <DocLoadError error={unavailable} backTo="/agreements" backLabel="All agreements" />
    <ErrorBanner error={checkError} />
    <Button variant="secondary" onClick={() => { void check().catch(() => {}); }} loading={checking}>Check agreement</Button>
  </div> : null;
  if (!memory) {
    if (recovery) return recovery;
    if (result.data && !result.isFetching && !correctAgreement(result.data, id)) return <DocLoadError error={new ApiError(409, 'AGREEMENT_IDENTITY', 'The saved agreement could not be confirmed. Reopen it from All agreements.')} backTo="/agreements" backLabel="All agreements" />;
    return <DocPageSkeleton />;
  }
  return <>
    {recovery}
    <AgreementEditor key={id} initial={result.data ?? memory.record} settings={settings.data ? docSettings(settings.data) : memory.settings}
      allowed={!!me && can(me.role, 'quotes.create')} operator={me ?? memory.operator}
      readError={result.error || session.error} fetching={result.isFetching || session.isFetching || checking}
      hidden={hidden} confirmed={confirmed} onCheck={check} onDenied={hide} onBaseline={(record) => { if (retained.current?.id === id) retained.current.record = record; }} />
  </>;
}

/** Keep the base revision pinned during editing. Background fetches must never replace unsaved terms. */
function AgreementEditor({ initial, settings, allowed, operator, readError, fetching, hidden, confirmed, onCheck, onDenied, onBaseline }: {
  initial: RecordData; settings: DocSettings; allowed: boolean; operator: SessionUser; readError: unknown;
  fetching: boolean; hidden: boolean; confirmed: number; onCheck: () => Promise<RecordData>; onDenied: (error: unknown) => void; onBaseline: (record: RecordData) => void;
}) {
  const qc = useQueryClient();
  const [record, setRecord] = useState(initial);
  useEffect(() => { onBaseline(record); }, [record, onBaseline]);
  const [operatorId] = useState(operator.id);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [reviewed, setReviewed] = useState<RecordData | null>(null);
  const [draft, setDraft] = useState(() => initialDraft(initial, settings));
  const [tried, setTried] = useState(false);
  const [earlier, setEarlier] = useState('');
  const [tab, setTab] = useState<Tab>(initial.editable && allowed ? 'pricing' : 'preview');
  const [changed, setChanged] = useState(false);
  const [previous, setPrevious] = useState<RecordData | null>(null);
  const current = record.currentQuote;
  const id = current.id;
  const sameSaved = correctAgreement(initial, id) && agreementIdentity(initial) === agreementIdentity(record);
  const operatorChanged = operator.id !== operatorId;
  const blocked = !!readError || fetching || needsCheck || !sameSaved || operatorChanged;
  const assertCurrent = () => {
    const state = qc.getQueryState<RecordData>(agreementKey(id));
    if (blocked || !state || state.error || state.isInvalidated || state.fetchStatus !== 'idle' || !state.data || agreementIdentity(state.data) !== agreementIdentity(record)) {
      throw new ApiError(409, 'AGREEMENT_CHECK_REQUIRED', 'Check the saved agreement before continuing. Your local terms are kept.');
    }
  };
  const failed = (error: unknown) => {
    if (accessDenied(error)) onDenied(error);
    else if (!(error instanceof ApiError) || error.status !== 422) setNeedsCheck(true);
  };
  const shown = previous ?? record;
  const frozen = !!previous || !record.editable;
  const editable = allowed && !frozen;
  const quote = frozen && shown.draft ? { ...current, ...shown.quoteSnapshot, docNo: shown.quoteSnapshot.docNo ?? current.docNo } : current;
  const view = previous?.draft ?? draft;
  const tier = quote.tiers.find((t) => t.tier === view.tier)!;
  const wording = { quote, tier };
  const valid = agreementDraftSchema.safeParse(draft);
  const errors = tried ? fieldErrors(valid.error) : {};
  const amounts = (() => {
    try {
      return agreementAmounts(tier.taxablePaise, quote.gstBps, view.items);
    } catch {
      return null;
    }
  })();
  const signed = !previous && record.signedCopyOnFile && current.booking;
  const printable = (state:RecordData) => !state.signedCopyOnFile && !state.stale && !!state.draft && canPrint(state.currentQuote,state.draft)
    && (state.editable || state.currentQuote.booking?.stage === 'pre_booking');
  const ready = !changed && !previous && printable(record);
  const changes = changed || !record.draft || record.stale;
  const save = useMutation({
    mutationFn: async (next: AgreementDraft) => {
      assertCurrent();
      const saved = await api<RecordData>(agreementUrl(id), { method: 'PUT', body: { basis: record.basis, revision: record.revision, draft: next, expectedOperatorId: operatorId } });
      if (!correctAgreement(saved, id)) throw new ApiError(409, 'AGREEMENT_IDENTITY', 'The saved agreement could not be confirmed. Your local terms are kept.');
      return saved;
    },
    onError: (error) => { failed(error); window.scrollTo({ top: 0, behavior: 'smooth' }); },
    onSuccess: (saved) => {
      setRecord(saved);
      setDraft(saved.draft!);
      setChanged(false);
      setTried(false);
      setNeedsCheck(false);
      setReviewed(null);
      qc.setQueryData(agreementKey(id), saved);
      void qc.invalidateQueries({ queryKey: agreementsKey });
      toast.success('Agreement saved · Revision ' + saved.revision);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
  });
  const historic = useMutation({
    mutationFn: (revision: number) => { assertCurrent(); return getAgreement(id, revision); },
    onError: failed,
    onSuccess: (data) => {
      setPrevious(data);
      setTab('preview');
      window.scrollTo({ top: 0 });
    },
  });
  const exportMounted = useRef(true), exportEpoch = useRef(0);
  const actorIdentity = (actor: SessionUser | undefined) => JSON.stringify(actor ? [actor.id, actor.active, actor.role, [...actor.projectIds].sort()] : null);
  const exportContext = JSON.stringify([actorIdentity(operator), hidden, blocked, agreementIdentity(initial), previous?.revision, changed]);
  const exportPrevious = useRef(exportContext);
  if (exportPrevious.current !== exportContext) { exportPrevious.current = exportContext; exportEpoch.current++; }
  useEffect(() => { exportMounted.current = true; return () => { exportMounted.current = false; exportEpoch.current++; }; }, []);
  const download = useMutation({
    mutationFn: async () => {
      const epoch = exportEpoch.current, token = getTokens()?.accessToken;
      const openingActor = actorIdentity(qc.getQueryData<SessionUser>(ME_KEY));
      const changedAccess = () => new ApiError(409, 'AGREEMENT_OPERATOR_CHANGED', 'The account or agreement access changed. Check the agreement before downloading.');
      const guard = () => {
        if (!exportMounted.current || epoch !== exportEpoch.current || token !== getTokens()?.accessToken || actorIdentity(qc.getQueryData<SessionUser>(ME_KEY)) !== openingActor) throw changedAccess();
        assertCurrent();
      };
      const confirmOperator = async () => {
        guard();
        const active = await api<SessionUser>('/api/me');
        guard();
        if (!active.active || active.role === 'supervisor') throw officeAccessRemoved;
        if (active.id !== operatorId || actorIdentity(active) !== openingActor) throw changedAccess();
      };
      const validate = (latest: RecordData) => {
        if (!correctAgreement(latest, id)) throw new ApiError(409, 'AGREEMENT_IDENTITY', 'The saved agreement could not be confirmed.');
        if (!latest.draft || latest.revision !== shown.revision || (!previous && latest.basis !== record.basis)) {
          throw new ApiError(409, 'AGREEMENT_CONFLICT', 'The agreement or quotation changed. Reload to review the latest revision.');
        }
        if ((ready && !printable(latest)) || (!previous && latest.signedCopyOnFile)) {
          throw new ApiError(409, 'AGREEMENT_CHANGED', 'The approval or package changed. Reopen the agreement before printing.');
        }
      };
      try {
        guard();
        const renderer = await import('./pdf/agreementPdf').catch(() => {
          throw new ApiError(0, 'PDF_MODULE', 'PDF tools could not load. Reload the agreement and retry.');
        });
        guard(); await confirmOperator();
        const latest = await getAgreement(id, previous?.revision);
        guard(); validate(latest);
        const source = previous || !latest.editable
          ? { ...latest.currentQuote, ...latest.quoteSnapshot, docNo: latest.quoteSnapshot.docNo ?? latest.currentQuote.docNo }
          : latest.currentQuote;
        const pdf = await renderer.buildAgreementPdf(source, latest.draft!, latest.revision, ready);
        // Rendering may take long enough for withdrawal, execution or an account switch.
        guard(); await confirmOperator();
        const final = await getAgreement(id, previous?.revision);
        guard(); validate(final);
        if (agreementIdentity(final) !== agreementIdentity(latest)) {
          throw new ApiError(409, 'AGREEMENT_CHANGED', 'The saved agreement changed during PDF preparation. Check its current revision before downloading.');
        }
        await pdf.save(renderer.agreementPdfFilename(source, latest.revision), { returnPromise: true });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(0, 'AGREEMENT_PDF', 'Could not load or save the agreement PDF. Check your connection and retry.');
      }
    },
    onError: error => { if (exportMounted.current) failed(error); },
  });
  const check = useMutation({
    mutationFn: onCheck,
    onSuccess: (latest) => {
      if (agreementIdentity(latest) === agreementIdentity(record)) { setNeedsCheck(false); setReviewed(null); }
      else { setNeedsCheck(true); setReviewed(latest); }
    },
    onError: failed,
  });
  useEffect(() => {
    if (!confirmed || hidden || operatorChanged) return;
    // A completed check replaces an earlier failed-action message. Keep a newer
    // saved revision explicit rather than showing an old Save failure as current.
    save.reset(); download.reset(); historic.reset();
    setNeedsCheck(!sameSaved);
    setReviewed(sameSaved ? null : initial);
  }, [confirmed]);
  const busy = save.isPending || download.isPending || historic.isPending || check.isPending;
  useBlocker({ shouldBlockFn: () => changed && !window.confirm('Discard unsaved agreement changes?'), enableBeforeUnload: changed });

  const update = (patch: Partial<AgreementDraft>) => {
    setDraft({ ...draft, ...patch });
    setChanged(true);
    if (download.error) download.reset();
  };
  const saveDraft = () => {
    setTried(true);
    if (!valid.success || !amounts) window.scrollTo({ top: 0, behavior: 'smooth' });
    if (!valid.success) {
      const path = valid.error.issues[0]?.path[0];
      setTab(path === 'details' ? 'details' : path === 'segments' ? 'sections' : 'pricing');
    } else if (!amounts) setTab('pricing');
    else save.mutate(valid.data);
  };
  const props = { draft, update, errors };
  const parts = amounts ? splitByStages(amounts.taxablePaise, quote.stages) : [];
  const priceRows: [string, number][] = [
    ['Quoted before GST', tier.taxablePaise],
    ...(amounts
      ? ([
          ['Negotiated changes', amounts.adjustmentPaise],
          ['Agreed before GST', amounts.taxablePaise],
          ['GST ' + bpsPct(quote.gstBps), amounts.gstPaise],
          ...(amounts.roundOffPaise ? [['Rounding', amounts.roundOffPaise]] : []),
        ] as [string, number][])
      : []),
  ];
  const total = amounts ? formatINR(amounts.totalPaise) : '—';
  const noContract = frozen && !shown.draft;
  const firstListed = record.history.at(-1)?.revision ?? 1;
  const earlierNumber = Number(earlier);
  const canOpenEarlier = Number.isInteger(earlierNumber) && earlierNumber >= 1 && earlierNumber < firstListed;
  // All hooks and local fields remain mounted, but denied/foreign-account terms
  // have no DOM representation. Only the page's explicit fresh check can reveal them.
  if (hidden) return null;
  return (
    <div className="space-y-4">
      <PageHeader
        flush
        title="Home Construction Agreement"
        eyebrow={<BackLink to={'/quotations/' + id}>Back to quotation</BackLink>}
        meta={
          <>
            <span className="font-medium text-slate-800">{quote.lead.name}</span> · {quote.docNo ?? 'Draft quotation'} v{quote.version} ·{' '}
            {sqft(quote.builtUpSqft)} · {shown.revision ? 'Revision ' + shown.revision : signed ? 'Signed copy' : noContract ? 'No saved revision' : 'New agreement'}
            {changed && <span className="text-amber-700">Unsaved changes</span>}
          </>
        }
        actions={
          <>
            <Link to={AGREEMENTS_PATH} className="px-2 text-sm font-medium text-blue-700 hover:underline">
              All agreements
            </Link>
            {signed && !blocked && <SignedDownloadButton bookingId={signed.id} bookingNo={signed.bookingNo}/>}
            {!signed && shown.draft && !changed && (!shown.stale || frozen) && (
              <Button variant="secondary" icon={Download} disabled={busy || blocked} loading={download.isPending} onClick={() => download.mutate()}>
                {ready ? 'PDF for signing' : 'Download draft PDF'}
              </Button>
            )}
            {editable && (
              <Button icon={Save} disabled={busy || blocked || !changes} loading={save.isPending} onClick={saveDraft}>
                Save agreement
              </Button>
            )}
          </>
        }
      />
      <ErrorBanner error={save.error || historic.error || download.error || check.error} />
      {blocked && <Callout tone="warning" title={operatorChanged ? 'Signed-in account changed' : !sameSaved ? 'Saved agreement changed' : 'Agreement check needed'}
        action={<div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={check.isPending || fetching} disabled={busy || operatorChanged} onClick={() => check.mutate()}>Check agreement</Button>
          {reviewed && !operatorChanged && <Button variant="secondary" disabled={busy} onClick={() => {
            if (changed && !window.confirm('Replace your unsaved agreement changes with the latest saved revision?')) return;
            setRecord(reviewed); setDraft(initialDraft(reviewed, settings)); setChanged(false); setTried(false); setPrevious(null);
            setTab(reviewed.editable && allowed ? 'pricing' : 'preview'); setReviewed(null); setNeedsCheck(false);
            save.reset(); download.reset(); historic.reset();
          }}>Load latest saved agreement</Button>}
        </div>}>
        {operatorChanged ? 'Your local terms are kept. Reopen the agreement with the account that started this edit.'
          : !sameSaved ? 'Your local prices and wording are kept. Check the saved revision and quotation status before continuing.'
            : 'Your local prices and wording are kept. Saving and downloads are paused until the saved agreement is confirmed.'}
      </Callout>}
      {tried && !valid.success && (
        <Callout role="alert" tone="danger">
          Check the highlighted fields before saving.
        </Callout>
      )}
      {previous ? (
        <Callout
          title={'Viewing revision ' + previous.revision}
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPrevious(null);
                setTab('history');
              }}
            >
              Back to latest revision
            </Button>
          }
        >
          This copy uses the original quotation values.
        </Callout>
      ) : signed ? (
        <Callout title={signed.stage==='cancelled' ? 'Cancelled booking · Signed copy retained' : 'Signed copy on file'}>
          The original PDF is on file with the signature details.{' '}
          <Link className="underline" to="/bookings/$id" params={{id:signed.id}}>View booking {signed.bookingNo}</Link>
        </Callout>
      ) : noContract ? (
        <Callout>No editor revision was saved for this quotation.{' '}
          {current.booking && <Link className="underline" to="/bookings/$id" params={{id:current.booking.id}}>View booking {current.booking.bookingNo}</Link>}
        </Callout>
      ) : frozen ? (
        <Callout title="Read-only agreement">
          This quotation is closed for negotiation.{' '}
          {current.booking && (
            <Link className="underline" to="/bookings/$id" params={{ id: current.booking.id }}>
              View booking {current.booking.bookingNo}
            </Link>
          )}
        </Callout>
      ) : record.stale ? (
        <Callout tone="warning" title="The quotation or accepted package changed">
          Review the current {TIER_LABEL[draft.tier]} price, allowances and site details, then save a new revision. The previous terms are in
          History.
        </Callout>
      ) : null}
      {!noContract && (
        <>
          <Tabs<Tab>
            label="Agreement editor"
            value={tab}
            onChange={setTab}
            tabs={tabs.filter((t) => editable || t.id === 'preview' || (t.id === 'history' && !previous))}
            className="mb-0"
          />
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
            <fieldset className="min-w-0 space-y-4 xl:col-start-1 xl:row-start-1" disabled={busy}>
              {tab === 'pricing' && (
                <>
                  <Card title="Quoted package" bodyClassName="space-y-3">
                    {quote.acceptedTier ? (
                      <p className="text-sm font-medium text-emerald-700">{TIER_LABEL[quote.acceptedTier]} · Accepted by client</p>
                    ) : (
                      <Field label="Package for negotiation" hint="The client’s acceptance is recorded on the quotation.">
                        <Select value={draft.tier} onChange={(e) => update({ tier: e.target.value as QuoteTier })}>
                          {quote.tiers.map((t) => (
                            <option key={t.tier} value={t.tier}>
                              {TIER_LABEL[t.tier]} · {formatINR(t.taxablePaise)} before GST
                            </option>
                          ))}
                        </Select>
                      </Field>
                    )}
                    <div className="text-sm text-slate-600">
                      {sqft(quote.builtUpSqft)} × {formatINR(tier.ratePaise)} per sq ft
                      {tier.extrasPaise > 0 && ' + ' + formatINR(tier.extrasPaise) + ' in quoted extras'}
                    </div>
                  </Card>
                  <PriceItems {...props} wording={wording} />
                </>
              )}
              {tab === 'sections' && <Sections {...props} />}
              {tab === 'details' && <AgreementDetails {...props} />}
              {tab === 'preview' && <AgreementPreview draft={view} wording={wording} />}
              {tab === 'history' && (
                <Card
                  title="Saved revisions"
                  description="Earlier versions keep their original pricing and terms."
                  bodyClassName="divide-y divide-slate-200"
                >
                  {record.history.length === 0 && <p className="text-sm text-slate-600">Save the agreement to start its history.</p>}
                  {record.history.map((h) => (
                    <div key={h.revision} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <div className="text-sm text-slate-800">
                        <p className="font-semibold">
                          Revision {h.revision} · {TIER_LABEL[h.tier]} · {formatINR(h.taxablePaise)} before GST
                        </p>
                        <p className="mt-1 text-slate-500">
                          {new Date(h.savedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · {h.savedBy}
                        </p>
                      </div>
                      <Button size="sm" variant="secondary" disabled={changed || blocked || busy} onClick={() => historic.mutate(h.revision)}>
                        View revision {h.revision}
                      </Button>
                    </div>
                  ))}
                  {firstListed > 1 && (
                    <div className="flex flex-wrap items-end gap-2 py-3">
                      <Field label="Earlier revision">
                        <Input
                          type="number"
                          min={1}
                          max={firstListed - 1}
                          placeholder={'1 to ' + (firstListed - 1)}
                          value={earlier}
                          onChange={(e) => setEarlier(e.target.value)}
                        />
                      </Field>
                      <Button variant="secondary" disabled={changed || blocked || busy || !canOpenEarlier} onClick={() => historic.mutate(earlierNumber)}>
                        Open revision
                      </Button>
                    </div>
                  )}
                  {changed && <p className="pt-3 text-sm text-slate-600">Save your changes to view an earlier revision.</p>}
                </Card>
              )}
              {(tab === 'pricing' || tab === 'preview') && (
                <Card
                  title={TIER_LABEL[view.tier] + ' specifications'}
                  description="Included in the quotation"
                  bodyClassName="space-y-3 text-sm text-slate-700"
                >
                  {tier.specs.map((s, i) => (
                    <div key={i} className="grid gap-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <strong>{s.label}</strong>
                      <span className="[overflow-wrap:anywhere]">{s.value}</span>
                    </div>
                  ))}
                  {quote.extras.map((e, i) => (
                    <p key={'extra' + i}>
                      {e.description} · {e.qty} {e.unit} · {formatINR(e.amountPaise)}
                    </p>
                  ))}
                </Card>
              )}
            </fieldset>
            <aside className="min-w-0 space-y-4 max-xl:row-start-1 xl:sticky xl:top-[calc(5rem+var(--erp-update-height,0px))]">
              <Card title={TIER_LABEL[view.tier] + ' · Agreement total'} bodyClassName="space-y-3">
                <p aria-label="Agreement total" aria-live="polite" className="text-2xl font-semibold text-slate-900 tabular-nums">
                  {total}
                </p>
                {priceRows.map(([name, value]) => (
                  <div key={name} className="flex flex-wrap justify-between gap-1 text-sm text-slate-600">
                    <span>{name}</span>
                    <span className="font-medium text-slate-900 tabular-nums">{formatINR(value)}</span>
                  </div>
                ))}
                {!amounts && (
                  <p role="alert" className="text-sm text-red-700">
                    Check quantities, unit prices, allowances and credits. The agreement value must stay positive.
                  </p>
                )}
                {amounts && (
                  <details className="border-t border-slate-200 pt-3 text-sm">
                    <summary className="cursor-pointer font-semibold text-slate-800">Payment stages before GST</summary>
                    {quote.stages.map((stage, i) => (
                      <div key={i} className="mt-2 flex justify-between gap-2 text-slate-700">
                        <span>
                          {stage.name} · {bpsPct(stage.bps)}
                        </span>
                        <span className="tabular-nums">{formatINR(parts[i]!)}</span>
                      </div>
                    ))}
                  </details>
                )}
              </Card>
              {editable && (
                <p className="px-1 text-sm leading-5 text-slate-500">
                  {!canPrint(quote, view)
                    ? 'Save to download a draft. Approval and client acceptance unlock the signing copy.'
                    : 'Save changes before printing. Both parties sign the PDF before you record execution.'}
                </p>
              )}
            </aside>
          </div>
          {editable && changed && (
            <div className="sticky bottom-16 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-md md:bottom-3">
              <span className="text-sm text-slate-700">
                With GST · <b>{total}</b>
              </span>
              <Button size="sm" icon={Save} loading={save.isPending} disabled={busy || blocked} onClick={saveDraft}>
                Save changes
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
