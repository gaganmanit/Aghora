import { bpsPct, formatINR, qtyToMilli, TRADE_LABEL, TRADE_UNIT_LABEL } from '@aghora/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Receipt } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { BackLink, Button, Card, DocPageSkeleton, Field, formatDate, Input, PageHeader, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { ExcessExtraButton } from '../sales/ExtraLines';
import { SALES_ROOT } from '../sales/types';
import { qtyUnitText, SignedBadge } from './parts';
import type { RunningBillLine, RunningBillPlan } from './billTypes';

/**
 * Pass 12, 2.2: raise a running bill. Each job line shows what was agreed, measured and verified to
 * the bill date, billed before and taken now, at the quoted rate; then the advance recovered, the GST
 * at the booking's rate and the total. Sheets the client has not signed need a reason. The bill is
 * a draft tax invoice for the invoice approvals. Lines are cards at every width, so a phone never
 * scrolls sideways.
 */
export function RunningBillPage({ bookingId }: { bookingId: string }) {
  const [billDate, setBillDate] = useState(todayIst());
  const plan = useQuery({
    queryKey: [...SALES_ROOT, 'running-bill', bookingId, billDate],
    queryFn: () => api<RunningBillPlan>(`/api/bookings/${bookingId}/running-bill/preview?billDate=${billDate}`),
    placeholderData: keepPreviousData,
  });
  if (plan.error && !plan.data) return <DocLoadError error={plan.error} backTo={`/bookings/${bookingId}`} backLabel="Booking" />;
  if (!plan.data) return <DocPageSkeleton />;
  return <BillForm plan={plan.data} billDate={billDate} setBillDate={setBillDate} />;
}

const Figure = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div className="flex items-baseline justify-between gap-3 sm:block">
    <dt className="text-label text-slate-500">{label}</dt>
    <dd className={strong ? 'font-semibold text-slate-900 tabular-nums' : 'text-slate-800 tabular-nums'}>{value}</dd>
  </div>
);

function LineCard({ l, bookingId }: { l: RunningBillLine; bookingId: string }) {
  const over = qtyToMilli(l.overQty) > 0n;
  const taking = qtyToMilli(l.thisQty) > 0n;
  return (
    <li className="px-4 py-3 md:px-5">
      <p className="font-medium text-slate-900">
        <span className="text-slate-500">Line {l.lineNo} · </span>
        {TRADE_LABEL[l.trade]}: {l.description}
        <span className="ml-2 text-label font-normal text-slate-500 tabular-nums">SAC {l.sac}</span>
      </p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-6">
        <Figure label="Agreed" value={qtyUnitText(l.agreedQty, l.unit)} />
        <Figure label="Measured" value={qtyUnitText(l.measuredQty, l.unit)} />
        <Figure label="Billed before" value={qtyUnitText(l.billedQty, l.unit)} />
        <Figure label="This bill" value={qtyUnitText(l.thisQty, l.unit)} strong />
        <Figure label="Rate" value={`${formatINR(l.ratePaise)} per ${TRADE_UNIT_LABEL[l.unit]}`} />
        <Figure label="Amount" value={formatINR(l.amountPaise)} strong={taking} />
      </dl>
      {over && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <p className="text-label font-medium text-amber-800">Over quoted by {qtyUnitText(l.overQty, l.unit)}: add an extra</p>
          <ExcessExtraButton bookingId={bookingId} jobLineId={l.jobLineId} excessQty={l.overQty} />
        </div>
      )}
    </li>
  );
}

