import { can, formatINR, LABOUR_SKILL_LABEL } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Banknote, CalendarRange, ClipboardCheck, Clock, FolderKanban, Hash, IndianRupee, Printer, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../../auth';
import { api } from '../../api';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, buttonClass, Callout, Card, Checkbox, DataTable, DetailList, Dialog, DocPageSkeleton, Field, FootCell, formatDate, formatIstDate, Input, PageHeader, Select, StatusBadge, toast, type Column } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { cashBankAccounts } from '../vouchers/fields';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { wageSheetKey, type WageSheetDetail, type WageSheetLine, type WageSheetPayable } from './types';

const columns: Column<WageSheetLine>[] = [
  {
    header: 'Labourer',
    cell: (l) => (
      <div>
        <span className="font-medium text-slate-900">{l.partyName}</span>
        {l.belowMinimum && (
          <span className="mt-0.5 block text-label font-medium text-amber-800">
            Below the minimum for {LABOUR_SKILL_LABEL[l.belowMinimum.skill].toLowerCase()} ({formatINR(l.belowMinimum.minimumPaise).replace(/\.00$/, '')})
          </span>
        )}
      </div>
    ),
  },
  {
    header: 'Days',
    numeric: true,
    cell: (l) => (
      <div className="flex flex-col items-end">
        {l.days}
        <span className="text-label text-slate-500">
          {l.presentDays} P · {l.halfDays} H
        </span>
      </div>
    ),
  },
  { header: 'OT hours', numeric: true, cell: (l) => l.otHours },
  { header: 'Rate / day', numeric: true, cell: (l) => formatINR(l.dailyRatePaise) },
  { header: 'OT amount', numeric: true, cell: (l) => formatINR(l.otPaise) },
  { header: 'Amount', numeric: true, cell: (l) => formatINR(l.amountPaise) },
];

