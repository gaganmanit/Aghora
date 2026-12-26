import { amountInWords, can, formatINR, lateBillYearNote, RA_DEDUCTION_LABEL, RECOVERY, tdsSectionLabel } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BadgePercent, CalendarDays, FileSignature, FolderKanban, Handshake, IndianRupee, Pencil, Printer, ReceiptText, Ruler, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Badge, Button, buttonClass, Callout, Card, DetailList, DocPageSkeleton, formatDate, PageHeader, StatusBadge, TotalsPanel } from '../../components/ui';
import { WorkOrderHolds } from './WorkOrderHolds';
import { RaShareButton } from './ContractorShare';
import { PayBillDialog, PayStatusBadge, usePayable } from '../bills/PayBillDialog';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { bpsLabel } from '../../masterData';
import { RaBillForm, RaLinesTable, raTotalsRows } from './RaBillForm';
import { RA_BILLS_PATH, raKey, type RaDetail } from './types';
import { TdsLimitNote } from './TdsLimitNote';

const RA_STEPS = {
  approve: 'Approved and posted',
  cancel: 'Cancelled and reversed',
};

/** The journal an RA bill posts, as the accountant will see it (mirrors the API's raJournalLines). */
function postingOf(b: RaDetail): Array<{ account: string; debit?: number; credit?: number }> {
  const gst = b.cgstPaise + b.sgstPaise + b.igstPaise;
  const rows: Array<{ account: string; debit?: number; credit?: number }> = [
    {
      account: '5300 Sub-contractor charges',
      debit: b.grossPaise + (b.itcEligible ? 0 : gst),
    },
  ];
  if (b.itcEligible && gst > 0) rows.push({ account: 'GST input credit (1170–1172)', debit: gst });
  if (b.roundOffPaise > 0) rows.push({ account: '5900 Round off', debit: b.roundOffPaise });
  if (b.roundOffPaise < 0) rows.push({ account: '5900 Round off', credit: -b.roundOffPaise });
  if (b.netPayablePaise > 0)
    rows.push({
      account: `2110 ${b.contractorName}`,
      credit: b.netPayablePaise,
    });
  if (b.retentionPaise > 0) rows.push({ account: '2150 Retention payable', credit: b.retentionPaise });
  if (b.tdsPaise > 0)
    rows.push({
      account: `2140 TDS payable (${b.tdsSection})`,
      credit: b.tdsPaise,
    });
  if (b.advanceRecoveryPaise > 0)
    rows.push({
      account: '1140 Contractor advances',
      credit: b.advanceRecoveryPaise,
    });
  if (b.deductionsPaise > 0)
    rows.push({
      account: '5310 Recoveries from contractors',
      credit: b.deductionsPaise,
    });
  return rows;
}

/** One RA bill: lines from the verified sheets, deductions, totals, how it posts, the workflow and history. */
export function RaBillDetailPage({ id }: { id: string }) {
  const q = useQuery({
    queryKey: raKey(id),
    queryFn: () => api<RaDetail>(`/api/ra-bills/${id}`),
  });
  const me = useMe().data;
  const denied = q.error instanceof ApiError && [401, 403, 404].includes(q.error.status);
  if ((q.error && (!q.data || denied)) || (q.data && q.data.id !== id)) {
    return <DocLoadError error={q.error ?? new Error(RECOVERY.unexpectedReply('bill'))} backTo={RA_BILLS_PATH} backLabel="All RA bills" />;
  }
  if (!q.data || !me) return <DocPageSkeleton />;
  return (
    <>
      {q.error && (
        <Callout title="Could not refresh this bill" tone="warning" role="alert" className="mb-4"
          action={<Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch({ cancelRefetch: false })}>Retry bill check</Button>}>
          Check the current bill before saving or sending it for approval.
        </Callout>
      )}
      <RaView key={id} ra={q.data} readFailed={!!q.error} />
    </>
  );
}

