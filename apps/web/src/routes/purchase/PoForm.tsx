import { amountInWords, formatINR, poAmounts, type DocTotals, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, Field, formatDate, IconButton, Input, LoadingState, Select, StickyBar, Textarea, TotalsPanel, type TotalsRow } from '../../components/ui';
import { bpsLabel, docSettings, projectLabel, useProjects, useSettings } from '../../masterData';
import { refreshProcurement } from './refresh';
import { IndentAllocationReview } from './IndentAllocationReview';
import { PoDraftReview } from './PoDraftReview';
import { stateLabel } from '../../states';
import { shiftDays, todayIst } from '../../workflow';
import type { Project } from '../masters/types';
import { remainingQuantity, useItems, useVendorItems, useVendors, VerificationBadge } from './parts';
import { fmtQty, indentKey, poKey, type GrnDetail, type IndentDetail, type Item, type PoDetail, type VendorItem, type VendorRow } from './types';
import { LastRate } from './lastRate';
import { SetPartyStateButton } from '../masters/PartyQuickEdit';

interface LineValues {
  key: number;
  itemId: string;
  description: string;
  qty: string;
  ratePaise: number | null;
  gstBps: string;
  indentLineId: string | null;
  // Price and GST can be negotiated separately. Clear only the old supplier's prefills.
  usesAgreedRate: boolean;
  usesAgreedGst: boolean;
}

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
let nextKey = 1;
const blank = (): LineValues => ({ key: nextKey++, itemId: '', description: '', qty: '', ratePaise: null, gstBps: '', indentLineId: null, usesAgreedRate: false, usesAgreedGst: false });
const validQty = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;

const DEFAULT_TERMS = 'Delivery at site, unloaded. Rates are firm till delivery. Payment as per credit terms after the bill and a signed delivery challan.';

