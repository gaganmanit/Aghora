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

const COLS: Array<{ key: Exclude<ReconBucket, 'opening' | 'closing'>; header: string; sign: '+' | '−' | '±' }> = [
  { key: 'receipts', header: 'Received', sign: '+' },
  { key: 'issues', header: 'Issued to work', sign: '−' },
  { key: 'toAssets', header: 'To assets', sign: '−' },
  { key: 'wastage', header: 'Wasted', sign: '−' },
  { key: 'transfersIn', header: 'Transfer in', sign: '+' },
  { key: 'transfersOut', header: 'Transfer out', sign: '−' },
  { key: 'adjustments', header: 'Audit adj.', sign: '±' },
];

const n = (q: string) => Number(q);
const fmt = (q: string) => (n(q) === 0 ? '—' : n(q).toLocaleString('en-IN', { maximumFractionDigits: 3 }));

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

  const qtyCell = (k: ReconBucket, strong?: boolean) => (r: ReconRow) => {
    const qty = r[`${k}Qty`];
    const v = r[`${k}Paise`];
    return (
      <div className="whitespace-nowrap">
        <span className={cn(strong ? 'font-semibold text-slate-900' : n(qty) === 0 ? 'text-slate-300' : 'text-slate-700')}>{fmt(qty)}</span>
        {office && v !== undefined && v !== 0 && <span className="block text-label text-slate-500">{formatINR(v)}</span>}
      </div>
    );
  };
  const columns: Column<ReconRow>[] = [
    {
      header: 'Item',
      cell: (r) => (
        <div className="min-w-40">
          <p className="font-medium text-slate-900">{r.itemName}</p>
          <p className="text-label text-slate-500">
            {r.projectCode} · {r.uom}
          </p>
        </div>
      ),
    },
    { header: 'Opening', numeric: true, cell: qtyCell('opening') },
    ...COLS.map((c) => ({ header: `${c.sign} ${c.header}`, numeric: true, cell: qtyCell(c.key) })),
    { header: '= Closing', numeric: true, cell: qtyCell('closing', true) },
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
              <FootCell numeric>{formatINR(totals.openingPaise)}</FootCell>
              {COLS.map((c) => (
                <FootCell key={c.key} numeric>
                  {formatINR(totals[`${c.key}Paise`])}
                </FootCell>
              ))}
              <FootCell numeric>{formatINR(totals.closingPaise)}</FootCell>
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
              {[{ key: 'opening' as const, header: 'Opening', sign: '' }, ...COLS].map((c) => (
                <div key={c.key} className="flex justify-between gap-1">
                  <dt className="text-slate-500">{c.header}</dt>
                  <dd className="text-slate-800 tabular-nums">{fmt(r[`${c.key}Qty`])}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      />
    </div>
  );
}
