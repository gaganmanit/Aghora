import { formatINR, GST_RECON_LABEL, GSTR2B_CDNR_UNVERIFIED, type GstReconStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, FileJson, Flag, RefreshCw, ShieldAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { bpsPct, readText } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Card, cn, DataTable, Dialog, EmptyState, Field, formatDate, Money, SegmentedTabs, Textarea, toast, type BadgeTone, type Column } from '../../components/ui';
import { GST_KEY, type GstHold, type ReconItem, type ReconSummary } from './types';

const STATUS_TONE: Record<GstReconStatus, BadgeTone> = {
  matched: 'green',
  amount_mismatch: 'red',
  date_mismatch: 'amber',
  gstin_mismatch: 'red',
  missing_in_books: 'violet',
  missing_in_2b: 'amber',
};

type Filter = 'issues' | 'mismatch' | 'missing_in_books' | 'missing_in_2b' | 'matched' | 'all';
const FILTERS: Record<Filter, (i: ReconItem) => boolean> = {
  issues: (i) => (i.status !== 'matched' || i.itcAtRiskPaise > 0) && i.resolution !== 'accepted',
  mismatch: (i) => i.status === 'amount_mismatch' || i.status === 'date_mismatch' || i.status === 'gstin_mismatch',
  missing_in_books: (i) => i.status === 'missing_in_books',
  missing_in_2b: (i) => i.status === 'missing_in_2b',
  matched: (i) => i.status === 'matched',
  all: () => true,
};

function Resolution({ item }: { item: ReconItem }) {
  if (item.status === 'matched' && item.itcAtRiskPaise === 0) return null;
  if (item.resolution === 'accepted') return <Badge tone="green" size="sm">Accepted</Badge>;
  if (item.resolution === 'flagged')
    return (
      <Badge tone="red" size="sm" dot>
        GST held
      </Badge>
    );
  return <Badge tone="slate" size="sm">Open</Badge>;
}

