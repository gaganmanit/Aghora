import { formatINR, fyOf, fyRange } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Printer, Scale } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, cn, DataTable, FilterField, FootCell, Input, PageHeader, SearchInput, Select, TableToolbar, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { useSites } from './parts';
import { StockControlTabs } from './StockControlTabs';
import type { ReconBucket, Reconciliation, ReconRow } from './types';

type Col = { key: string; header: string; sign: '+' | '−' | '±'; qty: (r: ReconRow) => number; paise: (r: ReconRow) => number | undefined; total: (t: NonNullable<Reconciliation['totals']>) => number };
const bucket = (k: Exclude<ReconBucket, 'opening' | 'closing'>, header: string, sign: Col['sign']): Col => ({
  key: k,
  header,
  sign,
  qty: (r) => Number(r[`${k}Qty`]),
  paise: (r) => r[`${k}Paise`],
  total: (t) => t[`${k}Paise`],
});
/** The movements between opening and closing; transfers in and out are netted into one signed column. */
const COLS: Col[] = [
  bucket('receipts', 'Received', '+'),
  bucket('issues', 'Issued', '−'),
  bucket('toAssets', 'To assets', '−'),
  bucket('wastage', 'Wasted', '−'),
  {
    key: 'transfers',
    header: 'Transfers',
    sign: '±',
    qty: (r) => Number(r.transfersInQty) - Number(r.transfersOutQty),
    paise: (r) => (r.transfersInPaise === undefined ? undefined : r.transfersInPaise - (r.transfersOutPaise ?? 0)),
    total: (t) => t.transfersInPaise - t.transfersOutPaise,
  },
  bucket('adjustments', 'Audit adj.', '±'),
];

const n = (q: string) => Number(q);
const fmt = (q: string | number, signed = false) => {
  const v = Number(q);
  if (v === 0) return '—';
  const s = Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return signed ? `${v < 0 ? '−' : '+'}${s}` : v < 0 ? `−${s}` : s;
};
const money = (p: number, signed = false) => (signed && p !== 0 ? `${p < 0 ? '−' : '+'}${formatINR(Math.abs(p))}` : p < 0 ? `−${formatINR(-p)}` : formatINR(p));

/**
 * Per site and item: opening + received − issued − into assets − wasted + transfers in −
 * transfers out ± audit adjustments = closing, for any period (this financial year by default).
 */
export function ReconciliationPage() {
  const me = useMe().data;
  const office = me?.role !== 'supervisor';
  const today = todayIst();
  const [projectId, setProjectId] = useState('');
  const [from, setFrom] = useState(fyRange(fyOf(today)).from);
  const [to, setTo] = useState(today);
  const [q, setQ] = useState('');
  const sites = useSites().data ?? [];
  const params = new URLSearchParams({ from, to, ...(projectId ? { projectId } : {}) });
  const report = useQuery({ queryKey: ['stock', 'reconciliation', projectId, from, to], queryFn: () => api<Reconciliation>(`/api/stock/reconciliation?${params}`), enabled: from <= to });
  const rows = (report.data?.rows ?? []).filter((r) => matches(q, r.itemName, r.itemCode, r.projectCode));
  const totals = report.data?.totals;

  const figure = (qty: number, v: number | undefined, opts: { strong?: boolean; signed?: boolean } = {}) => (
    <div className="whitespace-nowrap">
      <span className={cn('tabular-nums', opts.strong ? 'font-semibold text-slate-900' : qty === 0 ? 'text-slate-300' : opts.signed && qty < 0 ? 'text-red-700' : 'text-slate-700')}>{fmt(qty, opts.signed)}</span>
      {office && v !== undefined && v !== 0 && <span className="block text-label text-slate-500 tabular-nums">{money(v, opts.signed)}</span>}
    </div>
  );
  const columns: Column<ReconRow>[] = [
    {
      header: 'Item',
      cell: (r) => (
        <div className="min-w-44">
          <p className="font-medium text-slate-900">{r.itemName}</p>
          <p className="text-label text-slate-500">
            <span className="whitespace-nowrap">{r.projectCode}</span> · {r.uom}
          </p>
        </div>
      ),
    },
    { header: 'Opening', numeric: true, cell: (r) => figure(n(r.openingQty), r.openingPaise) },
    ...COLS.map((c) => ({ header: `${c.sign} ${c.header}`, numeric: true, cell: (r: ReconRow) => figure(c.qty(r), c.paise(r), { signed: c.sign === '±' }) })),
    { header: '= Closing', numeric: true, cell: (r) => figure(n(r.closingQty), r.closingPaise, { strong: true }) },
  ];

  return (
    <div>
      <PageHeader
        title="Stock control"
        description="Opening + received − issued − wasted ± transfers ± audit adjustments = closing, per site and item."
        tabs={<StockControlTabs className="print:hidden" />}
        actions={
          <Button variant="secondary" icon={Printer} onClick={() => window.print()} className="print:hidden">
            Print
          </Button>
        }
      />
      <ErrorBanner error={report.error} />
      <DataTable
        label="Stock reconciliation"
        columns={columns}
        rows={rows}
        rowKey={(r) => `${r.projectId}:${r.itemId}`}
        loading={report.isPending}
        toolbar={
          <TableToolbar>
            <FilterField label="Site">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            </FilterField>
            <FilterField label="From">
              <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </FilterField>
            <FilterField label="To">
              <Input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
            </FilterField>
            <SearchInput value={q} onChange={setQ} placeholder="Find an item" label="Find an item" />
          </TableToolbar>
        }
        foot={
          office && totals ? (
            <tr>
              <FootCell>Value</FootCell>
              <FootCell numeric>{money(totals.openingPaise)}</FootCell>
              {COLS.map((c) => (
                <FootCell key={c.key} numeric>
                  {money(c.total(totals), c.sign === '±')}
                </FootCell>
              ))}
              <FootCell numeric>{money(totals.closingPaise)}</FootCell>
            </tr>
          ) : undefined
        }
        empty={{ icon: Scale, title: 'No stock movement', description: 'Nothing was received or held at these sites in the period.' }}
        mobileCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[15px] font-medium text-slate-900">{r.itemName}</p>
                <p className="text-label text-slate-500">{r.projectCode}</p>
              </div>
              <div className="text-right">
                <p className="font-semibold text-slate-900 tabular-nums">
                  {fmt(r.closingQty)} {r.uom}
                </p>
                <p className="text-label text-slate-500">closing</p>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-label">
              <div className="flex justify-between gap-1">
                <dt className="text-slate-500">Opening</dt>
                <dd className="text-slate-800 tabular-nums">{fmt(r.openingQty)}</dd>
              </div>
              {COLS.map((c) => (
                <div key={c.key} className="flex justify-between gap-1">
                  <dt className="text-slate-500">{c.header}</dt>
                  <dd className="text-slate-800 tabular-nums">{fmt(c.qty(r), c.sign === '±')}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      />
    </div>
  );
}
