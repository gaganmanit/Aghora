import { formatINR, lateBillYearNote, RA_DEDUCTION_KINDS, RA_DEDUCTION_LABEL, raBillAmounts, TDS_SECTION_LABEL, tdsSectionLabel, type RaDeductionKind, type TdsSection } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Calculator, PackageX, Plus, Ruler, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  formatDate,
  IconButton,
  Input,
  LoadingState,
  Select,
  StickyBar,
  Textarea,
  TotalsPanel,
  toast,
  type Column,
  type TotalsRow,
} from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import { qtyUnit } from './parts';
import {
  CONTRACT_KEYS,
  MEASUREMENTS_PATH,
  raKey,
  recoverableKey,
  woKey,
  type MaterialCheckRow,
  type RaAmounts,
  type RaDetail,
  type RaLine,
  type RaPreview,
  type Recoverable,
  type WoSummary,
} from './types';
import { MaterialCheckPanel } from './MaterialCheckPanel';
import { latePostingReason, type FirstOpen } from '../bills/postingNote';
import { TdsLimitNote } from './TdsLimitNote';

interface DeductionValues {
  key: number;
  kind: RaDeductionKind;
  reason: string;
  amountPaise: number | null;
  /** A site recovery deducted in full: kind and amount are the recovery's. */
  recoveryId?: string;
  recoverySnapshot?: Recoverable['recoveries'][number];
}

/** What the totals and lines need, from a preview (new bill) or the bill itself (editing). */
interface Basis {
  contractorId: string;
  lines: Array<Omit<RaLine, 'measureType'>>;
  interState: boolean;
  gstRegistered: boolean;
  itcEligible: boolean;
  retentionBps: number;
  tdsSection: string | null;
  tdsBps: number;
  previousGrossPaise: number;
  measurements: Array<{ id: string; docNo: string | null; mbDate: string }>;
  /** Most the advance recovery may be; null when there is no advance. */
  advanceMaxPaise: number | null;
  advanceDefaultPaise: number;
}

/**
 * The totals block of an RA bill, from gross down to the net payable. The TDS line carries the
 * section 393 note (Pass 9, 3.8) unless the page already says it (`tdsNote: false`).
 */
export function raTotalsRows(
  a: RaAmounts,
  b: {
    interState: boolean;
    gstRegistered: boolean;
    retentionBps: number;
    tdsSection: string | null;
    tdsBps: number;
  },
  { tdsNote = true }: { tdsNote?: boolean } = {},
): TotalsRow[] {
  const gst: TotalsRow[] = !b.gstRegistered
    ? []
    : b.interState
      ? [{ label: 'IGST', value: formatINR(a.igstPaise) }]
      : [
          { label: 'CGST', value: formatINR(a.cgstPaise) },
          { label: 'SGST', value: formatINR(a.sgstPaise) },
        ];
  return [
    {
      label: 'Gross value of work',
      value: formatINR(a.grossPaise),
      strong: true,
    },
    ...gst,
    ...(a.roundOffPaise ? [{ label: 'Round off', value: formatINR(a.roundOffPaise), muted: true }] : []),
    {
      label: 'Bill value',
      value: formatINR(a.totalPaise),
      strong: true,
      rule: true,
    },
    {
      label: `Retention ${bpsLabel(b.retentionBps)}`,
      value: `− ${formatINR(a.retentionPaise)}`,
      negative: true,
    },
    ...(b.tdsSection
      ? [
          {
            label: `TDS ${bpsLabel(b.tdsBps)} under ${tdsNote ? tdsSectionLabel(b.tdsSection) : (TDS_SECTION_LABEL[b.tdsSection as TdsSection] ?? b.tdsSection)}`,
            value: `− ${formatINR(a.tdsPaise)}`,
            negative: true,
          },
        ]
      : []),
    ...(a.advanceRecoveryPaise
      ? [
          {
            label: 'Advance recovered',
            value: `− ${formatINR(a.advanceRecoveryPaise)}`,
            negative: true,
          },
        ]
      : []),
    ...(a.deductionsPaise
      ? [
          {
            label: 'Other deductions',
            value: `− ${formatINR(a.deductionsPaise)}`,
            negative: true,
          },
        ]
      : []),
    {
      label: 'Net payable',
      value: formatINR(a.netPayablePaise),
      emphasis: true,
    },
  ];
}

