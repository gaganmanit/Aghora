import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, FilterField, formatDate, Input, LoadingState, LogoMark, Select } from '../../components/ui';
import { projectLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Project } from '../masters/types';
import { CsvButton } from '../reports/controls';
import { qtyUnit, STOCK_KEY } from './types';

/** One project and item in GET /api/stock/summary (values for the office only). */
export interface StockSummaryRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  openingQty: string;
  receivedQty: string;
  issuedQty: string;
  wastedQty: string;
  adjustedQty: string;
  closingQty: string;
  openingValuePaise?: number;
  closingValuePaise?: number;
}
export interface StockSummary {
  from: string;
  to: string;
  rows: StockSummaryRow[];
  /** The office only: the 1195 Site Stock ledger per site as on `to`, and ledger less stock. */
  projects?: Array<{ projectId: string; projectCode: string; closingValuePaise: number; ledgerPaise: number; differencePaise: number }>;
}

const fyStart = (d: string) => {
  const y = Number(d.slice(0, 4));
  return `${Number(d.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
};

/**
 * Pass 10, 3.1 (research S1, ruling 8): stock as on a date, from stock movements only. Per site
 * and item: opening, received, issued (less returns, and transfers out), wasted, adjusted and
 * closing. The office also sees the closing value and the Site Stock ledger (1195) beside it, with
 * any difference. A supervisor sees the quantities of their own sites. CSV and print.
 */
export function StockAsOnPage() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const [to, setTo] = useState(todayIst());
  const [from, setFrom] = useState(fyStart(todayIst()));
  const [projectId, setProjectId] = useState('');
  const projects = useQuery({ queryKey: [...STOCK_KEY, 'projects', me?.id], queryFn: () => api<Project[]>('/api/projects'), enabled: !!me });
  const params = new URLSearchParams({ from, to, ...(projectId ? { projectId } : {}) });
  const q = useQuery({ queryKey: [...STOCK_KEY, 'summary', me?.id, from, to, projectId], queryFn: () => api<StockSummary>(`/api/stock/summary?${params}`), enabled: !!me && from <= to });
  const s = q.data;
  const cell = 'border border-slate-300 px-2 py-1.5 align-top print:border-slate-500';
  const num = `${cell} text-right tabular-nums whitespace-nowrap`;
  const head = 'border border-slate-300 bg-slate-100 px-2 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <BackLink to="/stock">Site stock</BackLink>
        <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
          <FilterField label="From" className="w-[calc(50%-0.25rem)] sm:w-40">
            <Input type="date" className="tabular-nums" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          </FilterField>
          <FilterField label="As on" className="w-[calc(50%-0.25rem)] sm:w-40">
            <Input type="date" className="tabular-nums" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </FilterField>
          <FilterField label="Site" className="w-full sm:w-56">
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
            </Select>
          </FilterField>
          <CsvButton path={`/api/stock/summary?${params}&format=csv`} disabled={!s} />
          <Button size="sm" icon={Printer} disabled={!s} onClick={() => window.print()}>Print</Button>
        </div>
      </div>
      {q.error && <ErrorBanner error={q.error} />}
      {!s && !q.error && <LoadingState />}
      {s && (
        <article
          aria-label="Stock as on"
          className="mx-auto max-w-[297mm] rounded-sm bg-white px-3 py-4 text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[10mm] sm:py-[9mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
        >
          <header className="flex items-start gap-3 border-b-2 border-slate-900 pb-3">
            <LogoMark className="size-10 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-xl leading-tight font-bold tracking-tight">Stock as on {formatDate(s.to)}</h1>
              <p className="mt-0.5 text-slate-700">Movements from {formatDate(s.from)}. Opening is what was on site before that day.</p>
            </div>
          </header>
          {s.rows.length === 0 ? (
            <p className="mt-4 text-slate-600">No stock moved at these sites by {formatDate(s.to)}.</p>
          ) : (
            <>
              <ul aria-label="Stock on a phone" className="mt-3 divide-y divide-slate-200 border-y border-slate-200 sm:hidden print:hidden">
                {s.rows.map((r) => (
                  <li key={`${r.projectId}:${r.itemId}`} className="py-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{r.itemName}</span>
                      <span className="shrink-0 font-semibold tabular-nums">{qtyUnit(r.closingQty, r.uom)}</span>
                    </div>
                    <p className="text-slate-600">
                      {r.projectCode} · opening {Number(r.openingQty)} · in {Number(r.receivedQty)} · issued {Number(r.issuedQty)}
                      {Number(r.wastedQty) ? ` · wasted ${Number(r.wastedQty)}` : ''}
                      {Number(r.adjustedQty) ? ` · adjusted ${Number(r.adjustedQty)}` : ''}
                      {office && r.closingValuePaise !== undefined ? ` · ${formatINR(r.closingValuePaise)}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
              <div className="-mx-1 mt-3 hidden overflow-x-auto sm:block print:block">
                <table aria-label="Stock" className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={`${head} text-left`}>Site</th>
                      <th className={`${head} text-left`}>Item</th>
                      <th className={`${head} text-right`}>Opening</th>
                      <th className={`${head} text-right`}>Received (with opening stock)</th>
                      <th className={`${head} text-right`}>Issued</th>
                      <th className={`${head} text-right`}>Wasted</th>
                      <th className={`${head} text-right`}>Adjusted</th>
                      <th className={`${head} text-right`}>Closing</th>
                      {office && <th className={`${head} text-right`}>Value</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={`${r.projectId}:${r.itemId}`}>
                        <td className={`${cell} whitespace-nowrap`}>{r.projectCode}</td>
                        <td className={cell}>{r.itemName} <span className="text-slate-500">({r.uom})</span></td>
                        <td className={num}>{Number(r.openingQty)}</td>
                        <td className={num}>{Number(r.receivedQty)}</td>
                        <td className={num}>{Number(r.issuedQty)}</td>
                        <td className={num}>{Number(r.wastedQty)}</td>
                        <td className={num}>{Number(r.adjustedQty)}</td>
                        <td className={`${num} font-semibold`}>{Number(r.closingQty)}</td>
                        {office && <td className={num}>{formatINR(r.closingValuePaise ?? 0)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {office && s.projects && s.projects.length > 0 && (
            <table aria-label="Stock against the ledger" className="mt-4 w-full border-collapse">
              <thead>
                <tr>
                  <th className={`${head} text-left`}>Site</th>
                  <th className={`${head} text-right`}>Stock value</th>
                  <th className={`${head} text-right`}>Ledger 1195</th>
                  <th className={`${head} text-right`}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {s.projects.map((p) => (
                  <tr key={p.projectId} className={p.differencePaise ? 'font-semibold text-amber-900' : undefined}>
                    <td className={cell}>{p.projectCode}</td>
                    <td className={num}>{formatINR(p.closingValuePaise)}</td>
                    <td className={num}>{formatINR(p.ledgerPaise)}</td>
                    <td className={num}>{p.differencePaise ? formatINR(p.differencePaise) : 'Ties'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {office && (
            <Callout tone="info" className="mt-4 print:mt-3">
              <p>Values are at weighted average cost, as each movement was booked. A difference from the ledger is a journal on Site Stock (1195) with no stock movement.</p>
            </Callout>
          )}
        </article>
      )}
    </div>
  );
}
