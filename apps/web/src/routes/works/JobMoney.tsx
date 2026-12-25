import { can, formatINR, JOB_MONEY_TEXT, TRADE_UNIT_LABEL, type Trade, type TradeUnit } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileSignature, Receipt, ScrollText } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, buttonClass, Callout, Card, DocPageSkeleton, PageHeader } from '../../components/ui';
import { qtyText } from './parts';

/** GET /api/bookings/:id/money (Pass 12, 4.7). Cost rates and estimated margins only for owner and manager. */
export interface JobMoneyLine {
  jobLineId: string;
  lineNo: number;
  description: string;
  unit: TradeUnit;
  agreedQty: string;
  ratePaise: number;
  quotedPaise: number;
  measuredQty: string;
  measuredPaise: number;
  billedQty: string;
  billedPaise: number;
  costRatePaise?: number | null;
  marginPaise?: number | null;
  marginNote?: string | null;
}
export interface JobMoneyTrade {
  trade: Trade;
  label: string;
  lines: JobMoneyLine[];
  quotedPaise: number;
  measuredPaise: number;
  billedPaise: number;
  labourPaise: number | null;
  contractorPaise: number | null;
  materialPaise: number | null;
  costPaise: number | null;
  marginSoFarPaise: number | null;
  costNote: string | null;
}
export interface JobMoneyData {
  bookingId: string;
  bookingNo: string;
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  clientName: string | null;
  soFar: boolean;
  soFarText: string | null;
  shared: boolean;
  trades: JobMoneyTrade[];
  notAssignedPaise: number | null;
  notAssignedNote: string | null;
  ledgerPaise: number;
  booksText: string;
  totals: { quotedPaise: number; measuredPaise: number; billedPaise: number; costPaise: number };
}

export const jobMoneyKey = (id: string) => ['works', 'money', id] as const;

const unitText = (qty: string, unit: TradeUnit) => `${qtyText(qty)} ${TRADE_UNIT_LABEL[unit]}`;
const marginText = (l: JobMoneyLine) => (l.marginPaise === null || l.marginPaise === undefined ? (l.marginNote ?? JOB_MONEY_TEXT.cannotCheck) : formatINR(l.marginPaise));

/**
 * Pass 12, 4.7: one job's money, by line and trade (owner, manager, accountant). Each trade carries
 * its lines (quoted, measured, billed; the estimated margin against our cost for owner and manager)
 * and its own labour, contractor and material cost from the books, with its margin so far. Not
 * assigned and the total close it: the total matches the books. At 390 px one card per line under a
 * card per trade; on a wide screen a table per trade.
 */
export function JobMoneyPage({ id }: { id: string }) {
  const me = useMe().data;
  const q = useQuery({ queryKey: jobMoneyKey(id), queryFn: () => api<JobMoneyData>(`/api/bookings/${id}/money`) });
  if (q.error) return <DocLoadError error={q.error} backTo="/jobs" backLabel="Jobs" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  const m = q.data;
  const seesMargin = me.role === 'owner' || me.role === 'manager';
  const big = 'min-h-11 flex-1 sm:flex-none';
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow={<BackLink to={`/jobs/${id}`}>Job</BackLink>}
        title={`Money: ${m.clientName ?? m.bookingNo}`}
        meta={
          <>
            <span>
              {m.projectCode} {m.projectName}
            </span>
            <span aria-hidden="true">·</span>
            <span>{m.bookingNo}</span>
          </>
        }
      />
      <div className="mb-5 flex flex-wrap gap-2">
        {seesMargin && (
          <Link to="/jobs/$id/work-order" params={{ id }} className={buttonClass({ className: big })}>
            <FileSignature className="size-4" aria-hidden="true" />
            Work order for this job
          </Link>
        )}
        {can(me.role, 'bills.create') && (
          <Link to="/bookings/$id/running-bill" params={{ id }} className={buttonClass({ variant: 'secondary', className: big })}>
            <Receipt className="size-4" aria-hidden="true" />
            Raise running bill
          </Link>
        )}
        <Link to="/bookings/$id" params={{ id }} className={buttonClass({ variant: 'secondary', className: big })}>
          <ScrollText className="size-4" aria-hidden="true" />
          Final account
        </Link>
      </div>

      {m.shared && (
        <Callout tone="info" className="mb-4">
          <p>{`This site has more than one live booking, so its cost is shown in total only: ${JOB_MONEY_TEXT.shared.toLowerCase()}.`}</p>
        </Callout>
      )}
      {m.soFar && (
        <p className="mb-4 text-sm text-slate-600">{`Margins by trade are ${m.soFarText ?? JOB_MONEY_TEXT.soFar}: the final account is not signed yet.`}</p>
      )}

      <div className="space-y-4">
        {m.trades.map((t) => (
          <TradeCard key={t.trade} t={t} seesMargin={seesMargin} soFar={m.soFar} />
        ))}
        <Card title={JOB_MONEY_TEXT.notAssigned} description="Cost on the site not tagged to a trade.">
          <p className="text-sm font-medium text-slate-900 tabular-nums">{m.notAssignedPaise === null ? m.notAssignedNote : formatINR(m.notAssignedPaise)}</p>
        </Card>
        <Card title="Total">
          <dl aria-label="Job total" className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-4">
            <Figure label="Quoted" value={formatINR(m.totals.quotedPaise)} />
            <Figure label="Measured" value={formatINR(m.totals.measuredPaise)} />
            <Figure label="Billed" value={formatINR(m.totals.billedPaise)} />
            <Figure label="Cost" value={formatINR(m.totals.costPaise)} />
          </dl>
          <p className="mt-3 text-sm font-medium text-emerald-700">{m.booksText}</p>
        </Card>
      </div>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-label text-slate-500">{label}</dt>
      <dd className="font-medium text-slate-900 tabular-nums">{value}</dd>
    </div>
  );
}