/** Imports a GSTR-2B JSON file downloaded from the GST portal for the period. */
export function ImportDialog({ period, onClose }: { period: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const run = useMutation({
    mutationFn: async () => api<{ import: { period: string; invoiceCount: number; creditNoteCount?: number }; warnings: string[]; recon: ReconSummary }>('/api/gst/gstr2b/import', { method: 'POST', body: { content: await readText(file!), fileName: file!.name } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: GST_KEY });
      toast.success(`GSTR-2B imported: ${r.import.invoiceCount} invoices${r.import.creditNoteCount ? `, ${r.import.creditNoteCount} credit notes` : ''}`, toastWarnings(r.warnings) || `Matched ${bpsPct(r.recon.matchRateBps)} of bills for ${r.import.period}`);
      onClose();
    },
  });
  return (
    <Dialog
      title="Import GSTR-2B"
      icon={FileJson}
      description={
        <>
          On the GST portal open <span className="font-medium text-slate-700">Returns → GSTR-2B</span>, choose the month and download the JSON file. The period is read from the file
          (you are viewing {period}); a new file for the same month replaces the earlier one.
        </>
      }
      onClose={onClose}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Upload} disabled={!file} loading={run.isPending} onClick={() => run.mutate()}>
            Import and reconcile
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-4 py-8 text-center hover:border-blue-400 hover:bg-blue-50/40">
          <FileJson className="size-8 text-slate-400" aria-hidden="true" />
          <span className="text-sm font-medium text-slate-900">{file ? file.name : 'Choose the GSTR-2B JSON file'}</span>
          <span className="text-label text-slate-500">{file ? `${(file.size / 1024).toFixed(0)} KB` : 'Portal download (.json), up to 25 MB'}</span>
          <input type="file" accept=".json,application/json" className="sr-only" aria-label="GSTR-2B file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

function ResolveDialog({ item, resolution, changed, onClose }: { item: ReconItem; resolution: 'accepted' | 'flagged' | 'open'; changed: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState(item.note ?? '');
  const [conflict, setConflict] = useState(false);
  const run = useMutation({
    mutationFn: () => api(`/api/gst/reconciliation/${item.id}/resolve`, { method: 'POST', headers: item.revision ? { 'if-match': JSON.stringify(item.revision) } : undefined, body: { resolution, note: note.trim() || undefined } }),
    onError: async error => {
      if (error instanceof ApiError && ['RECON_STALE', 'RECON_ITEM_NOT_FOUND'].includes(error.code)) {
        setConflict(true);
        await qc.invalidateQueries({ queryKey: GST_KEY });
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: GST_KEY });
      toast.success(resolution === 'flagged' ? 'Flagged: GST held from the supplier' : resolution === 'accepted' ? 'Accepted' : 'Reopened');
      onClose();
    },
  });
  const title = resolution === 'flagged' ? 'Flag and hold GST' : resolution === 'accepted' ? 'Accept this difference' : 'Reopen';
  return (
    <Dialog
      title={title}
      tone={resolution === 'flagged' ? 'danger' : 'default'}
      icon={resolution === 'flagged' ? Flag : Check}
      description={
        resolution === 'flagged'
          ? `Hold ${formatINR(item.itcAtRiskPaise)} of GST from ${item.partyName ?? item.supplierName ?? 'the supplier'} until they correct invoice ${item.invoiceNo}. The owner and accountants are notified.`
          : resolution === 'accepted'
            ? `Mark ${item.invoiceNo} as checked and remove it from ITC at risk.`
            : 'Back to the open list.'
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={resolution === 'flagged' ? 'danger' : 'primary'} disabled={conflict || changed || (resolution !== 'open' && !note.trim())} loading={run.isPending} onClick={() => run.mutate()}>
            {title}
          </Button>
        </>
      }
    >
      {resolution !== 'open' && (
        <Field label={resolution === 'flagged' ? 'Reason (sent to the supplier follow-up)' : 'Note'} hint="Required">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={resolution === 'flagged' ? 'e.g. Supplier to amend the invoice value in GSTR-1' : 'e.g. Date typo by supplier; ITC fine'} />
        </Field>
      )}
      <div className="mt-3">
        {!conflict && !changed && <ErrorBanner error={run.error} />}
        {(conflict || changed) && <Callout tone="warning" title="The reconciliation changed" action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void qc.invalidateQueries({ queryKey: GST_KEY })}>Refresh reconciliation</Button>}>
          {resolution !== 'open' && 'Your note is still here. '}Review the current bill before making a decision.
        </Callout>}
      </div>
    </Dialog>
  );
}

const amountCell = (books: number | null, portal: number | null, mismatch: boolean) => (
  <div className="text-right leading-5 tabular-nums">
    <div className={cn('text-slate-900', mismatch && 'font-semibold text-red-700')}>{books === null ? '—' : formatINR(books)}</div>
    <div className="text-label text-slate-500">{portal === null ? 'Not in 2B' : `2B ${formatINR(portal)}`}</div>
  </div>
);

