import { beyondTolerance, formatINR, qtyToMilli } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CheckCheck, ClipboardCheck, Save, Send, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, Callout, Card, cn, DataTable, DocPageSkeleton, formatDate, Input, PageHeader, SearchInput, Select, StatusBadge, StickyBar, toast, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { matches } from '../../components/DocStatusTabs';
import { useItems } from '../purchase/parts';
import { Figure } from './parts';
import { docKey, listKey, QTY_RE, qtyUnit, signedQty, STOCK_CONTROL_PATH, type AuditDetail, type AuditLine } from './types';

const STEPS = { submit: 'Count submitted', approve: 'Approved: stock adjusted', reject: 'Sent back for recount', cancel: 'Cancelled and reversed', discard: 'Discarded' };
const AUDITS = `${STOCK_CONTROL_PATH}/audits`;

export function AuditDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('stock_audit', id), queryFn: () => api<AuditDetail>(`/api/stock-audits/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={AUDITS} backLabel="Stock audits" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return q.data.status === 'draft' && q.data.createdBy === me.id ? <CountSheet key={q.data.id} a={q.data} /> : <AuditView a={q.data} />;
}

function Header({ a, actions }: { a: AuditDetail; actions?: React.ReactNode }) {
  return (
    <PageHeader
      eyebrow={<BackLink to={AUDITS}>Stock audits</BackLink>}
      title={a.docNo ? `Stock audit ${a.docNo}` : 'Count sheet'}
      badge={<StatusBadge status={a.status} />}
      meta={
        <>
          <span className="font-medium text-slate-700">
            {a.projectCode} {a.projectName}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">Counted on {formatDate(a.auditDate)}</span>
          <span aria-hidden="true">·</span>
          <span>Tolerance {a.tolerancePct}%</span>
        </>
      }
      actions={actions}
    />
  );
}

interface Count {
  counted: string;
  remark: string;
}

/** The person counting: book quantity per item, a box for what was found, a remark when it differs. */
function CountSheet({ a }: { a: AuditDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const items = useItems();
  const [q, setQ] = useState('');
  const [counts, setCounts] = useState<Record<string, Count>>(() =>
    Object.fromEntries(a.lines.map((l) => [l.itemId, { counted: l.countedQty === null ? '' : String(Number(l.countedQty)), remark: l.remark ?? '' }])),
  );
  const [extra, setExtra] = useState<AuditLine[]>([]);
  const [adding, setAdding] = useState('');
  const lines = [...a.lines, ...extra];
  const set = (itemId: string, patch: Partial<Count>) => setCounts((c) => ({ ...c, [itemId]: { ...(c[itemId] ?? { counted: '', remark: '' }), ...patch } }));

  const bad = lines.filter((l) => {
    const c = counts[l.itemId]?.counted.trim() ?? '';
    return c !== '' && !QTY_RE.test(c);
  });
  const counted = lines.filter((l) => QTY_RE.test(counts[l.itemId]?.counted.trim() ?? '')).length;
  const flagged = lines.filter((l) => {
    const c = counts[l.itemId]?.counted.trim() ?? '';
    return QTY_RE.test(c) && beyondTolerance(qtyToMilli(l.bookQty), qtyToMilli(c), a.tolerancePct);
  });
  const shown = lines.filter((l) => matches(q, l.itemName, l.itemCode));
  const onSheet = new Set(lines.map((l) => l.itemId));
  const addable = (items.data ?? []).filter((i) => i.active && !onSheet.has(i.id));

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      await api(`/api/stock-audits/${a.id}`, {
        method: 'PATCH',
        body: {
          lines: lines.map((l) => {
            const c = counts[l.itemId] ?? { counted: '', remark: '' };
            return { itemId: l.itemId, countedQty: c.counted.trim() === '' ? null : c.counted.trim(), remark: c.remark.trim() || null };
          }),
        },
      });
      return submit ? api<AuditDetail>(`/api/stock-audits/${a.id}/submit`, { method: 'POST', body: {} }) : api<AuditDetail>(`/api/stock-audits/${a.id}`);
    },
    onSuccess: async (saved, submit) => {
      setExtra([]);
      qc.setQueryData(docKey('stock_audit', a.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('stock_audit') }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success(submit ? 'Count submitted for approval' : 'Counts saved');
    },
  });
  const discard = useMutation({
    mutationFn: () => api(`/api/stock-audits/${a.id}/discard`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: listKey('stock_audit') });
      toast.success('Count sheet discarded');
      void navigate({ to: AUDITS });
    },
  });

  const addItem = (itemId: string) => {
    const it = addable.find((i) => i.id === itemId);
    if (!it) return;
    setExtra((e) => [...e, { itemId: it.id, itemCode: it.code, itemName: it.name, category: it.category, uom: it.uom, bookQty: '0', countedQty: null, remark: null, flagged: false, varianceQty: null, variancePct: null }]);
    setAdding('');
  };

  return (
    <div className="pb-4">
      <Header
        a={a}
        actions={
          <Button variant="danger-soft" disabled={discard.isPending} loading={discard.isPending} onClick={() => discard.mutate()}>
            Discard
          </Button>
        }
      />
      <div className="mb-5 grid grid-cols-3 gap-3">
        <Figure label="Counted" value={`${counted} of ${lines.length}`} />
        <Figure label="Beyond tolerance" value={flagged.length} tone={flagged.length ? 'red' : 'green'} sub={`More than ${a.tolerancePct}% off the book`} />
        <Figure label="Same as book" value={lines.filter((l) => (counts[l.itemId]?.counted.trim() ?? '') !== '' && Number(counts[l.itemId]!.counted) === Number(l.bookQty)).length} />
      </div>
      <Card flush>
        <div className="flex flex-col gap-3 border-b border-slate-200 p-3 sm:flex-row sm:items-center md:p-4">
          <SearchInput value={q} onChange={setQ} placeholder="Find an item" label="Find an item" />
          <Button
            variant="secondary"
            size="sm"
            icon={CheckCheck}
            onClick={() => {
              for (const l of lines) if ((counts[l.itemId]?.counted ?? '') === '') set(l.itemId, { counted: String(Number(l.bookQty)) });
            }}
          >
            Fill the rest as book
          </Button>
        </div>
        <ul className="divide-y divide-slate-100">
          {shown.map((l) => {
            const c = counts[l.itemId] ?? { counted: '', remark: '' };
            const v = c.counted.trim();
            const ok = QTY_RE.test(v);
            const diff = ok ? Number(v) - Number(l.bookQty) : 0;
            const flag = ok && beyondTolerance(qtyToMilli(l.bookQty), qtyToMilli(v), a.tolerancePct);
            return (
              <li key={l.itemId} className={cn('grid gap-3 px-4 py-3.5 md:grid-cols-[minmax(0,1fr)_11rem_minmax(0,16rem)] md:items-center md:px-5', flag && 'bg-red-50/40')}>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-slate-900">{l.itemName}</p>
                  <p className="mt-0.5 text-label text-slate-500">
                    Book {qtyUnit(l.bookQty, l.uom)} · {l.itemCode}
                    {ok && diff !== 0 && (
                      <span className={cn('ml-2 font-semibold tabular-nums', flag ? 'text-red-700' : 'text-amber-800')}>
                        {signedQty(diff)} {l.uom}
                      </span>
                    )}
                    {ok && diff === 0 && <span className="ml-2 font-medium text-emerald-700">Matches</span>}
                  </p>
                </div>
                <div className="relative">
                  <input
                    aria-label={`${l.itemName} counted`}
                    inputMode="decimal"
                    placeholder="Count"
                    value={c.counted}
                    aria-invalid={(v !== '' && !ok) || undefined}
                    onChange={(e) => set(l.itemId, { counted: e.target.value })}
                    className="block h-12 w-full rounded-lg border border-slate-300 bg-white pr-14 pl-3 text-right text-lg font-semibold text-slate-900 tabular-nums shadow-xs placeholder:text-base placeholder:font-normal placeholder:text-slate-400 focus:border-blue-500 focus:ring-3 focus:ring-blue-500/15 focus:outline-none aria-[invalid=true]:border-red-500 md:h-10 md:text-base"
                  />
                  <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-500">{l.uom}</span>
                </div>
                {ok && diff !== 0 ? (
                  <Input aria-label={`${l.itemName} remark`} placeholder={flag ? 'Why is it different? (needed)' : 'Remark'} maxLength={200} value={c.remark} onChange={(e) => set(l.itemId, { remark: e.target.value })} />
                ) : (
                  <span className="hidden md:block" />
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50/60 p-3 sm:flex-row sm:items-center md:p-4">
          <span className="text-sm text-slate-600">Found something not on the sheet?</span>
          <Select aria-label="Add an item found at site" wrapperClassName="sm:w-72" value={adding} onChange={(e) => addItem(e.target.value)}>
            <option value="">Add an item…</option>
            {addable.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({i.code})
              </option>
            ))}
          </Select>
        </div>
      </Card>
      {bad.length > 0 && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700">
          Counts are numbers, up to 3 decimals: check {bad.map((l) => l.itemName).join(', ')}.
        </p>
      )}
      <div className="mt-4">
        <ErrorBanner error={save.error ?? discard.error} />
      </div>
      <StickyBar>
        <div className="flex items-center gap-3">
          <p className="mr-auto hidden text-sm text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{counted}</span> of {lines.length} counted
            {flagged.length > 0 && <span className="ml-2 font-medium text-red-700">· {flagged.length} beyond tolerance</span>}
          </p>
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" icon={Save} disabled={save.isPending || bad.length > 0} loading={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>
            Save
          </Button>
          <Button icon={Send} disabled={save.isPending || bad.length > 0 || counted < lines.length} loading={save.isPending && save.variables === true} onClick={() => save.mutate(true)}>
            Submit count
          </Button>
        </div>
      </StickyBar>
    </div>
  );
}

/** A submitted or approved audit: book against count, variances in quantity and value, and the approval steps. */
function AuditView({ a }: { a: AuditDetail }) {
  const navigate = useNavigate();
  const money = a.shortagePaise !== undefined;
  const flaggedCount = a.lines.filter((l) => l.flagged).length;
  const { buttons, feedback } = useWorkflowActions({
    docType: 'stock_audit',
    doc: a,
    // A count whose book moved after submission can only go back for a recount.
    only: (a.bookChangedCount ?? 0) > 0 ? ['reject', 'discard'] : undefined,
    labels: { approve: 'Approve and adjust stock', reject: 'Send back for recount' },
    dialogs: {
      approve:
        flaggedCount > 0
          ? { title: 'Approve the count?', description: `${flaggedCount} ${flaggedCount === 1 ? 'item is' : 'items are'} beyond the ${a.tolerancePct}% tolerance. Stock is adjusted to the count and the difference posted to 5620 Stock Audit Variance.`, label: 'Why do you accept these differences?', confirm: 'Approve', comment: true, required: true }
          : { title: 'Approve the count?', description: 'Stock is adjusted to the count and any difference posted to 5620 Stock Audit Variance.', confirm: 'Approve', comment: false },
      reject: { title: 'Send back for recount', description: 'The count sheet goes back to the person who counted.', label: 'What should be rechecked?', confirm: 'Send back', comment: true },
      cancel: { title: 'Cancel this audit?', description: 'The stock adjustments and their entry are reversed.', label: 'Reason', confirm: 'Cancel audit', comment: true },
    },
    onDone: (act) => {
      if (act === 'discard') void navigate({ to: AUDITS });
    },
  });
  const changed = a.lines.filter((l) => l.varianceQty !== null && Number(l.varianceQty) !== 0);

  const columns: Column<AuditLine>[] = [
    {
      header: 'Item',
      cell: (l) => (
        <div className="min-w-48">
          <p className="font-medium text-slate-900">
            {l.itemName}
            {l.flagged && (
              <Badge tone="red" size="sm" className="ml-2 align-middle">
                Beyond tolerance
              </Badge>
            )}
          </p>
          {l.remark && <p className="mt-0.5 text-label text-slate-500">{l.remark}</p>}
        </div>
      ),
    },
    {
      header: 'Book',
      numeric: true,
      cell: (l) =>
        l.bookNowQty ? (
          <div className="whitespace-nowrap">
            <span className="text-slate-400 line-through">{qtyUnit(l.bookQty, l.uom)}</span>
            <span className="block text-label font-semibold text-amber-800">now {qtyUnit(l.bookNowQty, l.uom)}</span>
          </div>
        ) : (
          qtyUnit(l.bookQty, l.uom)
        ),
    },
    { header: 'Counted', numeric: true, cell: (l) => (l.countedQty === null ? '—' : <span className="font-semibold text-slate-900">{qtyUnit(l.countedQty, l.uom)}</span>) },
    {
      header: 'Difference',
      numeric: true,
      cell: (l) =>
        l.varianceQty === null || Number(l.varianceQty) === 0 ? (
          <span className="text-slate-400">—</span>
        ) : (
          <span className={cn('font-medium whitespace-nowrap', l.flagged ? 'text-red-700' : 'text-amber-800')}>
            {signedQty(l.varianceQty)} {l.uom}
            {l.variancePct !== null && <span className="ml-1 text-label font-normal text-slate-500">({l.variancePct > 0 ? '+' : ''}{l.variancePct}%)</span>}
          </span>
        ),
    },
    ...(money ? [{ header: 'Value', numeric: true, cell: (l: AuditLine) => (l.varianceValuePaise ? <span className={cn('whitespace-nowrap', l.varianceValuePaise < 0 ? 'text-red-700' : 'text-emerald-700')}>{l.varianceValuePaise < 0 ? '−' : '+'}{formatINR(Math.abs(l.varianceValuePaise))}</span> : <span className="text-slate-400">—</span>) }] : []),
  ];

  return (
    <div>
      <Header a={a} actions={buttons} />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {a.status === 'submitted' && (a.bookChangedCount ?? 0) > 0 && (
        <Callout tone="warning" icon={TriangleAlert} className="mb-5" title={`The book moved for ${a.bookChangedCount} ${a.bookChangedCount === 1 ? 'item' : 'items'} after this count was submitted`}>
          Stock dated on or before {formatDate(a.auditDate)} was entered later, so these differences are out of date. Send it back for a recount; it cannot be approved as it stands.
        </Callout>
      )}
      {a.status === 'submitted' && flaggedCount > 0 && !(a.bookChangedCount ?? 0) && (
        <Callout tone="warning" icon={TriangleAlert} className="mb-5" title={`${flaggedCount} ${flaggedCount === 1 ? 'count is' : 'counts are'} beyond the ${a.tolerancePct}% tolerance`}>
          Check the remarks, or send it back for a recount. Approving needs your reason.
        </Callout>
      )}
      <div className={cn('mb-5 grid gap-3', money ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-2')}>
        <Figure label="Items counted" value={`${a.counted} of ${a.lines.length}`} sub={`${changed.length} differ from the book`} />
        <Figure label="Beyond tolerance" value={flaggedCount} tone={flaggedCount ? 'red' : 'green'} />
        {money && <Figure label="Shortage" value={formatINR(a.shortagePaise ?? 0)} tone={(a.shortagePaise ?? 0) > 0 ? 'red' : undefined} sub="At average cost" />}
        {money && <Figure label="Excess" value={formatINR(a.excessPaise ?? 0)} tone={(a.excessPaise ?? 0) > 0 ? 'green' : undefined} sub={a.status === 'posted' ? 'Adjusted into site stock' : 'Adjusted on approval'} />}
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <Card flush title={<span id="al-h">Count against the book</span>} description={a.note ?? undefined} aria-labelledby="al-h">
          <DataTable
            bare
            label="Count sheet"
            columns={columns}
            rows={[...a.lines].sort((x, y) => Number(y.flagged) - Number(x.flagged) || Math.abs(Number(y.varianceQty ?? 0)) - Math.abs(Number(x.varianceQty ?? 0)))}
            rowKey={(l) => l.itemId}
            mobileCard={(l) => (
              <div className="space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-[15px] font-medium text-slate-900">{l.itemName}</p>
                  {l.flagged && (
                    <Badge tone="red" size="sm">
                      Beyond tolerance
                    </Badge>
                  )}
                </div>
                <p className="text-label text-slate-500">
                  Book {qtyUnit(l.bookQty, l.uom)} · counted {l.countedQty === null ? '—' : qtyUnit(l.countedQty, l.uom)}
                  {l.varianceQty !== null && Number(l.varianceQty) !== 0 && (
                    <span className={cn('ml-1 font-semibold', l.flagged ? 'text-red-700' : 'text-amber-800')}>
                      ({signedQty(l.varianceQty)})
                    </span>
                  )}
                </p>
                {l.remark && <p className="text-label text-slate-600">{l.remark}</p>}
              </div>
            )}
            empty={{ icon: ClipboardCheck, title: 'Nothing on this sheet' }}
          />
        </Card>
        <DocHistory title="History" history={a.history} created={{ at: a.createdAt, by: a.createdByName }} stepLabels={STEPS} />
      </div>
    </div>
  );
}

