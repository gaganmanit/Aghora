import { CESS_NOTE, CESS_STATUS_LABEL, CESS_STATUSES, ERROR_MESSAGES, formatINR, type CessStatus, type ProjectCess } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, Dialog, Field, Select, Textarea, toast, type BadgeTone } from '../../components/ui';
import { CONTRACTS_SUMMARY_KEY } from './types';

/** One active site's cess, as the contracts summary lists it. */
export type CessRow = ProjectCess & { projectCode: string; projectName: string };

const TONE: Record<CessStatus, BadgeTone> = { applies: 'blue', exempt: 'green', ca_to_confirm: 'amber' };

/**
 * Pass 9, 3.5 (research C3): whether the 1% construction cess applies to each active site, with
 * the estimate on the cost to date. A status only: nothing is posted. The owner records it.
 */
export function CessCard({ rows, canChange }: { rows: readonly CessRow[] | undefined; canChange: boolean }) {
  const [editing, setEditing] = useState<CessRow | null>(null);
  if (!rows?.length) return null;
  return (
    <Card title="Construction cess (1%)" titleId="cess-h" aria-labelledby="cess-h" description={CESS_NOTE} className="mb-5" flush>
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.projectId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-3 md:px-5">
            <div className="min-w-0">
              <p className="truncate font-medium text-slate-900">
                {r.projectCode} {r.projectName}
              </p>
              <p className="text-label text-slate-500">
                {r.status === 'exempt' ? `Exempt: ${r.reason ?? ''}` : `${formatINR(r.estimatePaise ?? 0)} on ${formatINR(r.costToDatePaise)} cost to date`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={TONE[r.status]}>{CESS_STATUS_LABEL[r.status]}</Badge>
              {canChange && (
                <Button variant="ghost" size="sm" icon={Pencil} aria-label={`Change cess status of ${r.projectCode}`} onClick={() => setEditing(r)}>
                  Change
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editing && <CessDialog row={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function CessDialog({ row, onClose }: { row: CessRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<CessStatus>(row.status);
  const [reason, setReason] = useState(row.reason ?? '');
  const [tried, setTried] = useState(false);
  const missing = status === 'exempt' && !reason.trim();
  const save = useMutation({
    mutationFn: () => api<ProjectCess>(`/api/projects/${row.projectId}/cess`, { method: 'PUT', body: { status, reason: reason.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: CONTRACTS_SUMMARY_KEY });
      toast.success('Cess status saved');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Construction cess: ${row.projectCode} ${row.projectName}`}
      size="md"
      description="Recorded for the CA. Nothing is posted to the books."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!missing) save.mutate();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Status">
          <Select value={status} onChange={(e) => (save.reset(), setStatus(e.target.value as CessStatus))}>
            {CESS_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CESS_STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reason" hint="Needed when exempt, e.g. the owner's own house under ₹50 lakh" error={tried && missing ? ERROR_MESSAGES.CESS_EXEMPT_REASON : undefined}>
          <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => (save.reset(), setReason(e.target.value))} />
        </Field>
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}
