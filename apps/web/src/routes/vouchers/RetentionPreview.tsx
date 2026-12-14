import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '../../api';
import { Button } from '../../components/ui';

interface Gate {
  heldPaise: number;
  availablePaise: number;
  blocked: boolean;
  reasons: string[];
}

interface Props {
  contractorId: string;
  projectId: string;
  date: string;
  amountPaise: number | null;
}

/** The office can save a draft while the gate is closed. Submission and posting recheck it. */
export function RetentionPreview({ contractorId, projectId, date, amountPaise }: Props) {
  const enabled = !!projectId && /^\d{4}-\d{2}-\d{2}$/.test(date);
  const lookup = useQuery({
    queryKey: ['retention-gate', projectId, contractorId, date],
    queryFn: () => api<Gate>('/api/dlp/retention-gate?' + new URLSearchParams({ projectId, contractorId, asOf: date })),
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const gate = lookup.data;
  const checking = lookup.isFetching;
  const failed = lookup.isError || !gate || !Number.isSafeInteger(gate.heldPaise) || !Number.isSafeInteger(gate.availablePaise);
  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 sm:col-span-2" aria-label="Retention check">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ShieldCheck className="size-4 text-blue-600" aria-hidden="true" /> Contractor retention
        </h3>
        {enabled && (
          <Button type="button" variant="ghost" size="sm" icon={RefreshCw} disabled={checking} onClick={() => void lookup.refetch()}>
            {checking ? 'Checking…' : failed ? 'Retry check' : 'Refresh'}
          </Button>
        )}
      </div>
      <div role="status" className="mt-2 text-sm text-slate-600">
        {!enabled ? 'Select the project and payment date to check retention.' : checking ? 'Checking the ledger and defects…' : failed ? (
          <p>Retention could not be checked. You can still save this draft.</p>
        ) : (
          <>
            <dl className="grid gap-3 min-[380px]:grid-cols-2">
              <div>
                <dt className="text-label">Held on date</dt>
                <dd className="break-words text-lg font-semibold tabular-nums text-slate-900">{formatINR(gate.heldPaise)}</dd>
              </div>
              <div>
                <dt className="text-label">Available to release</dt>
                <dd className="break-words text-lg font-semibold tabular-nums text-slate-900">{formatINR(gate.availablePaise)}</dd>
              </div>
            </dl>
            {gate.blocked ? (
              <ul className="mt-2 space-y-1 break-words text-amber-800">{gate.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            ) : (
              <>
                {gate.availablePaise < gate.heldPaise && <p className="mt-2">Later postings limit how much can be released on this date.</p>}
                {(amountPaise ?? 0) > gate.availablePaise && <p className="mt-2 font-medium text-red-700">Exceeds available retention</p>}
              </>
            )}
            <p className="mt-2 text-label">Saving a draft reserves no funds. The balance is checked again at submission and approval.</p>
          </>
        )}
      </div>
    </section>
  );
}
