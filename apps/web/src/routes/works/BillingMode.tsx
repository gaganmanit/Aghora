import { BILLING_MODE_LABEL, ERROR_MESSAGES, formatINR, WORKS_STAGE_TRIGGERS, WORKS_TRIGGER_LABEL, type BillingMode, type WorksTrigger } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileText, Link2, Receipt } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, buttonClass, Card, Dialog, Field, formatDate, Select, StatusBadge } from '../../components/ui';
import { SALES_ROOT } from '../sales/types';
import type { Billing, SiteDoneSource, WorksBillRow, WorksStageRow } from './billTypes';

/**
 * Pass 12, 2.1: on a works booking, each stage says which site record finishes it (with Change
 * until it is demanded), and a card says whether the job is billed by stages or by measurement
 * (with Change while nothing holds it).
 */

/** The record that showed a stage done, as the stage line names it. */
export const SITE_SOURCE_LABEL: Record<SiteDoneSource, string> = {
  milestone: 'work-order stage',
  inspection: 'passed inspection',
  booking: 'booking',
  attendance: 'attendance',
  measurement: 'measurement',
  report: 'daily report',
};

/** "Done when: …" under a works stage, with Change while it may change. */
export function StageTrigger({ stage, onEdit }: { stage: WorksStageRow; onEdit?: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-label text-slate-500">
      <span>Done when: {stage.worksTrigger ? WORKS_TRIGGER_LABEL[stage.worksTrigger] : 'the stage name matches a site milestone'}</span>
      {onEdit && (
        <button type="button" className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline" aria-label={`Change Done when for ${stage.name}`} onClick={onEdit}>
          <Link2 className="size-3" aria-hidden="true" />
          Change
        </button>
      )}
    </p>
  );
}

const BY_NAME = 'by_name';

export function StageTriggerDialog({ bookingId, stage, onClose }: { bookingId: string; stage: WorksStageRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string>(stage.worksTrigger ?? BY_NAME);
  const save = useMutation({
    mutationFn: () => api(`/api/bookings/${bookingId}/stages/${stage.id}/works-trigger`, { method: 'PUT', body: { trigger: picked === BY_NAME ? null : (picked as WorksTrigger) } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      onClose();
    },
  });
  return (
    <Dialog
      title={`${stage.name}: done when`}
      description="Which record on site shows this stage is done. A stage done on site needs no reason when it is demanded."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Done when">
          <Select aria-label="Done when" value={picked} onChange={(e) => setPicked(e.target.value)}>
            {WORKS_STAGE_TRIGGERS.map((t) => (
              <option key={t} value={t}>
                {WORKS_TRIGGER_LABEL[t]}
              </option>
            ))}
            <option value={BY_NAME}>When a site milestone has the stage's name</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

const MODE_NOTE: Record<BillingMode, string> = {
  measurement: 'Only the advance stages are demanded as stages. The work is billed by running bills from the verified measurement.',
  stages: 'Each stage of the payment schedule is demanded in turn. No running bill is raised.',
};

/** "Billing: by measurement" or "by stages", with Change while nothing holds it. */
export function BillingModeCard({ bookingId, billing, canManage }: { bookingId: string; billing: Billing; canManage: boolean }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const other: BillingMode = billing.mode === 'measurement' ? 'stages' : 'measurement';
  const save = useMutation({
    mutationFn: () => api(`/api/bookings/${bookingId}/billing-mode`, { method: 'PUT', body: { mode: other } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      setAsking(false);
    },
  });
  const title = `Billing: ${BILLING_MODE_LABEL[billing.mode]}`;
  return (
    <Card
      aria-label={title}
      title={title}
      description={MODE_NOTE[billing.mode]}
      actions={canManage && billing.canChange ? <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>Change</Button> : undefined}
    >
      {billing.lockedBy ? (
        <p role="status" className="text-sm text-slate-600">
          {billing.lockedMessage ?? ERROR_MESSAGES.BILLING_MODE_LOCKED(billing.lockedBy)}
        </p>
      ) : (
        <p className="text-sm text-slate-600">How GST on a start-of-work advance is shown, and when a running bill on a short job must be invoiced: CA to confirm.</p>
      )}
      {asking && (
        <Dialog
          title={`Bill this job ${BILLING_MODE_LABEL[other]}?`}
          description={MODE_NOTE[other]}
          onClose={() => setAsking(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Keep {BILLING_MODE_LABEL[billing.mode]}
              </Button>
              <Button loading={save.isPending} onClick={() => save.mutate()}>
                Bill {BILLING_MODE_LABEL[other]}
              </Button>
            </>
          }
        >
          <ErrorBanner error={save.error} />
        </Dialog>
      )}
    </Card>
  );
}

/**
 * Pass 12, 2.2: the running bills (and the final bill) of a works booking billed by measurement, each
 * with its invoice, and Raise running bill for bills.create.
 */
export function WorksBillsCard({ bookingId, bills, canRaise }: { bookingId: string; bills: WorksBillRow[]; canRaise: boolean }) {
  return (
    <Card
      flush
      title="Running bills"
      description="Each bills the measured, verified quantity not billed before, at the quoted rates."
      actions={
        canRaise ? (
          <Link to="/bookings/$id/running-bill" params={{ id: bookingId }} className={buttonClass({ size: 'sm' })}>
            <Receipt className="size-4" aria-hidden="true" />
            Raise running bill
          </Link>
        ) : undefined
      }
    >
      {bills.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-slate-500 md:px-5">No running bill yet.</p>
      ) : (
        <ul aria-label="Running bills" className="divide-y divide-slate-100">
          {bills.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-5">
              <div className="min-w-0">
                <p className="font-medium text-slate-900">{x.kind === 'final' ? 'Final bill' : `Running bill ${x.billNo}`}</p>
                <p className="text-label text-slate-500 tabular-nums">
                  {formatDate(x.billDate)} · {formatINR(x.taxablePaise)} + GST
                  {x.advanceRecoveredPaise > 0 ? ` · advance recovered ${formatINR(x.advanceRecoveredPaise)}` : ''}
                  {x.unsignedReason ? ` · billed before the client signed: ${x.unsignedReason}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link to="/invoices/$id" params={{ id: x.salesInvoiceId }} className="flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline">
                  <FileText className="size-4" aria-hidden="true" />
                  {x.invoiceNo ?? 'Draft invoice'}
                </Link>
                <StatusBadge status={x.invoiceStatus} size="sm" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