function TradeCard({ t, seesMargin, soFar }: { t: JobMoneyTrade; seesMargin: boolean; soFar: boolean }) {
  return (
    <Card flush title={t.label} description={`Quoted ${formatINR(t.quotedPaise)} · measured ${formatINR(t.measuredPaise)} · billed ${formatINR(t.billedPaise)}`}>
      <div className="border-b border-slate-100 px-4 py-3 md:px-5">
        {t.costNote ? (
          <p className="text-sm text-slate-600">{`Cost: ${t.costNote}`}</p>
        ) : (
          <dl aria-label={`Cost of ${t.label}`} className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-5">
            <Figure label="Labour" value={formatINR(t.labourPaise ?? 0)} />
            <Figure label="Contractors" value={formatINR(t.contractorPaise ?? 0)} />
            <Figure label="Material" value={formatINR(t.materialPaise ?? 0)} />
            <Figure label="Cost" value={formatINR(t.costPaise ?? 0)} />
            <Figure label={soFar ? `Margin, ${JOB_MONEY_TEXT.soFar}` : 'Margin'} value={formatINR(t.marginSoFarPaise ?? 0)} />
          </dl>
        )}
      </div>
      {t.lines.length > 0 && (
        <>
          <ul aria-label={`Lines of ${t.label}`} className="divide-y divide-slate-100 md:hidden">
            {t.lines.map((l) => (
              <li key={l.jobLineId} className="px-4 py-3">
                <p className="font-medium text-slate-900">{`Line ${l.lineNo}: ${l.description}`}</p>
                <dl className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <dt className="text-slate-500">Quoted</dt>
                  <dd className="text-right tabular-nums">{`${unitText(l.agreedQty, l.unit)} · ${formatINR(l.quotedPaise)}`}</dd>
                  <dt className="text-slate-500">Measured</dt>
                  <dd className="text-right tabular-nums">{`${unitText(l.measuredQty, l.unit)} · ${formatINR(l.measuredPaise)}`}</dd>
                  <dt className="text-slate-500">Billed</dt>
                  <dd className="text-right tabular-nums">{`${unitText(l.billedQty, l.unit)} · ${formatINR(l.billedPaise)}`}</dd>
                  {seesMargin && (
                    <>
                      <dt className="text-slate-500">Estimated margin</dt>
                      <dd className="text-right tabular-nums">{marginText(l)}</dd>
                    </>
                  )}
                </dl>
              </li>
            ))}
          </ul>
          <table aria-label={t.label} className="hidden w-full text-sm md:table">
            <thead className="bg-slate-50 text-left text-label text-slate-500">
              <tr>
                <th className="px-5 py-2 font-medium">Line</th>
                <th className="px-3 py-2 text-right font-medium">Quoted</th>
                <th className="px-3 py-2 text-right font-medium">Measured</th>
                <th className="px-3 py-2 text-right font-medium">Billed</th>
                {seesMargin && <th className="px-5 py-2 text-right font-medium">Estimated margin</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {t.lines.map((l) => (
                <tr key={l.jobLineId}>
                  <td className="px-5 py-2.5 font-medium text-slate-900">{`${l.lineNo}. ${l.description}`}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {formatINR(l.quotedPaise)}
                    <span className="block text-label text-slate-500">{unitText(l.agreedQty, l.unit)}</span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {formatINR(l.measuredPaise)}
                    <span className="block text-label text-slate-500">{unitText(l.measuredQty, l.unit)}</span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {formatINR(l.billedPaise)}
                    <span className="block text-label text-slate-500">{unitText(l.billedQty, l.unit)}</span>
                  </td>
                  {seesMargin && <td className="px-5 py-2.5 text-right tabular-nums">{marginText(l)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}