function RaView({ ra, readFailed }: { ra: RaDetail; readFailed: boolean }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [editing, setEditing] = useState<RaDetail | null>(null);
  const isDraft = ra.status === 'draft';
  // Pass 11, 3.8: a bill dated in a locked month was posted on the first open day.
  const latePosted = !!ra.postingDate && ra.postingDate !== ra.billDate;
  // Pass 8, 3.5: paid, part paid or unpaid, and Pay from the bill's page (Group 1's helper and dialog).
  const [paying, setPaying] = useState(false);
  const payable = usePayable(`/api/ra-bills/${ra.id}/payable`, raKey(ra.id), ra.status === 'posted' && can(me.role, 'reports.view'));
  const mayPay = !!payable.data && payable.data.payNowPaise > 0 && can(me.role, 'vouchers.create');
  const workflow = useWorkflowActions({
    docType: 'ra_bill',
    doc: { ...ra, amountPaise: ra.netPayablePaise },
    only: readFailed ? [] : undefined,
    submitRevision: ra.updatedAt,
    onError: error => {
      if (error instanceof ApiError && error.code === 'RA_BILL_CHANGED') {
        void qc.invalidateQueries({ queryKey: raKey(ra.id), exact: true });
      }
    },
    labels: { approve: 'Approve and post', cancel: 'Cancel bill' },
    dialogs: {
      approve: {
        title: 'Approve and post this bill?',
        description: `${formatINR(ra.netPayablePaise)} becomes payable to ${ra.contractorName}; ${formatINR(ra.retentionPaise)} retention and ${formatINR(ra.tdsPaise)} TDS are held. Its measurement sheets are marked billed.`,
        confirm: 'Approve and post',
        comment: false,
      },
      cancel: {
        title: 'Cancel this RA bill?',
        description: 'A reversal entry is posted and its measurement sheets can be billed again. Only the latest bill of an order can be cancelled.',
        label: 'Reason',
        confirm: 'Cancel bill',
        comment: true,
      },
    },
  });

  if (editing) {
    return (
      <div>
        <PageHeader
          eyebrow={<BackLink to={RA_BILLS_PATH}>All RA bills</BackLink>}
          title={`Edit RA bill ${ra.raSeq}`}
          description="Review the verified sheets and update the date, advance or deductions."
        />
        <RaBillForm
          ra={editing}
          readFailed={readFailed}
          changed={ra.updatedAt !== editing.updatedAt || !isDraft || ra.workOrderId !== editing.workOrderId}
          onSaved={() => setEditing(null)}
          onCancel={() => setEditing(null)}
        />
      </div>
    );
  }

  const posting = postingOf(ra);
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={RA_BILLS_PATH}>All RA bills</BackLink>}
        title={ra.docNo ? `RA bill ${ra.docNo}` : `RA bill ${ra.raSeq}${ra.status === 'draft' ? ' (draft)' : ''}`}
        badge={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StatusBadge status={ra.status} />
            {payable.data && <PayStatusBadge status={payable.data.status} openPaise={payable.data.openPaise} />}
          </span>
        }
        meta={
          <>
            <span className="font-medium text-slate-700">{ra.contractorName}</span>
            <span aria-hidden="true">·</span>
            <span>{ra.woNo}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{latePosted ? `Bill date ${formatDate(ra.billDate)} · posted ${formatDate(ra.postingDate)}` : formatDate(ra.billDate)}</span>
          </>
        }
        actions={
          <>
            {mayPay && (
              <Button icon={IndianRupee} onClick={() => setPaying(true)}>
                Pay
              </Button>
            )}
            {isDraft && ra.createdBy === me.id && (
              <Button variant="secondary" icon={Pencil} disabled={readFailed} onClick={() => setEditing(ra)}>
                Edit draft
              </Button>
            )}
            {ra.status === 'posted' && <RaShareButton raId={ra.id} />}
            <Link to="/ra-bills/$id/print" params={{ id: ra.id }} className={buttonClass({ variant: 'secondary' })}>
              <Printer className="size-4" aria-hidden="true" />
              Print
            </Link>
            {workflow.buttons}
          </>
        }
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      {paying && (
        <PayBillDialog
          title={`Pay RA bill ${ra.docNo ?? ra.raSeq}`}
          payablePath={`/api/ra-bills/${ra.id}/payable`}
          payPath={`/api/ra-bills/${ra.id}/pay`}
          queryKey={raKey(ra.id)}
          onClose={() => setPaying(false)}
        />
      )}
      {(isDraft || ra.status === 'submitted' || ra.status === 'verified') && <WorkOrderHolds id={ra.workOrderId} />}
      {ra.status === 'cancelled' && (
        <div className="-mt-1 mb-5">
          <Callout tone="info" title="Cancelled">
            <p>The posting was reversed and the bill's measurement sheets are free to be billed again.</p>
          </Callout>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Contractor',
                  icon: Handshake,
                  value: (
                    <Link to="/contractors/$id" params={{ id: ra.contractorId }} className="hover:text-blue-700 hover:underline">
                      {ra.contractorName}
                    </Link>
                  ),
                  sub: ra.contractor.gstin ? `GSTIN ${ra.contractor.gstin}` : 'Not GST registered',
                },
                {
                  label: 'Work order',
                  icon: FileSignature,
                  value: (
                    <Link to="/work-orders/$id" params={{ id: ra.workOrderId }} className="hover:text-blue-700 hover:underline">
                      {ra.woNo}
                    </Link>
                  ),
                  sub: `${ra.woTitle} · ${formatINR(ra.woValuePaise)}`,
                },
                {
                  label: 'Site',
                  icon: FolderKanban,
                  value: `${ra.site.code} ${ra.site.name}`,
                },
                {
                  label: 'Bill date',
                  icon: CalendarDays,
                  value: formatDate(ra.billDate),
                  sub:
                    [
                      ra.contractorBillNo ? `Their bill no. ${ra.contractorBillNo}` : null,
                      latePosted ? `Posted ${formatDate(ra.postingDate)}. CA to confirm which month the input tax and TDS fall in.${lateBillYearNote(ra.billDate, ra.postingDate) ? ` ${lateBillYearNote(ra.billDate, ra.postingDate)}` : ''}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined,
                },
                {
                  label: 'TDS',
                  icon: BadgePercent,
                  value: ra.tdsSection ? `${bpsLabel(ra.tdsBps)} under ${tdsSectionLabel(ra.tdsSection)}` : 'None',
                  sub: ra.contractor.pan ? `PAN ${ra.contractor.pan}` : 'No PAN on file',
                },
                {
                  label: 'GST',
                  icon: ReceiptText,
                  value: !ra.gstRegistered ? 'None (unregistered)' : ra.interState ? 'IGST' : 'CGST + SGST',
                  sub: ra.gstRegistered ? (ra.itcEligible ? 'Input credit claimed' : 'Added to cost (no ITC on this site)') : undefined,
                },
                ra.createdByName && {
                  label: 'Prepared by',
                  icon: UserRound,
                  value: `${ra.createdByName}${ra.createdByRole ? ` (${ra.createdByRole})` : ''}`,
                },
                ra.notes && { label: 'Note', value: ra.notes, wide: true },
              ]}
            />
          </Card>

          <TdsLimitNote note={ra.tdsLimitNote} section={ra.tdsSection} />

          <Card flush title="Work billed" description={`Running bill ${ra.raSeq}: ${formatINR(ra.previousGrossPaise)} billed before, ${formatINR(ra.cumulativeGrossPaise)} to date.`}>
            <RaLinesTable lines={ra.lines} grossPaise={ra.grossPaise} />
          </Card>

          {ra.deductions.length > 0 && (
            <Card title="Other deductions" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {ra.deductions.map((d) => (
                  <li key={d.lineNo} className="flex items-start justify-between gap-3 px-4 py-3 md:px-5">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900">{RA_DEDUCTION_LABEL[d.kind]}</p>
                      <p className="text-label text-slate-500">{d.reason}</p>
                    </div>
                    <span className="shrink-0 font-medium text-red-700 tabular-nums">− {formatINR(d.amountPaise)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card
            title={ra.status === 'posted' ? 'Posted to the books' : 'Posts on approval'}
            description="Sub-contract cost on the site; the contractor's payable, retention and TDS against the contractor."
            flush
          >
            <ul className="divide-y divide-slate-100 text-sm tabular-nums sm:hidden">
              {posting.map((p) => (
                <li key={p.account} className="flex items-start justify-between gap-3 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="block text-slate-900">{p.account}</span>
                    <span className="text-label text-slate-500">{p.debit ? 'Debit' : 'Credit'}</span>
                  </span>
                  <span className={`shrink-0 font-medium ${p.debit ? 'text-slate-900' : 'text-slate-700'}`}>{formatINR(p.debit || p.credit || 0)}</span>
                </li>
              ))}
              <li className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-2.5 font-semibold text-slate-900">
                <span>Debits = credits</span>
                <span>{formatINR(posting.reduce((t, p) => t + (p.debit ?? 0), 0))}</span>
              </li>
            </ul>
            <table className="hidden w-full text-sm sm:table">
              <thead>
                <tr className="border-b border-slate-100 text-left text-label text-slate-500">
                  <th scope="col" className="px-4 py-2 font-medium md:px-5">
                    Account
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-medium">
                    Debit
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-medium md:pr-5">
                    Credit
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {posting.map((p) => (
                  <tr key={p.account}>
                    <td className={`px-4 py-2 md:px-5 ${p.credit ? 'pl-8 md:pl-10' : ''}`}>{p.account}</td>
                    <td className="px-4 py-2 text-right">{p.debit ? formatINR(p.debit) : ''}</td>
                    <td className="px-4 py-2 text-right md:pr-5">{p.credit ? formatINR(p.credit) : ''}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 font-semibold text-slate-900 tabular-nums">
                  <td className="px-4 py-2 md:px-5">Total</td>
                  <td className="px-4 py-2 text-right">{formatINR(posting.reduce((t, p) => t + (p.debit ?? 0), 0))}</td>
                  <td className="px-4 py-2 text-right md:pr-5">{formatINR(posting.reduce((t, p) => t + (p.credit ?? 0), 0))}</td>
                </tr>
              </tfoot>
            </table>
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <TotalsPanel label="Bill totals" className="md:max-w-none" rows={raTotalsRows(ra, ra, { tdsNote: false })} footer={<p className="text-label text-slate-500">{amountInWords(ra.netPayablePaise)}</p>} />
          <Card title="Measurement sheets" bodyClassName="p-0">
            <ul className="divide-y divide-slate-100">
              {ra.measurements.map((m) => (
                <li key={m.id}>
                  <Link to="/measurements/$id" params={{ id: m.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                    <span className="flex items-center gap-3">
                      <span className="flex size-8 items-center justify-center rounded-lg bg-cyan-50 text-cyan-700 ring-1 ring-cyan-100">
                        <Ruler className="size-4" aria-hidden="true" />
                      </span>
                      <span className="font-medium text-slate-900 tabular-nums">{m.docNo}</span>
                    </span>
                    <Badge tone="slate" size="sm">
                      {formatDate(m.mbDate)}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <DocHistory title="Timeline" history={ra.history} created={{ at: ra.createdAt, by: ra.createdByName }} stepLabels={RA_STEPS} />
        </div>
      </div>
    </div>
  );
}
