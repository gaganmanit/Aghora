import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Card } from '../../components/ui';
import { quoteKey } from './types';

export interface QuotationChanges {
  against: { id: string; version: number } | null;
  changes: Array<{ field: string; label: string; from: string | null; to: string | null }>;
}

/** "What changed from v1": read-only lines comparing this version with the one it revised (Pass 7, 2.4). */
export function QuotationChangesCard({ data }: { data: QuotationChanges }) {
  const titleId = useId();
  if (!data.against) return null;
  const title = `What changed from v${data.against.version}`;
  return (
    <Card title={title} titleId={titleId} aria-labelledby={titleId} flush>
      {data.changes.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-600 md:px-5">Nothing the client sees has changed.</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {data.changes.map((c) => (
            <li key={c.field} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 md:px-5">
              <span className="min-w-36 font-medium text-slate-900">{c.label}</span>
              <span className="text-slate-700 tabular-nums">{c.from !== null && c.to !== null ? `${c.from} → ${c.to}` : (c.to ?? c.from)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Loads the changes for a revised version; nothing for a first version. */
export function QuotationChangesSection({ id, revised }: { id: string; revised: boolean }) {
  const q = useQuery({ queryKey: [...quoteKey(id), 'changes'], queryFn: () => api<QuotationChanges>(`/api/quotations/${id}/changes`), enabled: revised });
  if (!revised) return null;
  if (q.error) return <ErrorBanner error={q.error} />;
  return q.data ? <QuotationChangesCard data={q.data} /> : null;
}
