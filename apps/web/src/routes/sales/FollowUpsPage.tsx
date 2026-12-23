import { can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BellRing, CalendarCheck2, CheckCheck, Phone } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, buttonClass, Checkbox, cn, DataTable, Dialog, Field, formatDate, Input, PageHeader, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { shiftDays, todayIst } from '../../workflow';
import { CrmTabs } from './LeadsPage';
import { LeadStageBadge, useSalesSummary } from './parts';
import { WhyWeLost } from './LostReasons';
import { LeadWhatsApp } from './LeadWhatsApp';
import { FOLLOW_UPS_KEY, SALES_ROOT, type FollowUp } from './types';

type View = 'overdue' | 'today' | 'upcoming' | 'done';

/** Call-backs due: overdue first, today, the days ahead, and what was done. */
const lateLabel = (today: string, due: string) => {
  const n = Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000);
  return `${n} day${n === 1 ? '' : 's'} late`;
};

/** Sent quotations still open that lapse within a week (Pass 7, 2.3). */
export function QuotesEndingThisWeek({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <p role="status" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
      Quotes ending this week: {count}. Call these clients before the quotations lapse.
    </p>
  );
}

export function FollowUpsPage() {
  const me = useMe().data;
  const [view, setView] = useState<View>('overdue');
  const [closing, setClosing] = useState<FollowUp | null>(null);
  const q = useQuery({ queryKey: [...FOLLOW_UPS_KEY, view], queryFn: () => api<FollowUp[]>(`/api/follow-ups?view=${view}`) });
  const counts = useQuery({
    queryKey: [...FOLLOW_UPS_KEY, 'open'],
    queryFn: () => api<FollowUp[]>('/api/follow-ups?view=open'),
  });
  const summary = useSalesSummary();
  const today = todayIst();
  const open = counts.data ?? [];
  const canAct = !!me && can(me.role, 'crm.manage');
  const tabs = [
    { id: 'overdue' as View, label: 'Overdue', count: counts.data ? open.filter((f) => f.dueDate < today).length : undefined },
    { id: 'today' as View, label: 'Today', count: counts.data ? open.filter((f) => f.dueDate === today).length : undefined },
    { id: 'upcoming' as View, label: 'Upcoming', count: counts.data ? open.filter((f) => f.dueDate > today).length : undefined },
    { id: 'done' as View, label: 'Done' },
  ];

  const columns: Column<FollowUp>[] = [
    {
      header: 'Due',
      width: '120px',
      cell: (f) => (
        <span className={cn('whitespace-nowrap tabular-nums', f.status === 'open' && f.dueDate < today ? 'font-medium text-red-700' : f.dueDate === today ? 'font-medium text-amber-700' : 'text-slate-700')}>
          {f.dueDate === today ? 'Today' : formatDate(f.dueDate)}
          {f.status === 'open' && f.dueDate < today && <span className="block text-label font-normal">{lateLabel(today, f.dueDate)}</span>}
        </span>
      ),
    },
    {
      header: 'Lead',
      cell: (f) => (
        <div className="min-w-40">
          <Link to="/leads/$id" params={{ id: f.leadId }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {f.leadName}
          </Link>
          <p className="mt-0.5 text-label text-slate-500 tabular-nums">{f.leadNo}</p>
        </div>
      ),
    },
    {
      header: 'To do',
      cell: (f) => (
        <div className="min-w-56">
          <p className="text-slate-800">{f.purpose}</p>
          {f.outcome && <p className="mt-0.5 text-label text-slate-500">Outcome: {f.outcome}</p>}
        </div>
      ),
    },
    { header: 'With', hideOnSmall: true, cell: (f) => <span className="whitespace-nowrap text-slate-600">{f.assignedName ?? '—'}</span> },
    { header: 'Stage', hideOnSmall: true, cell: (f) => <LeadStageBadge stage={f.stage} size="sm" /> },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1px',
      cell: (f) => (
        <div className="flex justify-end gap-2">
          <a href={`tel:${f.phone}`} className={buttonClass({ variant: 'secondary', size: 'sm' })} aria-label={`Call ${f.leadName}`}>
            <Phone className="size-3.5" aria-hidden="true" />
            Call
          </a>
          <LeadWhatsApp leadId={f.leadId} phone={f.phone} size="sm" label={`WhatsApp ${f.leadName}`} />
          {f.status === 'open' && canAct && (
            <Button size="sm" icon={CheckCheck} onClick={() => setClosing(f)}>
              Done
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Leads" description="Everyone who asked about a house or a unit, from first call to booking." />
      <CrmTabs />
      <Tabs label="Follow-ups" tabs={tabs} value={view} onChange={setView} />
      <QuotesEndingThisWeek count={summary.data?.quotes.quotesExpiringIn7Days ?? 0} />
      {summary.data?.lostByReason && <div className="mb-4"><WhyWeLost counts={summary.data.lostByReason} /></div>}
      <ErrorBanner error={q.error} />
      <DataTable
        label="Follow-ups"
        columns={columns}
        rows={q.data ?? []}
        rowKey={(f) => f.id}
        loading={q.isPending}
        pageSize={25}
        empty={
          view === 'overdue'
            ? { icon: CalendarCheck2, title: 'Nothing overdue', description: 'Every call-back is on time.' }
            : view === 'today'
              ? { icon: BellRing, title: 'No follow-ups today' }
              : { icon: BellRing, title: view === 'done' ? 'No follow-ups done yet' : 'Nothing scheduled ahead' }
        }
        mobileCard={(f) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Link to="/leads/$id" params={{ id: f.leadId }} className="block truncate text-[15px] font-medium text-slate-900">
                  {f.leadName}
                </Link>
                <p className="mt-0.5 text-sm text-slate-700">{f.purpose}</p>
                <p className={cn('mt-0.5 text-label tabular-nums', f.status === 'open' && f.dueDate < today ? 'font-medium text-red-700' : 'text-slate-500')}>
                  {f.dueDate === today ? 'Due today' : `${f.status === 'open' && f.dueDate < today ? 'Overdue since' : 'Due'} ${formatDate(f.dueDate)}`}
                  {f.assignedName ? ` · ${f.assignedName}` : ''}
                </p>
              </div>
              <LeadStageBadge stage={f.stage} size="sm" />
            </div>
            <div className="flex gap-2">
              <a href={`tel:${f.phone}`} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'flex-1' })}>
                <Phone className="size-3.5" aria-hidden="true" />
                Call {f.phone}
              </a>
              <LeadWhatsApp leadId={f.leadId} phone={f.phone} size="sm" className="flex-1" />
              {f.status === 'open' && canAct && (
                <Button size="sm" icon={CheckCheck} className="flex-1" onClick={() => setClosing(f)}>
                  Mark done
                </Button>
              )}
            </div>
          </div>
        )}
      />
      {closing && <DoneDialog followUp={closing} onClose={() => setClosing(null)} />}
    </div>
  );
}