/** The order's totals panel: taxable, GST split, round off, order total in words. */
export function PoTotals({ totals, interState, live = false, className }: { totals: Pick<DocTotals, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise'>; interState: boolean; live?: boolean; className?: string }) {
  const rows: TotalsRow[] = [
    { label: 'Taxable value', value: formatINR(totals.taxablePaise) },
    ...(interState
      ? [{ label: 'IGST', value: formatINR(totals.igstPaise) }]
      : [
          { label: 'CGST', value: formatINR(totals.cgstPaise) },
          { label: 'SGST', value: formatINR(totals.sgstPaise) },
        ]),
    { label: 'Round off', value: formatINR(totals.roundOffPaise), muted: true },
    { label: 'Order total', value: formatINR(totals.totalPaise), emphasis: true, rule: true },
  ];
  return (
    <TotalsPanel
      label="Order totals"
      live={live}
      rows={rows}
      className={className}
      footer={totals.totalPaise > 0 ? <span className="italic">{amountInWords(totals.totalPaise)}</span> : undefined}
    />
  );
}

/**
 * Purchase order entry, laid out like the bill form: vendor, site and dates, a line grid
 * (item, quantity, rate, GST) prefilled with the vendor's agreed rates, terms and live totals.
 * With `indentId`, starts from what is still to order on that indent and picks the vendor
 * preferred for most of its items. Saves a draft.
 */
export function PoForm({ po, indentId, fromGrn, onSaved, onCancel }: { po?: PoDetail; indentId?: string; fromGrn?: GrnDetail; onSaved: (p: PoDetail) => void; onCancel?: () => void }) {
  const vendors = useVendors();
  const items = useItems();
  const rates = useVendorItems();
  const projects = useProjects();
  const settings = useSettings();
  const indent = useQuery({ queryKey: indentKey(indentId ?? ''), queryFn: () => api<IndentDetail>(`/api/indents/${indentId}`), enabled: !!indentId, refetchOnMount: 'always' });
  const [openedIndent, setOpenedIndent] = useState<IndentDetail>();
  const initialIndent = openedIndent?.id === indentId ? openedIndent : undefined;
  const initializedForm = !!initialIndent && (!!po || (initialIndent.status === 'posted' && initialIndent.lines.some(line => remainingQuantity(line.qty, line.orderedQty) !== '0')));
  useEffect(() => {
    if (indentId && !initializedForm && indent.isFetchedAfterMount && indent.isSuccess && indent.data) setOpenedIndent(indent.data);
  }, [indentId, initializedForm, indent.isFetchedAfterMount, indent.isSuccess, indent.data]);
  const referenceQueries = [vendors, items, rates, projects, settings];
  const error = referenceQueries.find(query => query.error && query.data === undefined)?.error ?? (!initialIndent && indent.error);
  const staleReference = referenceQueries.some(query => query.error && query.data !== undefined);
  if (error) return <ErrorBanner error={error} />;
  if (!vendors.data || !items.data || !rates.data || !projects.data || !settings.data || (indentId && !initialIndent)) return <LoadingState />;
  if (initialIndent && initialIndent.status !== 'posted' && !po) {
    return (
      <Callout tone="warning" title={initialIndent.docNo ? `Indent ${initialIndent.docNo} is not approved yet` : 'This indent is not approved yet'}>
        <p>An order can be raised against an indent once an owner or manager approves it.</p>
        <p className="mt-2"><Link to="/indents/$id" params={{ id: initialIndent.id }} className="font-medium underline underline-offset-2">Open the indent</Link></p>
      </Callout>
    );
  }
  if (initialIndent && !po && !initializedForm) {
    return <Callout title="Nothing remains to order on this indent">
      All requested quantities are already committed. Review the linked orders before raising another order.
      <Link to="/indents/$id" params={{ id: initialIndent.id }} className="ml-1 font-medium underline">Open the indent</Link>
    </Callout>;
  }
  return (
    <>
      {staleReference && <Callout tone="warning" title="Could not refresh order reference data"
        action={<Button variant="secondary" loading={referenceQueries.some(query => query.isFetching)} onClick={() => { void Promise.all(referenceQueries.filter(query => query.error).map(query => query.refetch())); }}>Check reference data again</Button>}>
        Your order entries are kept. Check the reference data before saving.
      </Callout>}
      {initialIndent && indent.error && <Callout tone="warning" title="Could not refresh the linked indent"
        action={<Button variant="secondary" onClick={() => void indent.refetch()}>Check indent again</Button>}>
        Your entries are kept. Check the indent before saving the order.
      </Callout>}
      <Inner
        po={po}
        indent={initialIndent}
        fromGrn={po ? undefined : fromGrn}
        currentIndent={indent.data}
        vendors={vendors.data}
        items={items.data}
        rates={rates.data}
        projects={projects.data}
        gstRates={docSettings(settings.data).gstRates}
        onSaved={onSaved}
        onCancel={onCancel}
      />
    </>
  );
}

/** The vendor preferred (lowest rank) for the most of these items; ties go to more items mapped. */
export function preferredVendor(itemIds: string[], rates: VendorItem[], orderDate = todayIst()): string | null {
  const score = new Map<string, { preferred: number; mapped: number }>();
  for (const id of itemIds) {
    const offers = rates.filter((r) => r.itemId === id && r.active && r.validFrom <= orderDate);
    const best = Math.min(...offers.map((r) => r.preferredRank));
    for (const r of offers) {
      const s = score.get(r.vendorId) ?? { preferred: 0, mapped: 0 };
      s.mapped += 1;
      if (r.preferredRank === best) s.preferred += 1;
      score.set(r.vendorId, s);
    }
  }
  let winner: string | null = null;
  let top = { preferred: -1, mapped: -1 };
  for (const [vendorId, s] of score) {
    if (s.preferred > top.preferred || (s.preferred === top.preferred && s.mapped > top.mapped)) {
      winner = vendorId;
      top = s;
    }
  }
  return winner;
}

function Inner({
  po: currentPo,
  indent,
  fromGrn,
  currentIndent,
  vendors,
  items,
  rates,
  projects,
  gstRates,
  onSaved,
  onCancel,
}: {
  po?: PoDetail;
  indent?: IndentDetail;
  /** Pass 9, 1.5: a delivery that came without an order; the order takes its supplier, site, items and date. */
  fromGrn?: GrnDetail;
  currentIndent?: IndentDetail;
  vendors: VendorRow[];
  items: Item[];
  rates: VendorItem[];
  projects: Project[];
  gstRates: number[];
  onSaved: (p: PoDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  // This form continues to edit the document and revision that were opened, even
  // while its parent receives newer data from another tab or a background read.
  const [po] = useState(currentPo);
  const [revision, setRevision] = useState(po?.updatedAt ?? '');
  const [draftReview, setDraftReview] = useState(!!po && (po.status !== 'draft' || !po.updatedAt));
  const observedPo = useRef(currentPo);
  const identityChanged = !!po && currentPo?.id !== po.id;
  const [deniedRead, setDeniedRead] = useState<ApiError | null>(null);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const incomingChange = !!po && currentPo !== observedPo.current &&
    (!currentPo || currentPo.id !== po.id || currentPo.updatedAt !== revision || currentPo.status !== 'draft');
  useEffect(() => {
    if (observedPo.current === currentPo) return;
    observedPo.current = currentPo;
    if (po && (!currentPo || currentPo.id !== po.id || currentPo.updatedAt !== revision || currentPo.status !== 'draft')) {
      setDraftReview(true);
      setSourceEpoch(epoch => epoch + 1);
    }
  }, [currentPo, po, revision]);
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const openingDate = po?.poDate ?? fromGrn?.grnDate ?? todayIst();
  const rateOn = (vendorId: string, itemId: string, date: string) => vendors.some(v => v.id === vendorId && v.active)
    ? rates.find(r => r.vendorId === vendorId && r.itemId === itemId && r.active && r.validFrom <= date)
    : undefined;

  // Starting values: an existing draft, else what is left to order on the indent, else blank.
  const [init] = useState(() => {
    if (po) {
      return {
        vendorId: po.vendorId,
        projectId: po.projectId,
        lines: po.lines.map((l) => ({ key: nextKey++, itemId: l.itemId, description: l.description, qty: fmtQty(l.qty), ratePaise: l.ratePaise ?? null, gstBps: String(l.gstBps), indentLineId: l.indentLineId, usesAgreedRate: false, usesAgreedGst: false })),
      };
    }
    if (indent) {
      const left = indent.lines
        .map((l) => ({ l, qty: remainingQuantity(l.qty, l.orderedQty) }))
        .filter((x) => x.qty !== '0');
      const activeVendors = new Set(vendors.filter(v => v.active).map(v => v.id));
      const vendorId = preferredVendor(left.map(x => x.l.itemId), rates.filter(r => activeVendors.has(r.vendorId)), openingDate) ?? '';
      return {
        vendorId,
        projectId: indent.projectId,
        lines: left.map(({ l, qty }) => {
          const r = vendorId ? rateOn(vendorId, l.itemId, openingDate) : undefined;
          const it = itemById.get(l.itemId);
          return { key: nextKey++, itemId: l.itemId, description: l.itemName, qty, ratePaise: r?.ratePaise ?? null, gstBps: String(r?.gstBps ?? it?.gstBps ?? ''), indentLineId: l.id, usesAgreedRate: !!r, usesAgreedGst: !!r };
        }),
      };
    }
    if (fromGrn) {
      return {
        vendorId: fromGrn.vendorId,
        projectId: fromGrn.projectId,
        lines: fromGrn.lines.map((l) => {
          const r = rateOn(fromGrn.vendorId, l.itemId, openingDate);
          const it = itemById.get(l.itemId);
          return { key: nextKey++, itemId: l.itemId, description: l.description, qty: fmtQty(l.receivedQty), ratePaise: r?.ratePaise ?? null, gstBps: String(r?.gstBps ?? it?.gstBps ?? ''), indentLineId: null, usesAgreedRate: !!r, usesAgreedGst: !!r };
        }),
      };
    }
    return { vendorId: '', projectId: '', lines: [blank()] };
  });
  const [vendorId, setVendorId] = useState(init.vendorId);
  const [projectId, setProjectId] = useState(init.projectId);
  const [poDate, setPoDate] = useState(openingDate);
  const rateOf = (vendorId: string, itemId: string) => rateOn(vendorId, itemId, poDate);
  const [expectedDate, setExpectedDate] = useState(po ? (po.expectedDate ?? '') : shiftDays(todayIst(), 7));
  const [terms, setTerms] = useState(po ? (po.terms ?? '') : DEFAULT_TERMS);
  const [notes, setNotes] = useState(po?.notes ?? '');
  const [lines, setLines] = useState<LineValues[]>(init.lines.length ? init.lines : [blank()]);
  const [tried, setTried] = useState(false);
  const [allocation, setAllocation] = useState(indent);
  const [reviewRequired, setReviewRequired] = useState(false);

  const vendor = vendors.find((v) => v.id === vendorId);
  const project = projects.find((p) => p.id === projectId);
  const interState = !!vendor?.stateCode && !!project && vendor.stateCode !== project.stateCode;
  const activeVendors = vendors.filter((v) => v.active || v.id === vendorId);
  const activeProjects = projects.filter((p) => p.status === 'active' || p.id === projectId);
  const usableItems = items.filter((i) => i.active || lines.some((l) => l.itemId === i.id));

  const amounts = poAmounts(
    lines.map((l) =>
      validQty(l.qty) && l.ratePaise && l.ratePaise > 0 && l.gstBps !== '' ? { qty: l.qty.trim(), ratePaise: l.ratePaise, gstBps: Number(l.gstBps) } : { qty: '0', ratePaise: 0, gstBps: 0 },
    ),
    { interState },
  );

  const lineErr = (l: LineValues) => ({
    itemId: !l.itemId ? 'Choose the item' : undefined,
    qty: !validQty(l.qty) ? 'Enter a quantity above zero' : undefined,
    ratePaise: l.ratePaise == null || Number.isNaN(l.ratePaise) || l.ratePaise <= 0 ? 'Enter the rate' : undefined,
    gstBps: l.gstBps === '' ? 'Choose the GST rate' : undefined,
  });
  const headErr = {
    vendorId: !vendorId ? 'Choose the vendor' : vendor && !vendor.stateCode ? 'The vendor has no state, so the GST cannot be worked out.' : undefined,
    projectId: !projectId ? 'Choose the site' : undefined,
    poDate: !/^\d{4}-\d{2}-\d{2}$/.test(poDate) ? 'Choose the date' : undefined,
    expectedDate: expectedDate && expectedDate < poDate ? 'Cannot be before the order date' : undefined,
  };
  const invalid = Object.values(headErr).some(Boolean) || lines.some((l) => Object.values(lineErr(l)).some(Boolean));
  const unmapped = vendorId ? lines.filter((l) => l.itemId && !rateOf(vendorId, l.itemId)) : [];

  const setLine = (key: number, patch: Partial<LineValues>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (l: LineValues, itemId: string) => {
    const it = itemById.get(itemId);
    const r = vendorId ? rateOf(vendorId, itemId) : undefined;
    setLine(l.key, {
      itemId,
      description: it?.name ?? '',
      ratePaise: r?.ratePaise ?? (itemId === l.itemId ? l.ratePaise : null),
      gstBps: String(r?.gstBps ?? it?.gstBps ?? ''),
      indentLineId: itemId === l.itemId ? l.indentLineId : null,
      usesAgreedRate: !!r || (itemId === l.itemId && l.usesAgreedRate),
      usesAgreedGst: !!r,
    });
  };
  /** A new vendor brings its agreed rates to lines that have one. */
  const pickVendor = (id: string) => {
    setVendorId(id);
    setLines((ls) =>
      ls.map((l) => {
        const r = l.itemId ? rateOf(id, l.itemId) : undefined;
        if (r) return { ...l, ratePaise: r.ratePaise, gstBps: String(r.gstBps), usesAgreedRate: true, usesAgreedGst: true };
        return {
          ...l,
          ratePaise: l.usesAgreedRate ? null : l.ratePaise,
          gstBps: l.usesAgreedGst ? String(itemById.get(l.itemId)?.gstBps ?? '') : l.gstBps,
          usesAgreedRate: false,
          usesAgreedGst: false,
        };
      }),
    );
  };

  const checkAllocation = useMutation({
    networkMode: 'always',
    mutationFn: () => api<IndentDetail>(`/api/indents/${indent!.id}`),
    onSuccess: fresh => qc.setQueryData(indentKey(fresh.id), fresh),
  });
  const allocationNotice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!reviewRequired) return;
    const notice = allocationNotice.current;
    notice?.focus({ preventScroll: true });
    if (notice && typeof notice.scrollIntoView === 'function') notice.scrollIntoView({ block: 'start' });
  }, [reviewRequired, checkAllocation.status]);
  const withdrawn = !po && !!indent && (currentIndent?.status ?? allocation?.status) !== 'posted';
  const changed = !!allocation && !!currentIndent && (allocation.status !== currentIndent.status || allocation.lines.length !== currentIndent.lines.length || allocation.lines.some(line => {
    const current = currentIndent.lines.find(row => row.id === line.id);
    return !current || current.qty !== line.qty || current.orderedQty !== line.orderedQty;
  }));
  const allocationBlocked = reviewRequired || checkAllocation.isPending || withdrawn;
  const checkSaved = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const epoch = sourceEpoch;
      const latest = Math.max(Date.parse(revision) || 0, currentPo?.id === po!.id ? Date.parse(currentPo.updatedAt) || 0 : 0);
      const fresh = await api<PoDetail>(`/api/purchase-orders/${po!.id}`);
      if (fresh.id !== po!.id || typeof fresh.updatedAt !== 'string' || !Number.isFinite(Date.parse(fresh.updatedAt)) ||
          Date.parse(fresh.updatedAt) < latest || !Array.isArray(fresh.lines) || !fresh.lines.length) {
        throw new Error(RECOVERY.notChecked('order'));
      }
      return { fresh, epoch };
    },
    onError: error => {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        setDeniedRead(error);
        qc.getQueryCache().find({ queryKey: poKey(po!.id) })?.setState({ status: 'error', error });
      }
    },
  });
  const draftNotice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!draftReview) return;
    draftNotice.current?.focus({ preventScroll: true });
    draftNotice.current?.scrollIntoView?.({ block: 'start' });
  }, [draftReview, checkSaved.status]);
  const reviewCurrent = checkSaved.data?.fresh.status === 'draft' && checkSaved.data.epoch === sourceEpoch &&
    !identityChanged && !incomingChange;
  const draftBlocked = !!po && (draftReview || incomingChange || identityChanged || !!deniedRead || checkSaved.isPending || !revision);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...(po ? { expectedUpdatedAt: revision } : {}),
        ...(fromGrn ? { fromGrnId: fromGrn.id } : {}),
        vendorId,
        projectId,
        poDate,
        expectedDate: expectedDate || null,
        terms: terms.trim() || null,
        notes: notes.trim() || null,
        lines: lines.map((l) => ({
          itemId: l.itemId,
          description: l.description.trim() || null,
          qty: l.qty.trim(),
          ratePaise: l.ratePaise!,
          gstBps: Number(l.gstBps),
          indentLineId: l.indentLineId,
          ...(!po && l.indentLineId ? { expectedOrderedQty: allocation?.lines.find(line => line.id === l.indentLineId)?.orderedQty } : {}),
        })),
      };
      return po ? api<PoDetail>(`/api/purchase-orders/${po.id}`, { method: 'PATCH', body }) : api<PoDetail>('/api/purchase-orders', { method: 'POST', body });
    },
    onError: error => {
      if (po && (!(error instanceof ApiError) || error.status >= 500 || error.status === 408 ||
        ['PO_DRAFT_CHANGED', 'NOT_EDITABLE'].includes(error.code) || [401, 403, 404].includes(error.status))) setDraftReview(true);
      if (!po && indent && error instanceof ApiError && ['INDENT_ALLOCATION_CHANGED', 'BAD_INDENT_LINE'].includes(error.code)) {
        setReviewRequired(true);
        checkAllocation.mutate();
      }
    },
    onSuccess: async (saved) => {
      qc.setQueryData(poKey(saved.id), saved);
      await refreshProcurement(qc);
      onSaved(saved);
    },
  });

  if (deniedRead) return <div className="space-y-3"><ErrorBanner error={deniedRead} />{onCancel && <Button variant="secondary" onClick={onCancel}>Close</Button>}</div>;

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!invalid && !allocationBlocked && !draftBlocked && !save.isPending) save.mutate();
      }}
    >
      {changed && !withdrawn && !reviewRequired && <Callout tone="warning" title="The linked indent has changed">
        Your entries are kept. Review the quantities and approval before saving.
        <Link to="/indents/$id" params={{ id: allocation.id }} target="_blank" rel="noopener noreferrer" className="ml-1 font-medium underline">Open the indent</Link>
      </Callout>}
      {!reviewRequired && !draftReview && <ErrorBanner error={save.error} />}
      {po && (draftReview || incomingChange) && <section ref={draftNotice} tabIndex={-1} aria-label="Saved order review" className="scroll-mt-20 space-y-3 outline-none">
        <Callout role="alert" tone="warning" title={save.error && (!(save.error instanceof ApiError) || save.error.status >= 500 || save.error.status === 408) ? 'Save response not confirmed' : 'Saved order changed'}
          action={<Button variant="secondary" loading={checkSaved.isPending} onClick={() => checkSaved.mutate()}>Check saved order</Button>}>
          Your entered order is kept. Check the saved copy before saving again.
          <a href={`/purchase-orders/${po.id}`} target="_blank" rel="noopener noreferrer" className="ml-1 font-medium underline">Open saved order</a>
        </Callout>
        {checkSaved.isPending && <p role="status" className="text-sm text-slate-600">Checking saved order…</p>}
        {checkSaved.isError && <Callout role="alert" tone="warning" title="Could not check the saved order">Your entries are kept. Check again before saving.</Callout>}
        {checkSaved.isSuccess && checkSaved.data.epoch !== sourceEpoch &&
          <Callout role="alert" tone="warning" title="A newer version is available">Check the saved order again to see the latest changes.</Callout>}
        {reviewCurrent && checkSaved.data?.fresh.updatedAt === revision && (
          <Callout role="status" tone="info" title="The saved order is unchanged"
            action={<Button variant="secondary" onClick={() => {
              setDraftReview(false);
              checkSaved.reset();
              save.reset();
            }}>Keep my changes</Button>}>
            Continue editing with your entries intact. Save when you’re ready.
          </Callout>
        )}
        {checkSaved.isSuccess && checkSaved.data && <PoDraftReview saved={checkSaved.data.fresh}
          entered={{ vendor: vendor?.name ?? vendorId, site: project ? projectLabel(project) : projectId, poDate, expectedDate: expectedDate || null, terms, notes, lines }}
          canAdopt={reviewCurrent}
          onAdopt={() => {
            if (!reviewCurrent) return;
            const { fresh } = checkSaved.data;
            setVendorId(fresh.vendorId); setProjectId(fresh.projectId); setPoDate(fresh.poDate);
            setExpectedDate(fresh.expectedDate ?? ''); setTerms(fresh.terms ?? ''); setNotes(fresh.notes ?? '');
            setLines(fresh.lines.map(line => ({ key: nextKey++, itemId: line.itemId, description: line.description, qty: fmtQty(line.qty), ratePaise: line.ratePaise ?? null, gstBps: String(line.gstBps), indentLineId: line.indentLineId, usesAgreedRate: false, usesAgreedGst: false })));
            setRevision(fresh.updatedAt); observedPo.current = currentPo; setDraftReview(false); setTried(false);
            qc.setQueryData(poKey(po.id), fresh); checkSaved.reset(); save.reset();
          }} />}
      </section>}
      {reviewRequired && <section ref={allocationNotice} tabIndex={-1} className="scroll-mt-20 space-y-3 outline-none" aria-label="Indent allocation review">
        <Callout tone="warning" title="Indent allocation changed">Your entered order is kept. Review the latest allocation before saving again.</Callout>
        {checkAllocation.isPending && <Callout role="status">Checking current indent quantities…</Callout>}
        {checkAllocation.isError && <Callout tone="warning" role="alert" title="Could not check current indent quantities"
          action={<Button variant="secondary" onClick={() => checkAllocation.mutate()}>Check indent quantities</Button>}>
          Your entries are still here. Check again before saving.
        </Callout>}
        {checkAllocation.isSuccess && allocation && <IndentAllocationReview previous={allocation} current={withdrawn && currentIndent ? currentIndent : checkAllocation.data} entries={lines} onConfirm={() => {
          const fresh = checkAllocation.data;
          if (fresh.status !== 'posted' || withdrawn) return;
          setAllocation(fresh);
          setReviewRequired(false);
          checkAllocation.reset();
          save.reset();
        }} />}
      </section>}
      {withdrawn && !reviewRequired && <Callout role="alert" tone="warning" title="This indent is no longer approved">Your order entries are kept. Review the indent before saving.</Callout>}
      {indent && !po && (
        <Callout tone="info" title={`From indent ${indent.docNo ?? ''}`}>
          <p>
            {lines.length} {lines.length === 1 ? 'item' : 'items'} still to order for {indent.projectCode}, needed by {formatDate(indent.requiredBy)}.
            {!vendorId && ' Select a vendor to check rates for the order date.'}
          </p>
        </Callout>
      )}

      {fromGrn && (
        <Callout tone="info" title={`For the delivery of ${formatDate(fromGrn.grnDate)}${fromGrn.challanNo ? `, challan ${fromGrn.challanNo}` : ''}`}>
          <p>The site received these items without an order. Add the rates; once this order is approved, the delivery takes it and can be recorded into stock.</p>
        </Callout>
      )}
      <Card title="Order details" description="Who supplies, where it goes, and when it is due.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field
            label="Vendor"
            className="sm:col-span-2"
            error={tried ? headErr.vendorId : undefined}
            hint={vendor ? `${vendor.gstin ? `GSTIN ${vendor.gstin}` : 'Unregistered'} · ${vendor.stateCode ? stateLabel(vendor.stateCode) : 'State not set'}${vendor.creditDays != null ? ` · ${vendor.creditDays} days credit` : ''}` : undefined}
          >
            <Select value={vendorId} aria-invalid={tried && !!headErr.vendorId} disabled={!!fromGrn} onChange={(e) => pickVendor(e.target.value)}>
              <option value="">Choose a vendor</option>
              {activeVendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.verificationStatus !== 'verified' ? ' (not verified)' : ''}
                </option>
              ))}
            </Select>
            {vendor && !vendor.stateCode && !fromGrn && (
              <div className="mt-2">
                <SetPartyStateButton party={vendor} />
              </div>
            )}
          </Field>
          <Field label="Deliver to site" className="sm:col-span-2" error={tried ? headErr.projectId : undefined} hint={project ? `${project.siteAddress} · ${stateLabel(project.stateCode)}` : undefined}>
            <Select value={projectId} aria-invalid={tried && !!headErr.projectId} disabled={(!!indent && !po) || !!fromGrn} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose the site</option>
              {activeProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Order date" error={tried ? headErr.poDate : undefined}>
            <Input type="date" value={poDate} onChange={(e) => setPoDate(e.target.value)} />
          </Field>
          <Field label="Expected delivery" error={tried ? headErr.expectedDate : undefined}>
            <Input type="date" value={expectedDate} aria-invalid={tried && !!headErr.expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
          </Field>
          {vendor && (
            <div className="flex items-end pb-2 sm:col-span-2">
              <span className="flex items-center gap-2 text-label text-slate-500">
                <VerificationBadge status={vendor.verificationStatus} size="sm" />
                {interState ? 'Inter-state: IGST' : 'Intra-state: CGST + SGST'}
              </span>
            </div>
          )}
        </div>
      </Card>

      {vendor && vendor.verificationStatus !== 'verified' && (
        <Callout tone="warning" title={`${vendor.name} is not verified`}>
          <p>You can save and submit this order, but it cannot be approved until an owner or manager verifies the vendor at their shop or yard.</p>
        </Callout>
      )}

      <Card flush title={<span id="po-lines-h">Items</span>} description={`${lines.length} ${lines.length === 1 ? 'line' : 'lines'}${vendor ? ` · ${interState ? 'IGST' : 'CGST + SGST'}` : ''}`} aria-labelledby="po-lines-h">
        <ol className="divide-y divide-slate-200">
          {lines.map((l, i) => {
            const n = i + 1;
            const e = tried ? lineErr(l) : ({} as Partial<ReturnType<typeof lineErr>>);
            const it = itemById.get(l.itemId);
            const agreed = vendorId && l.itemId ? rateOf(vendorId, l.itemId) : undefined;
            const tax = amounts.lines[i];
            const gst = (tax?.cgstPaise ?? 0) + (tax?.sgstPaise ?? 0) + (tax?.igstPaise ?? 0);
            const future = !agreed && poDate && rates.find(r => r.vendorId === vendorId && r.itemId === l.itemId && r.active && r.validFrom > poDate);
            const differs = agreed && (agreed.ratePaise !== l.ratePaise || String(agreed.gstBps) !== l.gstBps);
            const rateHint = !l.itemId || !vendorId || !poDate ? undefined
              : !vendor?.active ? 'Vendor is inactive'
              : agreed ? (differs ? `Agreed ${formatINR(agreed.ratePaise)} + ${bpsLabel(agreed.gstBps)} GST` : 'Agreed rate')
              : future ? `Rate starts ${formatDate(future.validFrom)}`
              : 'No agreed rate effective on this order date';
            return (
              <li key={l.key} className="px-4 py-4 md:px-5">
                <fieldset className="grid gap-3 md:grid-cols-[1.75rem_minmax(0,1fr)]">
                  <legend className="sr-only">Line {n}</legend>
                  <div className="flex items-center justify-between md:flex-col md:justify-start md:gap-2 md:pt-6">
                    <span className="flex size-7 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 tabular-nums">{n}</span>
                    <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="lg:hidden" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                  </div>
                  <div className="grid min-w-0 gap-3">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.7fr)_2.25rem]">
                      <Field compact label="Item" error={e.itemId} hint={it ? `${it.code}${it.hsnSac ? ` · HSN ${it.hsnSac}` : ''}${l.indentLineId ? ' · from indent' : ''}` : undefined}>
                        <Select aria-label={`Line ${n} item`} value={l.itemId} aria-invalid={!!e.itemId} onChange={(ev) => pickItem(l, ev.target.value)}>
                          <option value="">Choose an item</option>
                          {usableItems.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field compact label="Description on the order">
                        <Input aria-label={`Line ${n} description`} value={l.description} maxLength={300} placeholder={it?.name} onChange={(ev) => setLine(l.key, { description: ev.target.value })} />
                      </Field>
                      <div className="hidden lg:block">
                        <IconButton icon={Trash2} label={`Remove line ${n}`} size="sm" className="mt-6" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-[8rem_9.5rem_7rem_minmax(0,1fr)] lg:items-start">
                      <Field compact label={`Quantity${it ? ` (${it.uom})` : ''}`} error={e.qty}>
                        <Input inputMode="decimal" className="text-right tabular-nums" aria-label={`Line ${n} quantity`} aria-invalid={!!e.qty} value={l.qty} onChange={(ev) => setLine(l.key, { qty: ev.target.value })} />
                      </Field>
                      <div>
                        <Field compact label={`Rate${it ? ` per ${it.uom}` : ''}`} error={e.ratePaise} hint={e.ratePaise ? undefined : rateHint}>
                          <MoneyInput align="right" aria-label={`Line ${n} rate`} invalid={!!e.ratePaise} value={l.ratePaise} onChange={(v) => setLine(l.key, { ratePaise: v, usesAgreedRate: false })} />
                        </Field>
                        {l.itemId && <LastRate itemId={l.itemId} ratePaise={l.ratePaise} />}
                        {agreed && differs && (
                          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setLine(l.key, {
                            ratePaise: agreed.ratePaise, gstBps: String(agreed.gstBps), usesAgreedRate: true, usesAgreedGst: true,
                          })}>Use agreed rate</Button>
                        )}
                      </div>
                      <Field compact label="GST rate" error={e.gstBps}>
                        <Select aria-label={`Line ${n} GST rate`} value={l.gstBps} aria-invalid={!!e.gstBps} onChange={(ev) => setLine(l.key, { gstBps: ev.target.value, usesAgreedGst: false })}>
                          {l.gstBps === '' && <option value="">Choose</option>}
                          {gstRates.map((r) => (
                            <option key={r} value={String(r)}>
                              {bpsLabel(r)}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <dl className="col-span-2 grid grid-cols-3 gap-2 self-end rounded-lg bg-slate-50 px-3 py-1.5 text-right text-label tabular-nums sm:col-span-1 lg:col-span-1">
                        <div>
                          <dt className="text-micro tracking-wide text-slate-500 uppercase">Taxable</dt>
                          <dd className="font-medium text-slate-900">{formatINR(tax?.taxablePaise ?? 0)}</dd>
                        </div>
                        <div>
                          <dt className="text-micro tracking-wide text-slate-500 uppercase">GST</dt>
                          <dd className="font-medium text-slate-900">{formatINR(gst)}</dd>
                        </div>
                        <div>
                          <dt className="text-micro tracking-wide text-slate-500 uppercase">Amount</dt>
                          <dd className="font-semibold text-slate-900">{formatINR((tax?.taxablePaise ?? 0) + gst)}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
          <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => setLines((ls) => [...ls, blank()])}>
            Add line
          </Button>
        </div>
      </Card>

      {unmapped.length > 0 && (
        <Callout tone="warning" title="Some items have no rate for the order date">
          <p>Before approval, check the vendor’s rates for {unmapped.map((l) => itemById.get(l.itemId)?.name).join(', ')}.</p>
        </Callout>
      )}

      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-start">
        <Card title="Terms and notes" description="Terms print on the order; the note is for the approver only.">
          <div className="space-y-4">
            <Field label="Terms">
              <Textarea rows={3} maxLength={2000} value={terms} onChange={(e) => setTerms(e.target.value)} />
            </Field>
            <Field label="Note for the approver (optional)">
              <Textarea rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
        </Card>
        <PoTotals className="md:max-w-none" totals={amounts.totals} interState={interState} live />
      </div>

      <StickyBar>
        <div className="flex flex-wrap items-center gap-3">
          <p className="mr-auto text-sm text-slate-500">
            <span className="hidden sm:inline">Order total </span>
            <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amounts.totals.totalPaise)}</span>
          </p>
          {onCancel && (
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={allocationBlocked || draftBlocked} loading={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}