/** One wage sheet: period and facts, lines with a totals row, workflow buttons and history. */
export function WageSheetDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: wageSheetKey(id), queryFn: () => api<WageSheetDetail>(`/api/wage-sheets/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo="/labour/wage-sheets" backLabel="All wage sheets" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <SheetView s={q.data} />;
}

function SheetView({ s }: { s: WageSheetDetail }) {
  const navigate = useNavigate();
  const me = useMe().data!;
  const [paying, setPaying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const payment = s.paymentVoucher && s.paymentVoucher.status !== 'cancelled' ? s.paymentVoucher : null;
  const mayPay = s.status === 'posted' && !payment && !s.paidEarlier && can(me.role, 'vouchers.create');
  // A sheet from before Pass 7: the owner confirms the earlier payments were checked, once (re-review N-2).
  const mayConfirm = s.status === 'posted' && !!s.legacyPayment && !s.earlierPaymentsConfirmedAt && !payment && !s.paidEarlier && me.role === 'owner';
  const workflow = useWorkflowActions({ docType: 'wage_sheet', doc: s, onDone: (a) => a === 'discard' && void navigate({ to: '/labour/wage-sheets' }) });
  const sum = (pick: (l: WageSheetLine) => number) => s.lines.reduce((t, l) => t + pick(l), 0);
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to="/labour/wage-sheets">All wage sheets</BackLink>}
        title={`Wage sheet ${formatDate(s.fromDate)} to ${formatDate(s.toDate)}`}
        badge={<StatusBadge status={s.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">
              {s.projectCode} {s.projectName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700 tabular-nums">{formatINR(s.totalPaise)}</span>
          </>
        }
        actions={
          workflow.buttons || mayPay || mayConfirm || payment || s.paidEarlier || s.status === 'posted' ? (
            <>
              {workflow.buttons}
              {s.status === 'posted' && (
                <Link to="/labour/wage-sheets/$id/print" params={{ id: s.id }} className={buttonClass({ variant: 'secondary' })}>
                  <Printer className="size-4" aria-hidden="true" />
                  Print register
                </Link>
              )}
              {s.paidEarlier && !payment && (
                <Badge tone="green" className="self-center">
                  Paid by earlier vouchers
                </Badge>
              )}
              {payment && (
                <Link to="/vouchers/$id" params={{ id: payment.id }} className={buttonClass({ variant: 'secondary' })}>
                  <Banknote className="size-4" aria-hidden="true" />
                  {payment.status === 'posted' ? `Paid by ${payment.docNo}` : 'Payment voucher (awaiting approval)'}
                </Link>
              )}
              {mayConfirm && (
                <Button variant="secondary" icon={ClipboardCheck} onClick={() => setConfirming(true)}>
                  Confirm earlier payments checked
                </Button>
              )}
              {mayPay && (
                <Button icon={Banknote} onClick={() => setPaying(true)}>
                  Pay this wage sheet
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      {paying && <PayDialog s={s} onClose={() => setPaying(false)} />}
      {confirming && <ConfirmEarlierDialog s={s} onClose={() => setConfirming(false)} />}
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Project', icon: FolderKanban, value: `${s.projectCode} ${s.projectName}` },
                { label: 'Period', icon: CalendarRange, value: `${formatDate(s.fromDate)} – ${formatDate(s.toDate)}` },
                { label: 'Total wages', icon: IndianRupee, value: formatINR(s.totalPaise) },
                { label: 'Labourers', icon: Users, value: String(s.lines.length) },
                { label: 'Overtime', icon: Clock, value: `${s.hoursPerDay} h day, ${s.otMultiplier}× rate` },
                s.earlierPaymentsConfirmedAt && {
                  label: 'Earlier payments checked',
                  icon: ClipboardCheck,
                  value: `${s.earlierPaymentsConfirmedByName ?? 'Owner'}, ${formatIstDate(s.earlierPaymentsConfirmedAt)}`,
                },
                s.docNo ? { label: 'Entry', icon: Hash, value: s.docNo } : s.createdByName && {
                  label: 'Created by',
                  icon: UserRound,
                  value: (
                    <>
                      {s.createdByName}
                      {s.createdByRole ? ` (${s.createdByRole})` : ''}
                    </>
                  ),
                },
              ]}
            />
          </Card>
          <Card flush title={<span id="lines-h">Lines</span>} description="Days worked from attendance, at each labourer's daily rate." aria-labelledby="lines-h">
            <DataTable
              bare
              label="Wage sheet lines"
              columns={columns}
              rows={s.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                <tr>
                  <FootCell colSpan={4}>Total</FootCell>
                  <FootCell numeric>{formatINR(sum((l) => l.otPaise))}</FootCell>
                  <FootCell numeric className="text-base">
                    {formatINR(s.totalPaise)}
                  </FootCell>
                </tr>
              }
            />
          </Card>
        </div>
        <DocHistory history={s.history} />
      </div>
    </div>
  );
}

/** The payments to the sheet's labourers since its first day, for the owner to check. */
function EarlierPayments({ s, p }: { s: WageSheetDetail; p: WageSheetPayable }) {
  return (
    <>
      <p>Ordinary vouchers may already have paid it. These are the payments to its labourers since {formatDate(s.fromDate)}:</p>
      {p.earlierPayments.length === 0 ? (
        <p className="mt-1">No payment vouchers to these labourers since then.</p>
      ) : (
        <ul className="mt-1 list-disc pl-5">
          {p.earlierPayments.map((e) => (
            <li key={`${e.voucherId}:${e.partyId}`}>
              {e.docNo ?? 'Draft voucher'}, {formatDate(e.date)}: {e.partyName} {formatINR(e.amountPaise)}
              {e.status !== 'posted' ? ' (waiting for approval)' : ''}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The owner's one-time check of a sheet from before Pass 7 (re-review N-2): the earlier payments
 * to its labourers are listed; confirming records who and when, so the accountant can then make
 * the payment voucher and the owner approves it as checker.
 */
function ConfirmEarlierDialog({ s, onClose }: { s: WageSheetDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const plan = useQuery({ queryKey: [...wageSheetKey(s.id), 'payable'], queryFn: () => api<WageSheetPayable>(`/api/wage-sheets/${s.id}/payable`) });
  const confirm = useMutation({
    mutationFn: () => api<WageSheetDetail>(`/api/wage-sheets/${s.id}/confirm-earlier-payments`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: wageSheetKey(s.id) });
      toast.success('Earlier payments confirmed. The accountant can now pay what is still owed.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Confirm earlier payments checked"
      size="lg"
      description="This sheet is from before wages were paid from the sheet."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={confirm.isPending} disabled={!plan.data} onClick={() => confirm.mutate()}>
            I have checked them
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={plan.error} />
        {plan.data && (
          <Callout tone="warning" title="Check the earlier payments">
            <EarlierPayments s={s} p={plan.data} />
            <p className="mt-2">Pay then pays only what is still owed to each labourer. The voucher goes for approval like any payment.</p>
          </Callout>
        )}
        <ErrorBanner error={confirm.error} />
      </div>
    </Dialog>
  );
}

/**
 * One payment voucher for what is still owed on the sheet, optionally setting off open
 * advances; it then goes for approval. A sheet from before Pass 7 is paid only after the owner
 * has confirmed its earlier payments were checked.
 */
function PayDialog({ s, onClose }: { s: WageSheetDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data!;
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  const [account, setAccount] = useState('');
  const [setOff, setSetOff] = useState(true);
  const [instrumentRef, setInstrumentRef] = useState('');
  const plan = useQuery({ queryKey: [...wageSheetKey(s.id), 'payable'], queryFn: () => api<WageSheetPayable>(`/api/wage-sheets/${s.id}/payable`) });
  const p = plan.data;
  const waitingOwner = !!p?.legacy && !p.confirmedAt;
  const blocked = !p || p.payPaise === 0 || waitingOwner;
  const pay = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/wage-sheets/${s.id}/pay`, { method: 'POST', body: { cashBankAccountId: account, setOffAdvances: setOff, ...(instrumentRef.trim() ? { instrumentRef: instrumentRef.trim() } : {}) } }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: wageSheetKey(s.id) });
      toast.success('Payment voucher made. It goes for approval like any payment.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
  });
  const owed = p ? p.lines.filter((l) => l.payPaise > 0).length : 0;
  const amount = (paise: number) => (paise > 0 ? formatINR(paise) : '—');
  return (
    <Dialog
      title="Pay this wage sheet"
      size="lg"
      description={
        p
          ? p.payPaise === 0
            ? 'Nothing is left to pay: other vouchers pay these wages.'
            : `${formatINR(p.payPaise)} still owed to ${owed} ${owed === 1 ? 'labourer' : 'labourers'}, in one payment voucher.`
          : 'Working out what is still owed…'
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={pay.isPending} disabled={!account || blocked} onClick={() => pay.mutate()}>
            Make payment voucher
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={plan.error} />
        {p && (
          <table className="w-full text-sm" aria-label="What is paid to each labourer">
            <thead>
              <tr className="text-left text-label text-slate-500">
                <th className="py-1 font-medium">Labourer</th>
                <th className="py-1 text-right font-medium">Wage</th>
                <th className="py-1 text-right font-medium">Paid already</th>
                <th className="py-1 text-right font-medium">Waiting for approval</th>
                <th className="py-1 text-right font-medium">To pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {p.lines.map((l) => (
                <tr key={l.partyId}>
                  <td className="py-1.5 font-medium text-slate-900">{l.partyName}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatINR(l.wagePaise)}</td>
                  <td className="py-1.5 text-right tabular-nums">{amount(l.paidPaise)}</td>
                  <td className="py-1.5 text-right tabular-nums">{amount(l.waitingPaise)}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {l.payPaise > 0 ? formatINR(l.payPaise) : <Badge tone={l.waitingPaise > 0 ? 'amber' : 'green'}>{l.waitingPaise > 0 ? 'Waiting' : 'Paid'}</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {p?.legacy && p.payPaise > 0 && (
          waitingOwner ? (
            <Callout tone="warning" title="The owner checks the earlier payments first">
              <EarlierPayments s={s} p={p} />
              <p className="mt-2 font-medium">
                {me.role === 'owner'
                  ? 'Close this and use "Confirm earlier payments checked" on the sheet first.'
                  : 'The owner confirms these were checked before this sheet can be paid.'}
              </p>
            </Callout>
          ) : (
            <Callout tone="info" title="Earlier payments checked">
              <p>
                Confirmed by {s.earlierPaymentsConfirmedByName ?? 'the owner'} on {formatIstDate(p.confirmedAt)}. Only what is still owed is paid.
              </p>
            </Callout>
          )
        )}
        <Field label="Pay from">
          <Select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Choose cash or bank</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Cheque or UTR number" hint="Optional. Leave blank for cash.">
          <Input value={instrumentRef} maxLength={40} onChange={(e) => setInstrumentRef(e.target.value)} />
        </Field>
        <Checkbox
          label="Set off open advances"
          description="Each labourer's open advance is recovered from their wage, never more than the wage. An advance another waiting voucher already sets off is not taken again."
          checked={setOff}
          onChange={(e) => setSetOff(e.target.checked)}
        />
        <ErrorBanner error={pay.error} />
      </div>
    </Dialog>
  );
}