/** Lines of an RA bill: contract, previous, this bill and cumulative quantities, rate and amount. */
export function RaLinesTable({ lines, grossPaise }: { lines: Array<Omit<RaLine, 'measureType'>>; grossPaise: number }) {
  const columns: Column<Omit<RaLine, 'measureType'>>[] = [
    {
      header: 'Item of work',
      cell: (l) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{l.description}</p>
          <p className="text-label text-slate-500 tabular-nums">Contract {qtyUnit(l.contractQty, l.uom)}</p>
        </div>
      ),
    },
    {
      header: 'Previous',
      numeric: true,
      cell: (l) => <span className="whitespace-nowrap text-slate-600">{qtyUnit(l.prevQty, l.uom)}</span>,
    },
    {
      header: 'This bill',
      numeric: true,
      cell: (l) => <span className="font-semibold whitespace-nowrap text-slate-900">{qtyUnit(l.thisQty, l.uom)}</span>,
    },
    {
      header: 'Up to date',
      numeric: true,
      hideOnSmall: true,
      cell: (l) => <span className="whitespace-nowrap">{qtyUnit(l.cumulativeQty, l.uom)}</span>,
    },
    {
      header: 'Rate',
      numeric: true,
      cell: (l) => <span className="whitespace-nowrap">{formatINR(l.ratePaise)}</span>,
    },
    {
      header: 'Amount',
      numeric: true,
      cell: (l) => <span className="font-medium text-slate-900">{formatINR(l.taxablePaise)}</span>,
    },
  ];
  return (
    <DataTable
      bare
      label="Bill lines"
      columns={columns}
      rows={lines}
      rowKey={(l) => l.woItemId}
      foot={
        <tr>
          <FootCell colSpan={5}>Gross value of work</FootCell>
          <FootCell numeric>{formatINR(grossPaise)}</FootCell>
        </tr>
      }
      mobileCard={(l) => (
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-[15px] font-medium text-slate-900">{l.description}</p>
            <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{formatINR(l.taxablePaise)}</span>
          </div>
          <p className="text-label text-slate-500 tabular-nums">
            {qtyUnit(l.thisQty, l.uom)} @ {formatINR(l.ratePaise)} · cumulative {qtyUnit(l.cumulativeQty, l.uom)} of {qtyUnit(l.contractQty, l.uom)}
          </p>
        </div>
      )}
    />
  );
}

/**
 * Raise or edit an RA bill. A new bill takes every verified, unbilled measurement of the order
 * (GET /api/work-orders/:id/ra-preview) at the order's rates; the office sets the date, the
 * contractor's bill number, the advance to recover and any other deductions with a reason, and
 * the totals follow live. Retention and TDS come from the order.
 */
