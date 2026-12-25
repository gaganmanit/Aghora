import { formatINR, TIER_LABEL, type QuoteTier } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ScrollText } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { buttonClass, DataTable, PageHeader, SearchInput, TableToolbar, Tabs, type Column } from '../../components/ui';
import { QuoteStatusBadge } from './parts';
import { QUOTATIONS_PATH, QUOTES_KEY, SALES_ROOT, type QuoteRow } from './types';

interface Saved {
  quotationId: string;
  revision: number;
  taxablePaise: number;
  /** Null for a trade works quotation's signed copy (0122). */
  tier: QuoteTier | null;
  savedAt: string;
  signedCopyOnFile?: boolean;
  cancelled?: boolean;
}
type Filter = 'all' | 'saved' | 'signed' | 'new';
export const agreementsKey = [...SALES_ROOT, 'agreements'] as const;

export function AgreementsPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const quotes = useQuery({ queryKey: [...QUOTES_KEY, 'list'], queryFn: () => api<QuoteRow[]>('/api/quotations') });
  const agreements = useQuery({ queryKey: agreementsKey, queryFn: () => api<Saved[]>('/api/agreements') });
  const byId = new Map(agreements.data?.map((a) => [a.quotationId, a]));
  const filtered = (quotes.data ?? [])
    .filter(
      (q) =>
        // Review M-11: a works quotation has no in-app agreement; only its signed copy is listed.
        (byId.has(q.id) || (q.kind !== 'works' && q.latest && q.status !== 'cancelled' && q.outcome !== 'declined')) &&
        matches(search, q.leadName, q.location, q.docNo, q.leadNo),
    )
    .sort((a, b) => (byId.get(b.id)?.savedAt ?? '').localeCompare(byId.get(a.id)?.savedAt ?? ''));
  const rows = filtered.filter((q) => filter === 'all' || (filter === 'signed' ? byId.get(q.id)?.signedCopyOnFile : byId.has(q.id) === (filter === 'saved')));
  const label = (q: QuoteRow) => {
    const a = byId.get(q.id);
    const what = a?.tier ? TIER_LABEL[a.tier] : 'Trade works';
    if (a?.signedCopyOnFile) return (a.cancelled ? 'Cancelled · ' : '') + 'Signed copy · ' + what + (a.revision ? ' · r' + a.revision : '');
    return a ? 'Revision ' + a.revision + ' · ' + what : 'Open agreement';
  };
  const columns: Column<QuoteRow>[] = [
    {
      header: 'Client',
      cell: (q) => (
        <div>
          <p className="font-medium text-slate-900">{q.leadName}</p>
          <p className="text-label text-slate-500">{q.location}</p>
        </div>
      ),
    },
    { header: 'Quotation', cell: (q) => (q.docNo ?? 'Draft') + ' · v' + q.version },
    { header: 'Quote status', cell: (q) => <QuoteStatusBadge quote={q} /> },
    {
      header: 'Agreement',
      cell: (q) => (
        <Link className="font-medium text-blue-700 hover:underline" to="/quotations/$id/agreement" params={{ id: q.id }}>
          {label(q)}
        </Link>
      ),
    },
    { header: 'Saved before GST', numeric: true, cell: (q) => (byId.has(q.id) ? formatINR(byId.get(q.id)!.taxablePaise) : '—') },
  ];
  const busy = quotes.isPending || agreements.isPending;
  const error = quotes.error || agreements.error;
  const saved = filtered.filter((q) => byId.has(q.id)).length;
  return (
    <div>
      <PageHeader
        title="Agreements"
        description="Open a quotation to negotiate scope and pricing. Each save keeps the earlier revision."
        actions={
          <Link to={QUOTATIONS_PATH} className={buttonClass({ variant: 'secondary' })}>
            Quotations
          </Link>
        }
      />
      <Tabs<Filter>
        label="Agreements"
        value={filter}
        onChange={setFilter}
        tabs={[
          { id: 'all', label: 'All', count: busy ? undefined : filtered.length },
          { id: 'saved', label: 'Saved', count: busy ? undefined : saved },
          { id: 'signed', label:'Signed copies',count:busy ? undefined : filtered.filter(q=>byId.get(q.id)?.signedCopyOnFile).length },
          { id: 'new', label: 'Without agreement', count: busy ? undefined : filtered.length - saved },
        ]}
      />
      <ErrorBanner error={error} />
      {!error && (
        <DataTable
          label="Agreements"
          columns={columns}
          rows={rows}
          rowKey={(q) => q.id}
          loading={busy}
          pageSize={25}
          toolbar={
            <TableToolbar>
              <SearchInput label="Search agreements" placeholder="Search client, area or quotation" value={search} onChange={setSearch} />
            </TableToolbar>
          }
          onRowClick={(q) => void navigate({ to: '/quotations/$id/agreement', params: { id: q.id } })}
          empty={{
            icon: ScrollText,
            title: 'No matching agreements',
            description: 'Select All to find a quotation or create one from a lead.',
          }}
          mobileCard={(q) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <b>{q.leadName}</b>
                <QuoteStatusBadge quote={q} size="sm" />
              </div>
              <p className="text-sm text-slate-500">
                {q.docNo ?? 'Draft'} · v{q.version} · {q.location}
              </p>
              <p className="font-medium text-blue-700">{label(q)}</p>
              {byId.has(q.id) && <p>{formatINR(byId.get(q.id)!.taxablePaise)} before GST</p>}
            </div>
          )}
        />
      )}
    </div>
  );
}
