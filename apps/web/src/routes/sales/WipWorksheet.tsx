import { can, formatINR, fyOf, WIP_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FilePlus2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Badge, Button, Card, Field, formatDate, LoadingState, PageHeader, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { FyPicker } from '../reports/controls';
import { Fact } from './parts';
import { SALES_ROOT } from './types';

export interface WipJournal {
  voucherId: string;
  voucherNo: string | null;
  status: string;
  reversalVoucherId: string;
  reversalNo: string | null;
  reversalStatus: string;
  toFinishPaise: number;
}

/** GET /api/wip/:fy/:bookingId */
export interface WipData {
  fy: string;
  asOn: string;
  reversalOn: string;
  note: string;
  booking: { id: string; bookingNo: string; clientName: string; projectId: string; projectCode: string; projectName: string };
  agreedValuePaise: number;
  extrasPaise: number;
  creditsPaise: number;
  contractValuePaise: number;
  costToDatePaise: number;
  toFinishPaise: number | null;
  percentBps: number | null;
  earnedPaise: number | null;
  billedPaise: number;
  differencePaise: number | null;
  journal: WipJournal | null;
}

const wipKey = (bookingId: string, fy: string) => [...SALES_ROOT, 'wip', bookingId, fy] as const;
const percentText = (bps: number) => `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

/** What the difference means, as the sheet says it. */
export function differenceText(d: number): string {
  if (d > 0) return `Earned ahead of billing by ${formatINR(d)}`;
  if (d < 0) return `Billed ahead of the work by ${formatINR(-d)}`;
  return 'Earned and billed are equal';
}

/**
 * Pass 10, 2.5 (research AN1): the 31 March work-in-progress worksheet of a turnkey booking:
 * contract value, cost to date, the typed cost to finish, percent complete, earned against billed.
 * It moves no profit by itself; an optional journal and its 1 April reversal go to the owner.
 */
export function WipWorksheetPage({ id }: { id: string }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [fy, setFy] = useState(fyOf(todayIst()));
  // null until typed: the saved estimate (if any) shows first.
  const [typed, setTyped] = useState<number | null | undefined>(undefined);
  const q = useQuery({
    queryKey: [...wipKey(id, fy), typed ?? 'saved'],
    queryFn: () => api<WipData>(`/api/wip/${fy}/${id}${typed === undefined || typed === null ? '' : `?toFinishPaise=${typed}`}`),
    placeholderData: (p) => p,
    retry: false,
  });
  const d = q.data;
  const toFinish = typed === undefined ? (d?.toFinishPaise ?? null) : typed;
  const live = d?.journal && (d.journal.status !== 'cancelled' || d.journal.reversalStatus !== 'cancelled') ? d.journal : null;
  const make = useMutation({
    mutationFn: () => api<WipData>(`/api/wip/${fy}/${id}/journal`, { method: 'POST', body: { toFinishPaise: toFinish } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: wipKey(id, fy) });
      setTyped(undefined);
      toast.success('Journal and its reversal drafted. The owner approves them as vouchers.');
    },
  });
  const canDraft = can(me.role, 'vouchers.create') && !live && d?.differencePaise != null && d.differencePaise !== 0 && toFinish !== null;
  const year = d ? formatDate(d.asOn) : '';

  return (
    <div>
      <BackLink to={`/bookings/${id}`}>Back to the booking</BackLink>
      <PageHeader title="Work in progress at 31 March" description={WIP_NOTE} actions={<FyPicker value={fy} onChange={(v) => { setFy(v); setTyped(undefined); }} />} />
      {q.error && !d && <ErrorBanner error={q.error} />}
      {!d && !q.error && <LoadingState />}
      {d && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
          <Card aria-label="Worksheet" title={`${d.booking.bookingNo}, ${d.booking.projectCode}`} description={`${d.booking.clientName}. Figures as on ${year}.`}>
            <dl className="divide-y divide-slate-100">
              <Fact label="Agreed value">{formatINR(d.agreedValuePaise)}</Fact>
              <Fact label="Add: agreed extras">{formatINR(d.extrasPaise)}</Fact>
              <Fact label="Less: agreed credits">{formatINR(d.creditsPaise)}</Fact>
              <Fact label="Contract value before GST" className="font-semibold">{formatINR(d.contractValuePaise)}</Fact>
              <Fact label={`Cost to date (posted to ${year})`}>{formatINR(d.costToDatePaise)}</Fact>
            </dl>
            <Field label="Cost to finish (your estimate)" hint="Typed by you: what the rest of the house will cost." className="my-3">
              <MoneyInput aria-label="Cost to finish (your estimate)" value={toFinish} disabled={!!live} onChange={(v) => setTyped(v)} />
            </Field>
            {d.percentBps === null ? (
              <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">Type the cost to finish to see a figure.</p>
            ) : (
              <dl className="divide-y divide-slate-100 border-t border-slate-200">
                <Fact label="Complete">{percentText(d.percentBps)}</Fact>
                <Fact label="Earned">{formatINR(d.earnedPaise!)}</Fact>
                <Fact label={`Billed to ${year}`}>{formatINR(d.billedPaise)}</Fact>
                <Fact label="Difference" className="font-semibold">{differenceText(d.differencePaise!)}</Fact>
              </dl>
            )}
            {d.percentBps === null && (
              <dl className="mt-3 divide-y divide-slate-100 border-t border-slate-200">
                <Fact label={`Billed to ${year}`}>{formatINR(d.billedPaise)}</Fact>
              </dl>
            )}
          </Card>

          <Card aria-label="Journal" title="Journal for the CA" description="Optional. Drafted with its reversal on 1 April, so next year's bills are not counted twice.">
            <div className="space-y-3">
              <ErrorBanner error={make.error} />
              {live ? (
                <ul className="space-y-2 text-sm">
                  <JournalLine id={live.voucherId} no={live.voucherNo} status={live.status} label={`Dated ${formatDate(d.asOn)}`} />
                  <JournalLine id={live.reversalVoucherId} no={live.reversalNo} status={live.reversalStatus} label={`Reversal dated ${formatDate(d.reversalOn)}`} />
                  <li className="text-label text-slate-500">Made with a cost to finish of {formatINR(live.toFinishPaise)}. Cancel both to make a new pair.</li>
                </ul>
              ) : (
                <p className="text-sm text-slate-600">
                  {d.differencePaise ? (d.differencePaise > 0 ? `Dr Unbilled work (1196), Cr Contract revenue (4100): ${formatINR(d.differencePaise)}.` : `Dr Contract revenue (4100), Cr Billed ahead of work (2180): ${formatINR(-d.differencePaise)}.`) : 'No journal until there is a difference.'}
                </p>
              )}
              {can(me.role, 'vouchers.create') && !live && (
                <Button icon={FilePlus2} loading={make.isPending} disabled={!canDraft} onClick={() => make.mutate()}>
                  Draft the journal and its reversal
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function JournalLine({ id, no, status, label }: { id: string; no: string | null; status: string; label: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span>
        {label}:{' '}
        <Link to="/vouchers/$id" params={{ id }} className="font-medium text-blue-700 hover:underline">{no ?? 'Draft journal'}</Link>
      </span>
      <Badge size="sm" tone={status === 'posted' ? 'green' : status === 'cancelled' ? 'slate' : 'amber'}>{status}</Badge>
    </li>
  );
}