export function ReconTab({ period, canManage, onImport }: { period: string; canManage: boolean; onImport: () => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('issues');
  const [acting, setActing] = useState<{ item: ReconItem; resolution: 'accepted' | 'flagged' | 'open' } | null>(null);
  const data = useQuery({ queryKey: [...GST_KEY, 'recon', period], queryFn: () => api<{ summary: ReconSummary; items: ReconItem[] }>(`/api/gst/reconciliation?period=${period}`), refetchOnWindowFocus: 'always' });
  const holds = useQuery({ queryKey: [...GST_KEY, 'holds'], queryFn: () => api<GstHold[]>('/api/gst/holds'), refetchOnWindowFocus: 'always' });
  const rerun = useMutation({
    mutationFn: () => api<ReconSummary>('/api/gst/reconcile', { method: 'POST', body: { period } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: GST_KEY });
      toast.success('Reconciled again with the latest bills');
    },
  });
  const s = data.data?.summary;
  const allItems = data.data?.items ?? [];
  // Pass 8, 1.3: supplier credit notes against our debit notes are listed in their own section.
  const credits = allItems.filter(i => !i.stale && i.docType === 'credit_note');
  const items = allItems.filter(i => !i.stale && i.docType !== 'credit_note');
  const staleItems = allItems.filter(i => i.stale);
  const dialogItem = acting && allItems.find(i => i.id === acting.item.id);
  const changed = !!acting && !data.isFetching && !data.isPending && !data.error && (!dialogItem || !!dialogItem.stale || (acting.item.revision !== undefined && acting.item.revision !== dialogItem.revision));
  const dialog = acting && <ResolveDialog key="resolve-dialog" item={acting.item} resolution={acting.resolution} changed={changed} onClose={() => setActing(null)} />;
  const rows = items.filter(FILTERS[filter]);
  const n = (f: Filter) => items.filter(FILTERS[f]).length;

  const columns: Column<ReconItem>[] = [
    {
      header: 'Supplier',
      cell: (i) => (
        <div className="min-w-[12rem]">
          <p className="truncate font-medium text-slate-900">{i.partyName ?? i.supplierName ?? 'Unknown supplier'}</p>
          <p className="text-label text-slate-500 tabular-nums">{i.ctin ?? 'No GSTIN'}</p>
        </div>
      ),
    },
    {
      header: 'Invoice',
      cell: (i) => (
        <div className="leading-5">
          {i.billId ? (
            <Link to="/bills/$id" params={{ id: i.billId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
              {i.invoiceNo}
            </Link>
          ) : i.debitNoteId ? (
            <Link to="/debit-notes/$id" params={{ id: i.debitNoteId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
              {i.invoiceNo}
            </Link>
          ) : i.raBillId ? (
            <Link to="/ra-bills/$id" params={{ id: i.raBillId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
              {i.invoiceNo}
            </Link>
          ) : (
            <span className="font-medium text-slate-900 tabular-nums">{i.invoiceNo}</span>
          )}
          <p className={cn('text-label tabular-nums', i.status === 'date_mismatch' ? 'font-medium text-amber-800' : 'text-slate-500')}>
            {formatDate(i.booksDate ?? i.portalDate)}
            {i.status === 'date_mismatch' && ` · 2B ${formatDate(i.portalDate)}`}
          </p>
        </div>
      ),
    },
    { header: 'Taxable', numeric: true, hideOnSmall: true, cell: (i) => amountCell(i.booksTaxablePaise, i.portalTaxablePaise, i.status === 'amount_mismatch') },
    { header: 'GST', numeric: true, cell: (i) => amountCell(i.booksTaxPaise, i.portalTaxPaise, i.status === 'amount_mismatch') },
    { header: 'ITC at risk', numeric: true, cell: (i) => (
        <span className={cn('whitespace-nowrap tabular-nums', i.itcAtRiskPaise === 0 ? 'text-slate-400' : i.resolution !== 'accepted' ? 'font-semibold text-red-700' : 'text-slate-700')}>
          {formatINR(i.itcAtRiskPaise)}
        </span>
      ) },
    {
      header: 'Status',
      cell: (i) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={STATUS_TONE[i.status]} size="sm">
            {GST_RECON_LABEL[i.status]}
          </Badge>
          <Resolution item={i} />
          {i.detail && <p className="max-w-sm text-xs text-slate-600">{i.detail}</p>}
        </div>
      ),
    },
    {
      header: 'Action',
      srOnlyHeader: true,
      width: '1px',
      cell: (i) =>
        canManage && (i.status !== 'matched' || i.itcAtRiskPaise > 0) ? (
          <div className="flex justify-end gap-1.5">
            {i.resolution === 'open' ? (
              <>
                <Button size="sm" variant="secondary" icon={Check} onClick={() => setActing({ item: i, resolution: 'accepted' })}>
                  Accept
                </Button>
                {i.itcAtRiskPaise > 0 && <Button size="sm" variant="danger-soft" icon={Flag} onClick={() => setActing({ item: i, resolution: 'flagged' })}>
                  Flag
                </Button>}
              </>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setActing({ item: i, resolution: 'open' })}>
                Reopen
              </Button>
            )}
          </div>
        ) : null,
    },
  ];

  const fallback = data.isPending ? <DataTable columns={columns} rows={[]} rowKey={(i) => i.id} loading />
    : data.error ? <><ErrorBanner error={data.error} /><Button variant="secondary" onClick={() => void data.refetch()}>Retry reconciliation</Button></>
    : !s?.import && allItems.length === 0 ? <>
      <EmptyState bordered icon={FileJson} title={`No GSTR-2B for ${period} yet`} description="Import the month's GSTR-2B JSON from the GST portal to check every purchase bill against what suppliers filed."
        action={canManage ? <Button icon={Upload} onClick={onImport}>Import GSTR-2B</Button> : undefined} />
      {canManage && <Button className="mt-3" variant="secondary" icon={RefreshCw} loading={rerun.isPending} onClick={() => rerun.mutate()}>Reconcile again</Button>}
      <ErrorBanner error={rerun.error} />
    </> : null;

  return (
    <div className="space-y-5">
      {fallback ?? <>
      <div className="flex flex-wrap items-center justify-between gap-3">
      {s?.import && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-card">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-600">
            <FileJson className="size-4 text-slate-400" aria-hidden="true" />
            <span className="font-medium text-slate-900 wrap-anywhere">{s.import.fileName ?? 'GSTR-2B'}</span>
            <span aria-hidden="true">·</span>
            <span>{s.import.invoiceCount} {s.import.invoiceCount === 1 ? 'invoice' : 'invoices'}</span>
            {!!s.import.creditNoteCount && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {s.import.creditNoteCount} {s.import.creditNoteCount === 1 ? 'credit note' : 'credit notes'}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>imported {new Date(s.import.importedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</span>
            {s.import.skipped.length > 0 && (
              <Badge tone="slate" size="sm">
                Not reconciled: {s.import.skipped.map((k) => `${k.section.toUpperCase()} ${k.count}`).join(', ')}
              </Badge>
            )}
          </p>
        </div>
      )}
      {canManage && <Button size="sm" variant="secondary" icon={RefreshCw} loading={rerun.isPending} onClick={() => rerun.mutate()}>Reconcile again</Button>}
      </div>
      {(staleItems.length > 0 || (s?.staleCount ?? 0) > 0) && <section aria-label="Bills needing reconciliation" className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
        <h3 className="text-sm font-semibold text-amber-950">Reconciliation needs refreshing</h3>
        <p className="text-sm text-amber-900">These bills changed and no longer count towards risk or supplier holds. {canManage ? 'Choose Reconcile again to update the list.' : 'Ask an accountant to reconcile again.'}</p>
        <ul className="space-y-2 text-sm">{staleItems.map(i => <li key={i.id} className="wrap-anywhere">
          {i.billId ? <Link to="/bills/$id" params={{ id: i.billId }} className="font-medium text-amber-950 underline">{i.invoiceNo}</Link>
            : i.raBillId ? <Link to="/ra-bills/$id" params={{ id: i.raBillId }} className="font-medium text-amber-950 underline">{i.invoiceNo}</Link> : i.invoiceNo}
          <span className="ml-2 text-amber-900">{i.staleReason === 'reported_later' ? 'Reported in another period' : 'Bill changed'}</span>
        </li>)}</ul>
      </section>}
      <ErrorBanner error={rerun.error} />

      {(items.length > 0 || !staleItems.length) && <DataTable
        label="GSTR-2B reconciliation"
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        pageSize={25}
        toolbar={
          <SegmentedTabs
            label="Show"
            value={filter}
            onChange={setFilter}
            tabs={[
              { id: 'issues', label: 'To review', count: n('issues') },
              { id: 'mismatch', label: 'Mismatch', count: n('mismatch') },
              { id: 'missing_in_books', label: 'Not in books', count: n('missing_in_books') },
              { id: 'missing_in_2b', label: 'Not in 2B', count: n('missing_in_2b') },
              { id: 'matched', label: 'Matched', count: n('matched') },
              { id: 'all', label: 'All', count: items.length },
            ]}
          />
        }
        empty={staleItems.length ? 'No other bills in this group.' : filter === 'issues' ? { icon: Check, title: 'Nothing to review', description: 'Every bill matches the suppliers’ filings or has been checked.' } : 'No invoices in this group.'}
        mobileCard={(i) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{i.partyName ?? i.supplierName ?? 'Unknown supplier'}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {i.invoiceNo} · {formatDate(i.booksDate ?? i.portalDate)}
                </p>
              </div>
              <Badge tone={STATUS_TONE[i.status]} size="sm">
                {GST_RECON_LABEL[i.status]}
              </Badge>
            </div>
            {i.detail && <p className="text-label text-slate-600">{i.detail}</p>}
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-slate-500">
                ITC at risk <Money paise={i.itcAtRiskPaise} className="font-semibold text-slate-900" />
              </span>
              <Resolution item={i} />
            </div>
            {canManage && (i.status !== 'matched' || i.itcAtRiskPaise > 0) && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                {i.resolution === 'open' ? <>
                  <Button size="sm" variant="secondary" icon={Check} onClick={() => setActing({ item: i, resolution: 'accepted' })}>Accept</Button>
                  {i.itcAtRiskPaise > 0 && <Button size="sm" variant="danger-soft" icon={Flag} onClick={() => setActing({ item: i, resolution: 'flagged' })}>Flag</Button>}
                </> : <Button size="sm" variant="ghost" onClick={() => setActing({ item: i, resolution: 'open' })}>Reopen</Button>}
              </div>
            )}
          </div>
        )}
      />}

      {(credits.length > 0 || !!s?.import?.creditNoteCount) && (
        <section aria-labelledby="credit-notes-h" className="space-y-3">
          <div>
            <h3 id="credit-notes-h" className="text-sm font-semibold text-slate-900">Credit notes</h3>
            <p className="text-label text-slate-500">Suppliers' credit notes in GSTR-2B against our debit notes, by the supplier's credit note number.</p>
          </div>
          {!!s?.import?.creditNoteCount && <Callout tone="warning">{GSTR2B_CDNR_UNVERIFIED}</Callout>}
          <DataTable
            label="Credit notes in GSTR-2B"
            columns={columns.map((c) => (c.header === 'Invoice' ? { ...c, header: 'Credit note' } : c))}
            rows={credits}
            rowKey={(i) => i.id}
            pageSize={25}
            empty="No credit notes this month."
          />
        </section>
      )}

      <ErrorBanner error={holds.error} />
      {holds.error && <Button size="sm" variant="secondary" onClick={() => void holds.refetch()}>Retry supplier holds</Button>}
      {!holds.error && (holds.data?.length ?? 0) > 0 && (
        <Card title="GST to hold from suppliers" description="GST flagged for follow-up and amounts still under review across all months." flush>
          <ul className="divide-y divide-slate-100">
            {holds.data!.map((h) => (
              <li key={h.partyId} className="flex items-center gap-3 px-4 py-3 md:px-5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
                  <ShieldAlert className="size-[18px]" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{h.partyName}</p>
                  <p className="text-label text-slate-500">
                    {h.invoices} invoice{h.invoices === 1 ? '' : 's'}
                    {h.openPaise > 0 && ` · ${formatINR(h.openPaise)} still to review`}
                  </p>
                </div>
                <div className="text-right">
                  <p className={cn('text-sm font-semibold tabular-nums', h.flaggedPaise > 0 ? 'text-red-700' : 'text-slate-400')}>{formatINR(h.flaggedPaise)}</p>
                  <p className="text-micro text-slate-500">held</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {filter === 'issues' && rows.some((r) => r.detail) && (
        <Callout tone="info" title="How the match works">
          The comparison uses the supplier GSTIN, financial year and invoice number. It checks the date and allows ₹1 for rounding on taxable value and tax. Review any unavailable credit before accepting a difference.
        </Callout>
      )}

      </>}
      {dialog}
    </div>
  );
}

/** The import's warnings for the toast. The credit-note field note is left out: the Credit notes section shows it. */
export function toastWarnings(warnings: string[]): string {
  return warnings.filter((w) => w !== GSTR2B_CDNR_UNVERIFIED).join(' ');
}
