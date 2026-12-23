import { formatINR, PARTNERS_MAX_INTEREST_BPS } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Calculator, FileText } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Badge, Button, Callout, Card, EmptyState, formatDate, formatIstDate, Input, toast } from '../../components/ui';
import { useParties } from '../../masterData';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';
import { FinTable, type Row } from './panels';

/** Pass 8, 1.4: interest, remuneration and profit shares of the partners for a year, and the journal. */
export interface PartnersWorking {
  fy: string;
  from: string;
  to: string;
  profitBeforePartnersPaise: number;
  interestBps: number | null;
  partners: Array<{
    partyId: string;
    name: string;
    shareBps: number;
    weightedCapitalPaise: number;
    interestPaise: number;
    deedRemunerationPaise: number;
    remunerationPaise: number;
    sharePaise: number;
  }>;
  bookProfitPaise: number;
  remunerationLimitPaise: number;
  remunerationDeedPaise: number;
  remunerationBookedPaise: number;
  remainderPaise: number;
  notes: string[];
}

interface YearEndStatus {
  fy: string;
  interestBps: number | null;
  journal: { voucherId: string; status: string; docNo: string | null; createdAt: string } | null;
}

const STATUS_LABEL: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', verified: 'Verified', posted: 'Posted' };
const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}%`;
const CA = (
  <Badge tone="amber" size="sm">
    CA to confirm
  </Badge>
);

/** The deed's interest rate, which the owner may change (12% at most). */
function InterestRate({ fy, interestBps, owner }: { fy: string; interestBps: number | null; owner: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const v = text.trim() === '' ? null : Math.round(Number(text) * 100);
      return api('/api/reports/partners-year-end/interest', { method: 'PUT', body: { interestBps: v } });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['partners-year-end', fy] });
      setEditing(false);
      toast.success('Interest rate saved.');
    },
  });
  const invalid = text.trim() !== '' && (Number.isNaN(Number(text)) || Number(text) < 0);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-slate-500">Interest on capital</span>
        <span className="font-medium text-slate-900">{interestBps === null ? 'None in the deed' : `${pct(interestBps)} a year`}</span>
        {CA}
        {owner && !editing && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setText(interestBps === null ? '' : String(interestBps / 100));
              setEditing(true);
            }}
          >
            Change rate
          </Button>
        )}
      </div>
      {editing && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-sm">
            <span className="mb-1 block text-slate-600">Interest % a year (empty: none)</span>
            <Input className="w-32" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-label="Interest % a year" />
          </label>
          <Button size="sm" loading={save.isPending} disabled={invalid} onClick={() => save.mutate()}>
            Save rate
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <p className="basis-full text-xs text-slate-500">At most {pct(PARTNERS_MAX_INTEREST_BPS)} a year is allowed as a deduction.</p>
        </div>
      )}
      <ErrorBanner error={save.error} />
    </div>
  );
}

export function PartnersYearEndPanel({ fy }: { fy: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const owner = me?.role === 'owner';
  const status = useQuery({ queryKey: ['partners-year-end', fy], queryFn: () => api<YearEndStatus>(`/api/reports/partners-year-end?fy=${fy}`) });
  const parties = useParties();
  const partners = useMemo(() => (parties.data ?? []).filter((p) => p.type === 'partner' && p.active), [parties.data]);
  const [deed, setDeed] = useState<Record<string, number | null>>({});
  const [working, setWorking] = useState<PartnersWorking | null>(null);
  useEffect(() => setWorking(null), [fy]);

  const body = () => ({
    fy,
    remuneration: partners.filter((p) => (deed[p.id] ?? 0) > 0).map((p) => ({ partyId: p.id, deedPaise: deed[p.id]! })),
  });
  const preview = useMutation({
    mutationFn: () => api<PartnersWorking>('/api/reports/partners-year-end/preview', { method: 'POST', body: body() }),
    onSuccess: (w) => setWorking(w),
  });
  const make = useMutation({
    mutationFn: () => api<{ id: string }>('/api/reports/partners-year-end/journal', { method: 'POST', body: body() }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['partners-year-end', fy] });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success("Journal made. Attach the CA's working and send it for approval.");
    },
  });
  const journal = status.data?.journal ?? null;

  const resultRows: Row[] = working
    ? [
        ...working.partners.map((p) => ({
          key: p.partyId,
          cells: [
            <span className="text-slate-900">{p.name}</span>,
            pct(p.shareBps),
            formatINR(p.weightedCapitalPaise),
            formatINR(p.interestPaise),
            <span className="inline-flex flex-col items-end gap-0.5">
              <span>{formatINR(p.remunerationPaise)}</span>
              {p.deedRemunerationPaise > 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                  Deed {formatINR(p.deedRemunerationPaise)} {CA}
                </span>
              ) : null}
            </span>,
            <span className={p.sharePaise < 0 ? 'text-red-700' : undefined}>{formatINR(p.sharePaise)}</span>,
            formatINR(p.interestPaise + p.remunerationPaise + p.sharePaise),
          ],
        })),
        {
          key: 'total',
          kind: 'total' as const,
          cells: [
            'Total',
            '',
            '',
            formatINR(working.partners.reduce((s, p) => s + p.interestPaise, 0)),
            formatINR(working.remunerationBookedPaise),
            formatINR(working.remainderPaise),
            formatINR(working.profitBeforePartnersPaise),
          ],
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      <Card title={`Partners' year-end, FY 20${fy}`} description="Interest on capital, remuneration within the 40(b) limit and each partner's share, made as one journal dated 31 March.">
        <div className="space-y-4">
          <ErrorBanner error={status.error ?? parties.error} />
          {status.data && <InterestRate fy={fy} interestBps={status.data.interestBps} owner={owner} />}
          {journal && (
            <Callout tone="info" title="This year's journal is made">
              <p>
                {STATUS_LABEL[journal.status] ?? journal.status}
                {journal.docNo ? ` as ${journal.docNo}` : ''}, made on {formatIstDate(journal.createdAt)}.{' '}
                <Link to="/vouchers/$id" params={{ id: journal.voucherId }} className="font-medium text-blue-700 hover:underline">
                  Open the journal
                </Link>
              </p>
            </Callout>
          )}
          {!parties.isSuccess ? null : partners.length === 0 ? (
            <EmptyState compact icon={FileText} title="No partners yet." description="Add the partners with their profit shares under Parties." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" aria-label="Remuneration as the deed allows">
                <thead>
                  <tr className="text-xs text-slate-500 uppercase">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Partner
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Profit share
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      Remuneration in the deed (₹ a year)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {partners.map((p) => (
                    <tr key={p.id} className="border-t border-slate-100">
                      <td className="py-2 pr-3 text-slate-900">{p.name}</td>
                      <td className="py-2 pr-3 tabular-nums">{p.profitShareBps === null ? '—' : pct(p.profitShareBps)}</td>
                      <td className="py-2">
                        <MoneyInput
                          className="w-40"
                          value={deed[p.id] ?? null}
                          onChange={(v) => setDeed((d) => ({ ...d, [p.id]: v }))}
                          aria-label={`Deed remuneration for ${p.name}`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button icon={Calculator} loading={preview.isPending} disabled={partners.length === 0} onClick={() => preview.mutate()}>
              Work out
            </Button>
          </div>
          <ErrorBanner error={preview.error} />
        </div>
      </Card>

      {working && (
        <Card flush title="Working" description={`${formatDate(working.from)} – ${formatDate(working.to)} · posted entries only`}>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 px-4 py-3 text-sm sm:grid-cols-2 sm:px-5">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Profit before partners</dt>
              <dd className="tabular-nums">{formatINR(working.profitBeforePartnersPaise)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Book profit (after interest)</dt>
              <dd className="tabular-nums">{formatINR(working.bookProfitPaise)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">40(b) remuneration limit</dt>
              <dd className="tabular-nums">{formatINR(working.remunerationLimitPaise)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Remuneration booked</dt>
              <dd className="tabular-nums">
                {formatINR(working.remunerationBookedPaise)}
                <span className="ml-1 text-xs text-slate-500">(deed {formatINR(working.remunerationDeedPaise)})</span>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">{working.remainderPaise < 0 ? 'Loss shared' : 'Profit shared'}</dt>
              <dd className="tabular-nums">{formatINR(working.remainderPaise)}</dd>
            </div>
          </dl>
          <FinTable
            label="Partners' year-end working"
            minWidth="min-w-[760px]"
            cols={[
              { label: 'Partner' },
              { label: 'Share', numeric: true },
              { label: 'Average capital', numeric: true },
              { label: 'Interest', numeric: true },
              { label: 'Remuneration', numeric: true },
              { label: 'Share of profit', numeric: true },
              { label: 'To current account', numeric: true },
            ]}
            rows={resultRows}
          />
          <div className="space-y-3 px-4 py-4 sm:px-5">
            <Callout tone="warning" title="CA to confirm">
              <ul className="list-disc space-y-1 pl-4">
                {working.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Callout>
            {owner && !journal && (
              <div className="flex flex-wrap items-center gap-3">
                <Button loading={make.isPending} onClick={() => make.mutate()}>
                  Make the journal
                </Button>
                <span className="text-xs text-slate-500">A draft journal dated {formatDate(working.to)}. Attach the CA's working before sending it for approval.</span>
              </div>
            )}
            <ErrorBanner error={make.error} />
          </div>
        </Card>
      )}
    </div>
  );
}
