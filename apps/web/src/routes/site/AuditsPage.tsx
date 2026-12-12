import { can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ClipboardCheck, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, DataTable, Dialog, Field, formatDate, Input, Money, PageHeader, StatusBadge, Textarea, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { SiteSelect } from './parts';
import { StockControlTabs, StockFigures } from './StockControlTabs';
import { docKey, listKey, type AuditDetail, type AuditRow } from './types';

/** Physical stock audits: count sheets per site, flagged against the book, approved into adjustments. */
export function AuditsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const list = useQuery({ queryKey: listKey('stock_audit'), queryFn: () => api<AuditRow[]>('/api/stock-audits') });
  const canAudit = !!me && can(me.role, 'stock.audit');
  const office = me?.role !== 'supervisor';

  const columns: Column<AuditRow>[] = [
    { header: 'Count date', cell: (a) => <span className="whitespace-nowrap tabular-nums">{formatDate(a.auditDate)}</span>, width: '120px' },
    {
      header: 'Audit',
      cell: (a) => (
        <Link to="/stock-control/audits/$id" params={{ id: a.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {a.docNo ?? 'Count sheet'}
        </Link>
      ),
    },
    { header: 'Site', cell: (a) => <span className="font-medium whitespace-nowrap text-slate-700">{a.projectCode}</span> },
    { header: 'Counted', numeric: true, cell: (a) => <span className="tabular-nums">{a.countedCount} of {a.lineCount}</span> },
    {
      header: 'Beyond tolerance',
      cell: (a) => (a.status === 'draft' ? <span className="text-slate-300">—</span> : a.flaggedCount > 0 ? <Badge tone="red">{a.flaggedCount} {a.flaggedCount === 1 ? 'item' : 'items'}</Badge> : <Badge tone="green">None</Badge>),
    },
    ...(office
      ? [
          { header: 'Shortage', numeric: true, cell: (a: AuditRow) => (a.status === 'draft' ? <span className="text-slate-300">—</span> : <Money paise={a.shortagePaise ?? 0} muted />) },
          { header: 'Excess', numeric: true, cell: (a: AuditRow) => (a.status === 'draft' ? <span className="text-slate-300">—</span> : <Money paise={a.excessPaise ?? 0} muted />) },
        ]
      : []),
    { header: 'Status', cell: (a) => <StatusBadge status={a.status} /> },
  ];

  const newButton = canAudit && (
    <Button icon={Plus} onClick={() => setStarting(true)}>
      Start a count
    </Button>
  );

  return (
    <div>
      <PageHeader title="Stock control" description="Count what is physically at a site; differences beyond the tolerance go to the manager." actions={newButton} tabs={<StockControlTabs />} />
      <StockFigures />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Stock audits"
        columns={columns}
        rows={list.data ?? []}
        rowKey={(a) => a.id}
        loading={list.isPending}
        onRowClick={(a) => void navigate({ to: '/stock-control/audits/$id', params: { id: a.id } })}
        pageSize={25}
        empty={{ icon: ClipboardCheck, title: 'No stock audits yet', description: 'Start a count sheet: the book quantity of every item at the site is listed for you to count against.', action: newButton }}
        mobileCard={(a) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">
                {a.projectCode} · {formatDate(a.auditDate)}
              </p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {a.docNo ?? 'Count sheet'} · {a.countedCount} of {a.lineCount} counted
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <StatusBadge status={a.status} size="sm" />
              {a.status !== 'draft' && a.flaggedCount > 0 && (
                <Badge tone="red" size="sm">
                  {a.flaggedCount} flagged
                </Badge>
              )}
            </div>
          </div>
        )}
      />
      {starting && <StartAuditDialog onClose={() => setStarting(false)} />}
    </div>
  );
}

function StartAuditDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [projectId, setProjectId] = useState('');
  const [auditDate, setAuditDate] = useState(todayIst());
  const [note, setNote] = useState('');
  const start = useMutation({
    mutationFn: () => api<AuditDetail>('/api/stock-audits', { method: 'POST', body: { projectId, auditDate, note: note.trim() || null } }),
    onSuccess: async (a) => {
      qc.setQueryData(docKey('stock_audit', a.id), a);
      await qc.invalidateQueries({ queryKey: listKey('stock_audit') });
      void navigate({ to: '/stock-control/audits/$id', params: { id: a.id } });
    },
  });
  return (
    <Dialog
      title="Start a stock count"
      description="Lists every item the books show at the site on this date. Count each one and enter what you find."
      icon={ClipboardCheck}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button loading={start.isPending} disabled={!projectId} onClick={() => start.mutate()}>
            Start count sheet
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Site">
          <SiteSelect value={projectId} onChange={setProjectId} />
        </Field>
        <Field label="Count date">
          <Input type="date" value={auditDate} max={todayIst()} onChange={(e) => setAuditDate(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={500} value={note} placeholder="e.g. Month-end count with the storekeeper" onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorBanner error={start.error} />
      </div>
    </Dialog>
  );
}