export function RaBillForm({
  ra,
  workOrderId: initialWo,
  readFailed = false,
  changed = false,
  onSaved,
  onCancel,
}: {
  ra?: RaDetail;
  workOrderId?: string;
  readFailed?: boolean;
  changed?: boolean;
  onSaved: (r: RaDetail) => void;
  onCancel?: () => void;
}) {
  const orders = useQuery({
    queryKey: ['docs', 'work_order', { open: true }],
    queryFn: () => api<WoSummary[]>('/api/work-orders?status=posted'),
    enabled: !ra,
  });
  const [woId, setWoId] = useState(ra?.workOrderId ?? initialWo ?? '');
  const [billDate, setBillDate] = useState(ra?.billDate ?? todayIst());
  // Pass 11, 3.8: a bill dated in a locked month is posted on the first open day (as supplier bills are).
  const [postingDate, setPostingDate] = useState(ra?.postingDate && ra.postingDate !== ra.billDate ? ra.postingDate : '');
  const billDateOk = /^\d{4}-\d{2}-\d{2}$/.test(billDate);
  const firstOpen = useQuery({
    queryKey: ['first-open', billDate],
    queryFn: () => api<FirstOpen>(`/api/periods/first-open?date=${billDate}`),
    enabled: billDateOk,
    staleTime: 60_000,
  });
  useEffect(() => {
    const open = firstOpen.data?.date;
    if (!open || !billDateOk) return;
    if (open !== billDate) setPostingDate((current) => (!current || current < open ? open : current));
    else setPostingDate((current) => (current && current <= billDate ? '' : current));
  }, [firstOpen.data, billDate, billDateOk]);
  const lateReason = latePostingReason(firstOpen.data, billDate);
  const latePosting = postingDate && postingDate !== billDate ? postingDate : '';
  const [savedId, setSavedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const lastBasis = useRef<{ woId: string; basis: Basis } | null>(null);
  const preview = useQuery({
    queryKey: ['ra-preview', woId, billDate],
    queryFn: () => api<RaPreview>(`/api/work-orders/${woId}/ra-preview?billDate=${billDate}`),
    // Not once this form has saved its bill: the measurements are on it now (M-9).
    enabled: !ra && !savedId && !!woId && /^\d{4}-\d{2}-\d{2}$/.test(billDate),
    retry: false,
  });
  const open = (orders.data ?? []).filter((w) => w.status === 'posted' && w.workStatus === 'open');

  const currentBasis: Basis | null = ra
    ? {
        contractorId: ra.contractorId,
        lines: ra.lines,
        interState: ra.interState,
        gstRegistered: ra.gstRegistered,
        itcEligible: ra.itcEligible,
        retentionBps: ra.retentionBps,
        tdsSection: ra.tdsSection,
        tdsBps: ra.tdsBps,
        previousGrossPaise: ra.previousGrossPaise,
        measurements: ra.measurements,
        advanceMaxPaise: null,
        advanceDefaultPaise: ra.advanceRecoveryPaise,
      }
    : preview.data
      ? {
          ...preview.data,
          advanceMaxPaise: preview.data.advance.agreedPaise > 0 ? Math.min(preview.data.advance.outstandingPaise, preview.data.advance.onLedgerPaise) : null,
          advanceDefaultPaise: preview.data.advance.defaultPaise,
        }
      : null;
  useEffect(() => {
    if (currentBasis) lastBasis.current = { woId, basis: currentBasis };
  }, [currentBasis, woId]);
  const basis = currentBasis ?? (lastBasis.current?.woId === woId ? lastBasis.current.basis : null);
  const basisBlocked =
    !ra &&
    (orders.isFetching ||
      !!orders.error ||
      !open.some((w) => w.id === woId) ||
      preview.isFetching ||
      !!preview.error ||
      !preview.data ||
      !/^\d{4}-\d{2}-\d{2}$/.test(billDate));
  if (orders.error && !orders.data && !basis) return <ErrorBanner error={orders.error} />;
  if (!ra && !orders.data && !basis) return <LoadingState />;
  const nothing = preview.error instanceof ApiError && preview.error.code === 'NOTHING_TO_BILL';
  const otherError = !nothing ? preview.error : null;

  return (
    <div className="space-y-5">
      <Card title="Bill" description={ra ? `${ra.contractorName} · ${ra.woNo} · ${ra.woTitle}` : 'The work order being billed, and the bill date.'}>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
          {ra ? (
            <Field label="Work order">
              <Input value={`${ra.woNo} · ${ra.contractorName}`} disabled />
            </Field>
          ) : (
            <Field label="Work order">
              <Select value={woId} disabled={saving || !!savedId} onChange={(e) => setWoId(e.target.value)}>
                <option value="">Choose the order</option>
                {open.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.docNo} · {w.contractorName} · {w.title}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Bill date">
            <Input type="date" disabled={saving || !!savedId} value={billDate} max={todayIst()} onChange={(e) => setBillDate(e.target.value)} />
          </Field>
          {latePosting && (
            <div className="sm:col-start-2">
              <Field label="Posting date" hint={`Bill date ${formatDate(billDate)} · posted ${formatDate(latePosting)}`}>
                <Input type="date" disabled={saving || !!savedId} value={postingDate} min={firstOpen.data?.date ?? billDate} max={todayIst()} onChange={(e) => setPostingDate(e.target.value)} />
              </Field>
              <p className="mt-1 text-xs text-amber-800">{lateReason}CA to confirm which month the input tax and TDS fall in.</p>
              {lateBillYearNote(billDate, latePosting) && <p className="mt-1 text-xs text-amber-800">{lateBillYearNote(billDate, latePosting)}</p>}
            </div>
          )}
        </div>
      </Card>
      {!savedId && orders.error && <ErrorBanner error={orders.error} />}
      {!savedId && otherError && <ErrorBanner error={otherError} />}
      {!ra && woId && basisBlocked && !savedId && (
        <Callout tone="warning" title="Check the bill basis">
          <p>Your entries are kept. Refresh the work order and verified measurements before saving.</p>
          <Button
            variant="secondary"
            disabled={orders.isFetching || preview.isFetching}
            onClick={() => {
              void orders.refetch();
              void preview.refetch();
            }}
          >
            Check work order
          </Button>
        </Callout>
      )}
      {nothing && !basis && !savedId && (
        <Card>
          <EmptyState
            icon={Ruler}
            title="Nothing verified to bill"
            description="A bill takes the order's verified measurements that are not yet billed. Verify the sheets waiting in the measurement book first."
            action={
              <Link to={MEASUREMENTS_PATH} className="text-sm font-medium text-blue-700 hover:underline">
                Open the measurement book
              </Link>
            }
          />
        </Card>
      )}
      {!ra && woId && preview.isPending && !preview.error && <LoadingState />}
      {ra ? <TdsLimitNote note={ra.tdsLimitNote} section={ra.tdsSection} className="mb-4" /> : preview.data && <TdsLimitNote note={preview.data.tdsLimitNote} section={preview.data.tdsSection} className="mb-4" />}
      {basis && (
        <Terms
          key={`${woId}`}
          ra={ra}
          woId={woId}
          billDate={billDate}
          postingDate={latePosting}
          basis={basis}
          basisBlocked={basisBlocked || readFailed || changed}
          changed={changed}
          previewData={preview.data}
          ordersData={orders.data}
          onSaving={setSaving}
          onSavedId={setSavedId}
          onSaved={onSaved}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}


let dkey = 0;

function Terms({
  ra,
  woId,
  billDate,
  postingDate,
  basis,
  basisBlocked,
  changed,
  previewData,
  ordersData,
  onSaving,
  onSavedId,
  onSaved,
  onCancel,
}: {
  ra?: RaDetail;
  woId: string;
  billDate: string;
  /** Pass 11, 3.8: blank when the bill posts on its own date. */
  postingDate: string;
  basis: Basis;
  basisBlocked: boolean;
  changed: boolean;
  previewData?: RaPreview;
  ordersData?: WoSummary[];
  onSaving: (saving: boolean) => void;
  onSavedId: (id: string) => void;
  onSaved: (r: RaDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const [billNo, setBillNo] = useState(ra?.contractorBillNo ?? '');
  const [notes, setNotes] = useState(ra?.notes ?? '');
  const [advance, setAdvance] = useState<number | null>(basis.advanceDefaultPaise);
  const [advanceTouched, setAdvanceTouched] = useState(!!ra);
  const [deductions, setDeductions] = useState<DeductionValues[]>(() =>
    (ra?.deductions ?? []).map((d) => ({
      key: ++dkey,
      kind: d.kind,
      reason: d.reason,
      amountPaise: d.amountPaise,
      ...(d.recoveryId ? { recoveryId: d.recoveryId } : {}),
    })),
  );
  const [tried, setTried] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const savedRef = useRef<string | null>(null);
  const busy = useRef(false);
  const [mustCheck, setMustCheck] = useState(false);
  const recoveries = useQuery({
    queryKey: recoverableKey(basis.contractorId),
    queryFn: () => api<Recoverable>(`/api/wastage/recoverable?contractorId=${basis.contractorId}`),
    enabled: !!basis.contractorId,
    retry: false,
  });
  const rows = recoveries.data?.recoveries ?? [];
  // A saved draft has no preview: read its own material check (M-8).
  const savedCheck = useQuery({
    queryKey: ['ra-material-check', ra?.id],
    queryFn: () => api<MaterialCheckRow[]>(`/api/ra-bills/${ra!.id}/material-check`),
    enabled: !!ra,
    retry: false,
  });
  const materialRows = ra ? savedCheck.data : previewData?.materialCheck;
  // Capture the site identity on selection (or the first read of an existing linked deduction).
  // A refresh validates that identity; it must never replace the user's negotiated reason.
  useEffect(() => {
    if (!recoveries.data || recoveries.error) return;
    setDeductions((ds) =>
      ds.map((d) => {
        const r = rows.find((r) => r.id === d.recoveryId);
        return !d.recoverySnapshot && r && r.amountPaise === d.amountPaise && d.kind === (r.sourceType === 'wastage' ? 'wastage' : 'other')
          ? { ...d, recoverySnapshot: r }
          : d;
      }),
    );
  }, [recoveries.data, recoveries.error]);
  const selected = deductions.filter((d) => d.recoveryId);
  const changedIds = new Set(
    selected
      .filter((d) => {
        const r = rows.find((r) => r.id === d.recoveryId),
          original = d.recoverySnapshot;
        return (
          recoveries.data?.contractorId !== basis.contractorId ||
          !r ||
          !!(r.heldBy && r.heldBy.raBillId !== (ra?.id ?? savedId)) ||
          r.amountPaise !== d.amountPaise ||
          d.kind !== (r.sourceType === 'wastage' ? 'wastage' : 'other') ||
          !!(
            original &&
            (r.projectId !== original.projectId ||
              r.sourceType !== original.sourceType ||
              r.sourceNo !== original.sourceNo ||
              r.description !== original.description)
          )
        );
      })
      .map((d) => d.recoveryId!),
  );
  const recoveryBlocked = selected.length > 0 && (mustCheck || recoveries.isFetching || recoveries.isPending || !!recoveries.error || changedIds.size > 0);
  const checkRecoveries = async () => {
    const result = await recoveries.refetch();
    if (!result.error) setMustCheck(false);
  };
  // What the box shows: the suggestion until the user edits it; empty (null) or bad text (NaN) while they type.
  const advanceValue = advanceTouched ? advance : basis.advanceDefaultPaise;
  const advanceBad = advanceValue !== null && Number.isNaN(advanceValue);
  const advancePaise = advanceValue === null || advanceBad ? 0 : advanceValue;
  const deductionsPaise = deductions.reduce((s, d) => s + (d.amountPaise == null || Number.isNaN(d.amountPaise) ? 0 : d.amountPaise), 0);
  const amounts = raBillAmounts(
    basis.lines.map((l) => ({
      qty: l.thisQty,
      ratePaise: l.ratePaise,
      gstBps: l.gstBps,
    })),
    {
      interState: basis.interState,
      gstRegistered: basis.gstRegistered,
      retentionBps: basis.retentionBps,
      tdsBps: basis.tdsBps,
      advanceRecoveryPaise: advancePaise,
      deductionsPaise,
    },
  ).totals;
  const dErr = (d: DeductionValues) => ({
    reason: !d.reason.trim() ? 'Say why' : undefined,
    amount: !d.amountPaise || d.amountPaise <= 0 ? 'Enter the amount' : undefined,
  });
  const advanceErr = advanceBad
    ? 'Enter an amount in rupees, like 5000 or 5,000.50'
    : basis.advanceMaxPaise != null && advancePaise > basis.advanceMaxPaise
      ? `At most ${formatINR(basis.advanceMaxPaise)} is still to be recovered`
      : undefined;
  const negative = amounts.netPayablePaise < 0;
  const invalid = deductions.some((d) => dErr(d).reason || dErr(d).amount) || !!advanceErr || negative;
  const setD = (key: number, p: Partial<DeductionValues>) => setDeductions((ds) => ds.map((d) => (d.key === key ? { ...d, ...p } : d)));

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const body = {
        billDate,
        postingDate: postingDate || null,
        contractorBillNo: billNo.trim() || null,
        ...(advanceTouched ? { advanceRecoveryPaise: advancePaise } : {}),
        deductions: deductions.map((d) => ({
          kind: d.kind,
          reason: d.reason.trim(),
          amountPaise: d.amountPaise!,
          ...(d.recoveryId ? { recoveryId: d.recoveryId } : {}),
        })),
        notes: notes.trim() || null,
      };
      const saved = ra
        ? await api<RaDetail>(`/api/ra-bills/${ra.id}`, {
            method: 'PATCH',
            headers: ra.updatedAt ? { 'if-match': JSON.stringify(ra.updatedAt) } : undefined,
            body,
          })
        : await api<RaDetail>('/api/ra-bills', {
            method: 'POST',
            body: { workOrderId: woId, ...body },
          });
      if (!saved.id || (ra && saved.id !== ra.id)) throw new Error('The saved bill could not be identified. Check the RA bill list before continuing.');
      // Once the save has an ID, submission is a separate request whose outcome may be unknown.
      // Keep that exact bill available for review, rather than creating or submitting again.
      savedRef.current = saved.id;
      setSavedId(saved.id);
      onSavedId(saved.id);
      return submit
        ? api<RaDetail>(`/api/ra-bills/${saved.id}/submit`, {
            method: 'POST',
            headers: saved.updatedAt ? { 'if-match': JSON.stringify(saved.updatedAt) } : undefined,
            body: {},
          })
        : saved;
    },
    onError: (error) => {
      if (!savedRef.current && error instanceof ApiError && error.code.startsWith('RECOVERY_')) setMustCheck(true);
    },
    onSettled: () => {
      busy.current = false;
      onSaving(false);
    },
    onSuccess: async (saved, submit) => {
      qc.setQueryData(raKey(saved.id), saved);
      await Promise.all([
        ...CONTRACT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k })),
        qc.invalidateQueries({ queryKey: woKey(woId) }),
        // The saved bill now holds the measurements, so a fresh preview would find nothing to
        // bill (422): mark it stale without reading it again (M-9). The next new bill reads its own.
        qc.invalidateQueries({ queryKey: ['ra-preview'], refetchType: 'none' }),
        qc.invalidateQueries({ queryKey: ['ra-material-check'] }),
        qc.invalidateQueries({ queryKey: ['wastage'] }),
      ]);
      toast.success(submit ? `RA bill submitted` : ra ? 'Bill saved' : 'RA bill drafted');
      onSaved(saved);
    },
  });
  const staleDraft = changed || (save.error instanceof ApiError && save.error.code === 'RA_BILL_CHANGED');
  const go = (submit: boolean) => {
    setTried(true);
    // React may not have rendered a query refresh yet when a second event arrives.
    // Check the cache as well, so an in-flight or newly changed basis never writes stale terms.
    const latestPreview = qc.getQueryState(['ra-preview', woId, billDate]);
    const latestOrders = qc.getQueryState(['docs', 'work_order', { open: true }]);
    const latestRecoveries = qc.getQueryState(recoverableKey(basis.contractorId));
    const basisReadChanged =
      !ra &&
      (latestPreview?.fetchStatus !== 'idle' ||
        latestPreview.status !== 'success' ||
        latestPreview.data !== previewData ||
        latestOrders?.fetchStatus !== 'idle' ||
        latestOrders.status !== 'success' ||
        latestOrders.data !== ordersData);
    const recoveryReadChanged =
      selected.length > 0 && (latestRecoveries?.fetchStatus !== 'idle' || latestRecoveries.status !== 'success' || latestRecoveries.data !== recoveries.data);
    if (invalid || staleDraft || basisBlocked || recoveryBlocked || basisReadChanged || recoveryReadChanged || busy.current || savedRef.current) return;
    busy.current = true;
    onSaving(true);
    save.mutate(submit);
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(false);
      }}
    >
      <fieldset disabled={save.isPending || !!savedId} className="contents">
        <Card
          flush
          title="Work billed"
          description={
            <span className="flex flex-wrap items-center gap-1.5">
              From {basis.measurements.length} verified {basis.measurements.length === 1 ? 'sheet' : 'sheets'}:
              {basis.measurements.map((m) => (
                <Badge key={m.id} tone="blue" size="sm">
                  {m.docNo} · {formatDate(m.mbDate)}
                </Badge>
              ))}
            </span>
          }
        >
          <RaLinesTable lines={basis.lines} grossPaise={amounts.grossPaise} />
        </Card>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          <div className="min-w-0 space-y-5">
            <Card title="Deductions" description="Advance recovered and any other recovery from the contractor, each with its reason.">
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label={basis.gstRegistered ? "Contractor's tax invoice no." : "Contractor's bill no. (optional)"}
                    hint={basis.gstRegistered ? 'Needed before submitting: GSTR-2B matches the input credit by it' : undefined}
                  >
                    <Input value={billNo} maxLength={50} placeholder="As on their bill or invoice" onChange={(e) => setBillNo(e.target.value)} />
                  </Field>
                  {basis.advanceMaxPaise !== null || basis.advanceDefaultPaise > 0 || advancePaise > 0 ? (
                    <Field
                      label="Advance recovered"
                      error={tried ? advanceErr : undefined}
                      hint={
                        basis.advanceMaxPaise !== null
                          ? `Suggested ${formatINR(basis.advanceDefaultPaise)} · up to ${formatINR(basis.advanceMaxPaise)}`
                          : undefined
                      }
                    >
                      <MoneyInput
                        value={advanceValue}
                        invalid={tried && !!advanceErr}
                        onChange={(p) => {
                          setAdvanceTouched(true);
                          setAdvance(p);
                        }}
                      />
                    </Field>
                  ) : (
                    <Field label="Advance recovered" hint="No advance on this order">
                      <Input value="—" disabled />
                    </Field>
                  )}
                </div>
                {deductions.length > 0 && (
                  <ul className="space-y-3">
                    {deductions.map((d, n) => {
                      const e: { reason?: string; amount?: string } = tried ? dErr(d) : {};
                      return (
                        <li
                          key={d.key}
                          className="grid gap-2 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70 sm:grid-cols-[11rem_minmax(0,1fr)_9rem_2.25rem] sm:items-end"
                        >
                          <Field compact label="Kind" hint={d.recoveryId ? 'From site stock' : undefined}>
                            <Select
                              value={d.kind}
                              disabled={!!d.recoveryId}
                              onChange={(ev) =>
                                setD(d.key, {
                                  kind: ev.target.value as RaDeductionKind,
                                })
                              }
                            >
                              {RA_DEDUCTION_KINDS.map((k) => (
                                <option key={k} value={k}>
                                  {RA_DEDUCTION_LABEL[k]}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          <Field compact label="Reason" error={e.reason}>
                            <Input
                              value={d.reason}
                              maxLength={300}
                              aria-invalid={!!e.reason}
                              placeholder="e.g. 12 bags cement over the norm"
                              onChange={(ev) => setD(d.key, { reason: ev.target.value })}
                            />
                          </Field>
                          <Field compact label="Amount" error={e.amount}>
                            <MoneyInput
                              value={d.amountPaise}
                              invalid={!!e.amount}
                              disabled={!!d.recoveryId}
                              onChange={(p) => setD(d.key, { amountPaise: p })}
                            />
                          </Field>
                          <IconButton
                            icon={Trash2}
                            label={`Remove deduction ${n + 1}`}
                            onClick={() => setDeductions((ds) => ds.filter((x) => x.key !== d.key))}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!!materialRows?.length && (
                  <MaterialCheckPanel
                    rows={materialRows}
                    added={deductions.some((d) => d.kind === 'excess_material')}
                    onAdd={(paise, reason) => setDeductions((ds) => [...ds, { key: ++dkey, kind: 'excess_material', reason, amountPaise: paise }])}
                  />
                )}
                <SiteRecoveries
                  rows={rows}
                  selected={selected}
                  error={recoveries.error}
                  checking={recoveries.isFetching}
                  onCheck={() => {
                    void checkRecoveries();
                  }}
                  billId={ra?.id ?? savedId ?? undefined}
                  chosen={new Set(deductions.flatMap((d) => (d.recoveryId ? [d.recoveryId] : [])))}
                  onToggle={(r, on) =>
                    setDeductions((ds) =>
                      on
                        ? [
                            ...ds,
                            {
                              key: ++dkey,
                              kind: r.sourceType === 'wastage' ? 'wastage' : 'other',
                              reason: `${r.sourceNo}: ${r.description}`.slice(0, 300),
                              amountPaise: r.amountPaise,
                              recoveryId: r.id,
                              recoverySnapshot: r,
                            },
                          ]
                        : ds.filter((d) => d.recoveryId !== r.id),
                    )
                  }
                />
                <Button
                  variant="secondary"
                  icon={Plus}
                  onClick={() =>
                    setDeductions((ds) => [
                      ...ds,
                      {
                        key: ++dkey,
                        kind: 'wastage',
                        reason: '',
                        amountPaise: null,
                      },
                    ])
                  }
                >
                  Add a deduction
                </Button>
              </div>
            </Card>
            <Card title="Note (optional)">
              <Textarea rows={2} aria-label="Note" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Card>
          </div>
          <div className="min-w-0 space-y-3 lg:sticky lg:top-[calc(5rem+var(--erp-update-height,0px))]">
            <TotalsPanel label="Bill totals" live className="md:max-w-none" rows={raTotalsRows(amounts, basis)} />
            {!basis.gstRegistered && <p className="px-1 text-label text-slate-500">The contractor is not GST-registered: no GST on this bill.</p>}
            {basis.gstRegistered && !basis.itcEligible && (
              <p className="px-1 text-label text-slate-500">GST on this site's work is not claimable (not a turnkey site): it is added to the cost.</p>
            )}
            {basis.previousGrossPaise > 0 && (
              <p className="px-1 text-label text-slate-500">Billed on earlier RA bills: {formatINR(basis.previousGrossPaise)} gross.</p>
            )}
            {tried && negative && (
              <Callout tone="danger" title="Deductions are more than the bill">
                <p>Reduce the advance or the other deductions.</p>
              </Callout>
            )}
          </div>
        </div>
      </fieldset>
      {recoveryBlocked && (
        <Callout tone="warning" title="Site deductions need review">
          <p>Your entries are kept. Check site deductions, or remove the affected deduction before saving.</p>
        </Callout>
      )}
      <ErrorBanner error={save.error} />
      {ra && !savedId && staleDraft && (
        <Callout tone="warning" title="This bill has changed">
          <p>Your entries are still here. Compare the saved bill in a separate tab before reopening it to edit.</p>
          <a href={`/ra-bills/${encodeURIComponent(ra.id)}`} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">
            Open saved bill
          </a>
        </Callout>
      )}
      {savedId && save.isError && (
        <Callout tone="warning" title="Check the saved bill">
          <p>Your bill was saved. Open it to check its current status before making another change.</p>
          <a href={`/ra-bills/${encodeURIComponent(savedId)}`} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 hover:underline">
            Open saved bill
          </a>
        </Callout>
      )}
      <StickyBar>
        <div className="flex items-center gap-2 sm:gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            Net payable <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amounts.netPayablePaise)}</span>
          </p>
          {onCancel && (
            <Button variant="ghost" className="hidden sm:inline-flex" disabled={save.isPending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <span className="flex-1 sm:hidden" />
          <Button
            type="submit"
            variant="secondary"
            icon={Calculator}
            disabled={save.isPending || !!savedId || staleDraft || basisBlocked || recoveryBlocked}
            loading={save.isPending && save.variables === false}
          >
            {ra ? 'Save' : 'Save draft'}
          </Button>
          <Button
            icon={Send}
            disabled={save.isPending || !!savedId || staleDraft || basisBlocked || recoveryBlocked}
            loading={save.isPending && save.variables === true}
            onClick={() => go(true)}
          >
            {ra ? 'Save and submit' : 'Submit'}
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

/**
 * The contractor's open site recoveries (wastage and lost tools charged to them, GET
 * /api/wastage/recoverable), each offered as a deduction line. Approving the bill marks the
 * ticked ones recovered; one already on another RA bill is shown but cannot be ticked.
 */
function SiteRecoveries({
  rows,
  selected,
  error,
  checking,
  onCheck,
  billId,
  chosen,
  onToggle,
}: {
  rows: Recoverable['recoveries'];
  selected: DeductionValues[];
  error: unknown;
  checking: boolean;
  onCheck: () => void;
  billId?: string;
  chosen: Set<string>;
  onToggle: (r: Recoverable['recoveries'][number], on: boolean) => void;
}) {
  const missing = selected.flatMap((d) => (d.recoverySnapshot && !rows.some((r) => r.id === d.recoveryId) ? [d.recoverySnapshot] : []));
  const available = rows.filter((r) => !r.heldBy || r.heldBy.raBillId === billId).reduce((sum, r) => sum + r.amountPaise, 0);
  const held = rows.filter((r) => r.heldBy && r.heldBy.raBillId !== billId).reduce((sum, r) => sum + r.amountPaise, 0);
  return (
    <div className="rounded-lg ring-1 ring-amber-200 bg-amber-50/60 p-3">
      <p className="flex items-center gap-2 text-sm font-medium text-slate-800">
        <PackageX className="size-4 text-amber-700" aria-hidden="true" />
        Recoverable from site stock
      </p>
      <p className="mt-1 text-sm">Available on this bill · {formatINR(available)}</p>
      <p className="text-sm">Held by other RA bills · {formatINR(held)}</p>
      <Button variant="secondary" disabled={checking} onClick={onCheck}>
        Check site deductions
      </Button>
      {!!error && (
        <Callout tone="warning" title="Could not check site deductions">
          <p>Your selected deductions are kept. Try checking again.</p>
        </Callout>
      )}
      <p className="mt-0.5 text-label text-slate-500">Wastage and lost tools charged to this contractor. Tick to deduct one in full on this bill.</p>
      <ul className="mt-2 divide-y divide-amber-200/70">
        {[...rows, ...missing].map((r) => {
          const elsewhere = r.heldBy && r.heldBy.raBillId !== billId ? r.heldBy : null;
          return (
            <li key={r.id} className="flex items-start gap-3 py-1">
              <Checkbox
                className="min-w-0 flex-1"
                checked={chosen.has(r.id)}
                disabled={!!elsewhere || missing.some((m) => m.id === r.id) || checking || !!error}
                onChange={(e) => onToggle(r, e.target.checked)}
                label={
                  <span className="flex flex-wrap items-center gap-x-2">
                    {r.sourceNo}
                    <Badge tone="slate" size="sm">
                      {r.projectCode}
                    </Badge>
                  </span>
                }
                description={elsewhere ? `${r.description} · on RA bill ${elsewhere.raSeq} (${elsewhere.status})` : r.description}
              />
              <span className="pt-2 text-sm font-semibold text-slate-900 tabular-nums md:pt-1.5">{formatINR(r.amountPaise)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
