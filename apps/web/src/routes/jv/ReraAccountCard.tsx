import { formatINR } from '@aghora/shared';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Card, cn, Field, formatDate, Select, Textarea } from '../../components/ui';

/** GET /api/projects/:id/rera-account (Pass 8, 2.5). */
export interface ReraAccount {
  reraNo: string | null;
  /** Pass 11, 2.5: the designated account's id, kept when the owner records an exemption. */
  reraAccountId?: string | null;
  /** Pass 11, 2.5: why the project is exempt from RERA registration (instead of a number). */
  exemptReason?: string | null;
  exemptDocument?: { id: string; title: string } | null;
  accountName: string | null;
  /** Pass 9, 2.6: the day the account was designated; paid in and taken out count from it. */
  accountFrom: string | null;
  /** Pass 9, 2.6: what the account held before that day (not counted). */
  beforePaise: number;
  collectionsPaise: number;
  requiredPaise: number;
  paidInPaise: number;
  takenOutPaise: number;
  balancePaise: number;
  shortPaise: number;
  note: string;
}

export const reraAccountKey = (projectId: string) => ['projects', projectId, 'rera-account'] as const;

/**
 * Pass 11, 2.5: a development project books units only with a RERA number or a recorded exemption.
 * With neither, the card says so; the owner records the exemption here: the reason in their own
 * words, with the paper filed on the project if there is one. The app does not judge the limits;
 * the RERA consultant does.
 */
function ReraRegistration({ projectId, r }: { projectId: string; r: ReraAccount }) {
  const me = useMe();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [documentId, setDocumentId] = useState('');
  const docs = useQuery({
    queryKey: ['dms', 'documents', { projectId }],
    enabled: open,
    queryFn: () => api<Array<{ id: string; title: string }>>(`/api/dms/documents?${new URLSearchParams({ projectId })}`),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/api/projects/${projectId}/rera`, {
        method: 'PUT',
        body: { reraNo: null, reraAccountId: r.reraAccountId ?? null, exemptReason: reason.trim(), exemptDocumentId: documentId || null },
      }),
    onSuccess: () => {
      setOpen(false);
      return qc.invalidateQueries({ queryKey: reraAccountKey(projectId) });
    },
  });
  if (r.reraNo) return null;
  if (r.exemptReason) {
    return (
      <div className="mb-2 text-sm text-slate-700">
        <p>{`Exempt from RERA registration: ${r.exemptReason}`}</p>
        {r.exemptDocument && <p className="text-label text-slate-500">{`Paper: ${r.exemptDocument.title}`}</p>}
      </div>
    );
  }
  const isOwner = me.data?.role === 'owner';
  return (
    <Callout tone="warning" className="mb-3">
      <p>Units can be booked once the project has a RERA number or a recorded exemption. CA or RERA consultant to confirm.</p>
      {isOwner && !open && (
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => setOpen(true)}>
          Record an exemption
        </Button>
      )}
      {isOwner && open && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <ErrorBanner error={save.error} />
          <Field label="Why the project is exempt" hint="In your words, 10 to 300 characters. The RERA number goes on the project in Masters.">
            <Textarea rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Field label="Paper in Documents" hint="Optional. File it on this project first.">
            <Select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
              <option value="">No paper</option>
              {(docs.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={reason.trim().length < 10 || save.isPending}>
              Save the exemption
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Callout>
  );
}

/**
 * Pass 8, 2.5: the RERA 70% account of a development project: collections, the 70% to hold, what was
 * paid in and taken out (from the day the account was designated, Pass 9, 2.6), and the shortfall.
 * Shows nothing for a project that is not a development.
 */
export function ReraAccountCard({ projectId, footer }: { projectId: string; /** Pass 10, 2.6: the link to the year's statement. */ footer?: ReactNode }) {
  const q = useQuery({
    queryKey: reraAccountKey(projectId),
    queryFn: () => api<ReraAccount>(`/api/projects/${projectId}/rera-account`),
  });
  if (q.error instanceof ApiError && q.error.code === 'NOT_A_DEVELOPMENT_PROJECT') return null;
  const r = q.data;
  const row = (label: string, value: number, strong = false) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className={cn('text-sm', strong ? 'font-semibold text-slate-900' : 'text-slate-600')}>{label}</dt>
      <dd className={cn('text-sm tabular-nums', strong ? 'font-semibold text-slate-900' : 'text-slate-800')}>{formatINR(value)}</dd>
    </div>
  );
  return (
    <Card title="RERA account" titleId="rera-account" aria-labelledby="rera-account" description="70% of the money from buyers is held in this bank account">
      {q.error ? (
        <ErrorBanner error={q.error} />
      ) : !r ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <ReraRegistration projectId={projectId} r={r} />
          <p className="mb-2 text-sm text-slate-700">
            {r.reraNo ? <>RERA number <span className="font-medium text-slate-900">{r.reraNo}</span>{' · '}</> : r.exemptReason ? null : 'No RERA number entered yet. · '}
            {r.accountName ?? 'No RERA bank account chosen yet. The owner chooses it on the project.'}
          </p>
          {r.accountFrom && <p className="mb-2 text-label text-slate-500">Counted from {formatDate(r.accountFrom)}</p>}
          <dl className="divide-y divide-slate-100">
            {row('Collected from buyers', r.collectionsPaise)}
            {row('70% to hold', r.requiredPaise)}
            {row('Paid into the RERA account', r.paidInPaise)}
            {row('Taken out', r.takenOutPaise)}
            {row('Balance', r.balancePaise, true)}
          </dl>
          {r.accountFrom && r.beforePaise !== 0 && (
            <p className="mt-2 text-sm text-slate-600 tabular-nums">
              {`In the account before ${formatDate(r.accountFrom)}: ${formatINR(r.beforePaise).replace(/\.00$/, '')} (not counted; CA to confirm)`}
            </p>
          )}
          <p className={cn('mt-2 text-sm font-semibold', r.shortPaise > 0 ? 'text-red-700' : 'text-emerald-700')}>
            {r.shortPaise > 0 ? `Short ${formatINR(r.shortPaise).replace(/\.00$/, '')}` : 'The 70% is held.'}
          </p>
          <Callout tone="warning" className="mt-3">
            <p>{r.note}</p>
          </Callout>
          {r.accountName && footer}
        </>
      )}
    </Card>
  );
}
