import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Banknote, CalendarRange, Clock, FolderKanban, Hash, IndianRupee, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../../auth';
import { api } from '../../api';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, buttonClass, Callout, Card, Checkbox, DataTable, DetailList, Dialog, DocPageSkeleton, Field, FootCell, formatDate, PageHeader, Select, StatusBadge, toast, type Column } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { cashBankAccounts } from '../vouchers/fields';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { wageSheetKey, type WageSheetDetail, type WageSheetLine, type WageSheetPayable } from './types';

const columns: Column<WageSheetLine>[] = [
  { header: 'Labourer', cell: (l) => <span className="font-medium text-slate-900">{l.partyName}</span> },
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
  const payment = s.paymentVoucher && s.paymentVoucher.status !== 'cancelled' ? s.paymentVoucher : null;
  const mayPay = s.status === 'posted' && !payment && !s.paidEarlier && can(me.role, 'vouchers.create');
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
          workflow.buttons || mayPay || payment || s.paidEarlier ? (
            <>
              {workflow.buttons}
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

/**
 * One payment voucher for what is still owed on the sheet, optionally setting off open
 * advances; it then goes for approval. A sheet from before Pass 7 lists the earlier payments to
 * its labourers, and only the owner can confirm and pay it.
 */
function PayDialog({ s, onClose }: { s: WageSheetDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data!;
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  const [account, setAccount] = useState('');
  const [setOff, setSetOff] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const plan = useQuery({ queryKey: [...wageSheetKey(s.id), 'payable'], queryFn: () => api<WageSheetPayable>(`/api/wage-sheets/${s.id}/payable`) });
  const p = plan.data;
  const owner = me.role === 'owner';
  const blocked = !p || p.payPaise === 0 || (p.legacy && (!owner || !confirmed));
  const pay = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`/api/wage-sheets/${s.id}/pay`, {
        method: 'POST',
        body: { cashBankAccountId: account, setOffAdvances: setOff, ...(p?.legacy ? { confirmEarlierPayments: confirmed } : {}) },
      }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: wageSheetKey(s.id) });
      toast.success('Payment voucher made. It goes for approval like any payment.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
  });
  const owed = p ? p.lines.filter((l) => l.payPaise > 0).length : 0;
  return (
    <Dialog
      title="Pay this wage sheet"
      size="lg"
      description={
        p
          ? p.payPaise === 0
            ? 'Nothing is left to pay: earlier vouchers paid these wages.'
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
                <th className="py-1 text-right font-medium">To pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {p.lines.map((l) => (
                <tr key={l.partyId}>
                  <td className="py-1.5 font-medium text-slate-900">{l.partyName}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatINR(l.wagePaise)}</td>
                  <td className="py-1.5 text-right tabular-nums">{l.paidPaise > 0 ? formatINR(l.paidPaise) : '—'}</td>
                  <td className="py-1.5 text-right tabular-nums">{l.payPaise > 0 ? formatINR(l.payPaise) : <Badge tone="green">Paid</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {p?.legacy && p.payPaise > 0 && (
          <Callout tone="warning" title="This sheet is from before wages were paid from the sheet">
            <p>Ordinary vouchers may already have paid it. Check these payments to its labourers since {formatDate(s.fromDate)}:</p>
            {p.earlierPayments.length === 0 ? (
              <p className="mt-1">No payment vouchers to these labourers since then.</p>
            ) : (
              <ul className="mt-1 list-disc pl-5">
                {p.earlierPayments.map((e) => (
                  <li key={`${e.voucherId}:${e.partyId}`}>
                    {e.docNo ?? 'Draft voucher'}, {formatDate(e.date)}: {e.partyName} {formatINR(e.amountPaise)}
                    {e.status !== 'posted' ? ' (awaiting approval)' : ''}
                  </li>
                ))}
              </ul>
            )}
            {owner ? (
              <div className="mt-2">
                <Checkbox label="I have checked the earlier payments; pay what is still owed" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              </div>
            ) : (
              <p className="mt-2 font-medium">Only the owner can confirm and pay this sheet.</p>
            )}
          </Callout>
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