function BillForm({ plan, billDate, setBillDate }: { plan: RunningBillPlan; billDate: string; setBillDate: (d: string) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [reason, setReason] = useState('');
  const unsigned = plan.sheets.filter((s) => !s.signed);
  const nothing = plan.grossPaise === 0;
  const covered = !nothing && plan.taxablePaise === 0;
  const reasonShort = unsigned.length > 0 && reason.trim().length < 5;
  const requestId = useRequestId({ bookingId: plan.bookingId, billDate, reason: unsigned.length ? reason.trim() : null });
  const save = useMutation({
    mutationFn: () =>
      api<{ id: string; billNo: number; salesInvoiceId: string }>(`/api/bookings/${plan.bookingId}/running-bills`, {
        method: 'POST',
        body: { billDate, requestId, ...(unsigned.length ? { unsignedReason: reason.trim() } : {}) },
      }),
    onSuccess: async (bill) => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success(`Running bill ${bill.billNo} raised as a draft invoice`);
      await navigate({ to: '/bookings/$id', params: { id: plan.bookingId } });
    },
  });
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow={<BackLink to={`/bookings/${plan.bookingId}`}>{`Booking ${plan.bookingNo}`}</BackLink>}
        title={`Running bill ${plan.billNo}`}
        meta={<span className="font-medium text-slate-700">{plan.clientName}</span>}
      />
      <div className="space-y-5">
        <ErrorBanner error={save.error} />
        <Card>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bill date" hint="Quantities verified up to this day are billed.">
              <Input type="date" value={billDate} max={todayIst()} onChange={(e) => e.target.value && setBillDate(e.target.value)} />
            </Field>
          </div>
          {plan.warnings.length > 0 && (
            <ul aria-label="GST to check" className="mt-3 space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {plan.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </Card>

        <Card flush title="Lines" description="Up to the agreed quantity of each line. More than that is billed after an extra is agreed.">
          <ul aria-label="Lines of this bill" className="divide-y divide-slate-100">
            {plan.lines.map((l) => (
              <LineCard key={l.jobLineId} l={l} bookingId={plan.bookingId} />
            ))}
          </ul>
        </Card>

        <Card title="This bill">
          <dl className="space-y-1.5 text-sm">
            <Figure label="Work measured" value={formatINR(plan.grossPaise)} />
            {plan.recoveredPaise > 0 && <Figure label="Advance recovered" value={`− ${formatINR(plan.recoveredPaise)}`} />}
            <Figure label="Taxable value" value={formatINR(plan.taxablePaise)} />
            <Figure label={`GST ${bpsPct(plan.gstBps)}`} value={formatINR(plan.gstPaise)} />
            <Figure label="Total" value={formatINR(plan.totalPaise)} strong />
          </dl>
          {plan.advance.billedPaise > 0 && (
            <p className="mt-3 text-label text-slate-500">
              Advance billed {formatINR(plan.advance.billedPaise)}; recovered before {formatINR(plan.advance.recoveredBeforePaise)}. Each bill recovers it in proportion to the contract. How GST on it is shown: CA to confirm.
            </p>
          )}
          <p className="mt-1 text-label text-slate-500">{plan.gstNote}</p>
        </Card>

        {plan.sheets.length > 0 && (
          <Card flush title="Measurement sheets on this bill">
            <ul aria-label="Sheets on this bill" className="divide-y divide-slate-100">
              {plan.sheets.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 md:px-5">
                  <span className="text-sm">
                    <Link to="/job-measurements/$id" params={{ id: s.id }} className="font-medium text-blue-700 hover:underline">
                      {s.docNo ?? 'Sheet'}
                    </Link>{' '}
                    <span className="text-slate-500">· measured {formatDate(s.measuredOn)}</span>
                  </span>
                  <SignedBadge signed={s.signed} />
                </li>
              ))}
            </ul>
            {unsigned.length > 0 && (
              <div className="border-t border-slate-100 px-4 py-3 md:px-5">
                <Field label="Why bill before the client signs?" required hint="5 to 300 characters. It is kept with the bill.">
                  <Textarea aria-label="Why bill before the client signs?" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
              </div>
            )}
          </Card>
        )}

        {nothing && <p className="text-sm text-slate-600">Nothing measured and verified up to this date is left to bill.</p>}
        {covered && <p className="text-sm text-slate-600">The advance already billed covers this work. Nothing is billed now; it is settled in the final account.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button icon={Receipt} className="min-h-11" loading={save.isPending} disabled={nothing || covered || reasonShort} onClick={() => save.mutate()}>
            Raise bill
          </Button>
        </div>
      </div>
    </div>
  );
}
