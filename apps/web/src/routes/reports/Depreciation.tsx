import { can, DEPRECIATION_NOTE, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Card, Checkbox, EmptyState, formatDate, formatIstDate, Input, Skeleton, toast } from '../../components/ui';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';

/** Pass 10, 1.7: GET /api/reports/depreciation */
export interface DepreciationReport {
  fy: string;
  from: string;
  to: string;
  rows: Array<{
    accountId: string;
    code: string;
    name: string;
    openingPaise: number;
    additions: Array<{ lineId: string; date: string; amountPaise: number; halfRate: boolean }>;
    salesPaise: number;
    /** Review I-3: entries from before 1 April reversed in the year, off the opening block. */
    earlierReversedPaise?: number;
    rateBps: number | null;
    depreciationPaise: number | null;
    closingPaise: number;
  }>;
  totalPaise: number;
  note: string;
  journal: { voucherId: string; status: string; docNo: string | null; createdAt: string } | null;
}

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', verified: 'Verified', posted: 'Posted' };
const toBps = (text: string) => {
  const n = Number(text.trim());
  return text.trim() === '' || Number.isNaN(n) || n < 0 || n > 100 ? null : Math.round(n * 100);
};

/**
 * The year-end depreciation sheet: each asset ledger under 1200 with its opening, additions
 * (half rate where ticked), sales and the CA's rate; then one journal dated 31 March that credits
 * each asset ledger and debits 5970. The rates and rules are the CA's.
 */
export function DepreciationPanel({ fy }: { fy: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const canMake = !!me && can(me.role, 'vouchers.create');
  const [rates, setRates] = useState<Record<string, string>>({});
  const [half, setHalf] = useState<string[]>([]);
  const [applied, setApplied] = useState<{ rates: Array<{ accountId: string; rateBps: number }>; halfRate: string[] }>({ rates: [], halfRate: [] });
  useEffect(() => {
    setRates({});
    setHalf([]);
    setApplied({ rates: [], halfRate: [] });
  }, [fy]);
  const query = new URLSearchParams({ fy });
  if (applied.rates.length) query.set('rates', applied.rates.map((r) => `${r.accountId}:${r.rateBps}`).join(','));
  if (applied.halfRate.length) query.set('half', applied.halfRate.join(','));
  const sheet = useQuery({ queryKey: ['report', 'depreciation', query.toString()], queryFn: () => api<DepreciationReport>(`/api/reports/depreciation?${query.toString()}`), placeholderData: (prev) => prev });
  const typed = () => ({
    rates: Object.entries(rates)
      .map(([accountId, text]) => ({ accountId, rateBps: toBps(text) }))
      .filter((r): r is { accountId: string; rateBps: number } => r.rateBps !== null),
    halfRate: half,
  });
  const make = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/reports/depreciation/${fy}/journal`, { method: 'POST', body: typed() }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['report', 'depreciation'] });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success("Journal made. Attach the CA's working and send it for approval.");
    },
  });
  const d = sheet.data;
  const invalid = Object.values(rates).some((t) => t.trim() !== '' && toBps(t) === null);
  const stale = JSON.stringify(typed()) !== JSON.stringify(applied);

  return (
    <Card title={`Depreciation, FY 20${fy}`} description="Each fixed asset ledger's year at the CA's rates, made as one journal dated 31 March that reduces each ledger.">
      <div className="space-y-4">
        <p className="text-xs text-amber-800">{DEPRECIATION_NOTE}</p>
        <ErrorBanner error={sheet.error ?? make.error} />
        {d?.journal && (
          <Callout tone="info" title="This year's journal is made">
            <p>
              {STATUS_LABEL[d.journal.status] ?? d.journal.status}
              {d.journal.docNo ? ` as ${d.journal.docNo}` : ''}, made on {formatIstDate(d.journal.createdAt)}.{' '}
              <Link to="/vouchers/$id" params={{ id: d.journal.voucherId }} className="font-medium text-blue-700 hover:underline">
                Open the journal
              </Link>
            </p>
          </Callout>
        )}
        {!d ? (
          sheet.isPending && <Skeleton className="h-40" />
        ) : d.rows.length === 0 ? (
          <EmptyState compact icon={Building2} title="No fixed asset ledgers." description="Asset ledgers under 1200 Fixed Assets show here." />
        ) : (
          <>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200" aria-label="Fixed asset ledgers">
              {d.rows.map((r) => (
                <li key={r.accountId} className="space-y-3 p-4" aria-label={r.name}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <p className="font-medium text-slate-900">
                      {r.name} <span className="text-xs font-normal text-slate-500 tabular-nums">{r.code}</span>
                    </p>
                    <label className="flex items-center gap-2 text-sm text-slate-600">
                      Rate from the CA
                      <Input
                        className="w-24"
                        inputMode="decimal"
                        aria-label={`Rate from the CA for ${r.name}, %`}
                        value={rates[r.accountId] ?? ''}
                        onChange={(e) => setRates((m) => ({ ...m, [r.accountId]: e.target.value }))}
                      />
                      %
                    </label>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-5">
                    {(
                      [
                        ['Opening', r.openingPaise],
                        ['Additions', r.additions.reduce((s, a) => s + a.amountPaise, 0)],
                        ['Sales', r.salesPaise],
                        ['Depreciation', r.depreciationPaise],
                        ['Closing', r.closingPaise],
                      ] as const
                    ).map(([label, paise]) => (
                      <div key={label}>
                        <dt className="text-xs text-slate-500">{label}</dt>
                        <dd className="font-medium text-slate-900 tabular-nums">{paise === null ? 'No rate' : formatINR(paise)}</dd>
                      </div>
                    ))}
                  </dl>
                  {(r.earlierReversedPaise ?? 0) !== 0 && (
                    <p className="text-xs text-slate-600">{`Earlier entries reversed this year: ${formatINR(r.earlierReversedPaise!)}, taken off the opening. Reversed entries count as neither an addition nor a sale.`}</p>
                  )}
                  {r.additions.length > 0 && (
                    <div className="space-y-1">
                      {r.additions.map((a) => (
                        <Checkbox
                          key={a.lineId}
                          label={`Half rate: ${formatINR(a.amountPaise)} added on ${formatDate(a.date)}`}
                          checked={half.includes(a.lineId)}
                          onChange={(e) => setHalf((h) => (e.target.checked ? [...h, a.lineId] : h.filter((x) => x !== a.lineId)))}
                        />
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-600">
                Depreciation for the year: <span className="font-semibold text-slate-900 tabular-nums">{formatINR(d.totalPaise)}</span>
                {stale && <span className="ml-2 text-xs text-amber-800">Work it out again to see the new rates.</span>}
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" size="sm" disabled={invalid} onClick={() => setApplied(typed())}>
                  Work it out
                </Button>
                {canMake && !d.journal && (
                  <Button size="sm" loading={make.isPending} disabled={invalid || stale || d.totalPaise <= 0} onClick={() => make.mutate()}>
                    Make depreciation journal
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