/** Close a follow-up with what came of it, and book the next call in the same step. */
export function DoneDialog({ followUp, onClose }: { followUp: Pick<FollowUp, 'id' | 'purpose' | 'leadName'>; onClose: () => void }) {
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState('');
  const [another, setAnother] = useState(true);
  const [dueDate, setDueDate] = useState(shiftDays(todayIst(), 3));
  const [purpose, setPurpose] = useState('');
  const done = useMutation({
    mutationFn: () =>
      api(`/api/follow-ups/${followUp.id}/done`, {
        method: 'POST',
        body: { outcome: outcome.trim() || null, next: another && purpose.trim() ? { dueDate, purpose: purpose.trim() } : undefined },
      }),
    onSuccess: async () => {
      toast.success('Follow-up done');
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      onClose();
    },
  });
  const nextMissing = another && !purpose.trim();
  return (
    <Dialog
      title="Follow-up done"
      description={`${followUp.leadName}: ${followUp.purpose}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={done.isPending} disabled={nextMissing} onClick={() => done.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={done.error} />
        <Field label="What happened?">
          <Textarea rows={2} maxLength={300} value={outcome} placeholder="e.g. Spoke to him; wants to visit on Sunday" onChange={(e) => setOutcome(e.target.value)} />
        </Field>
        <Checkbox label="Book the next follow-up" checked={another} onChange={(e) => setAnother(e.target.checked)} />
        {another && (
          <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <Field label="On">
              <Input type="date" value={dueDate} min={todayIst()} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            <Field label="To do" error={nextMissing ? 'Say what the next call is for' : undefined}>
              <Input value={purpose} maxLength={300} onChange={(e) => setPurpose(e.target.value)} />
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  );
}
