import { can, ROLES, type Role } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, BellRing, CircleCheckBig, Eye, MessageCircle, Pencil, Play, Plus, Siren, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Checkbox, cn, DataTable, Dialog, Field, Input, PageHeader, Select, StatCard, Tabs, toast, type BadgeTone, type Column } from '../../components/ui';
import { splitLink, timeAgo } from '../alerts/notifications';
import { DueDatesCard, NotSeenOnSite } from './DueDates';
import { whatsappHref } from '../../components/share';

interface Rule {
  id: string;
  name: string;
  source: string;
  condition: string | null;
  level1Hours: number;
  level2Hours: number;
  level3Hours: number;
  level1Role: Role;
  level2Role: Role;
  level3Role: Role;
  active: boolean;
  openTickets: number;
  /** Pass 11, 4.6: roles of the rule with no active user; their alerts go to the owner. */
  unfilledRoles?: Role[];
}
interface Ticket {
  id: string;
  ruleId: string | null;
  ruleName: string | null;
  source: string;
  entityType: string;
  entityId: string;
  title: string;
  link: string | null;
  projectId: string | null;
  since: string;
  level: 1 | 2 | 3;
  status: 'open' | 'resolved';
  escalatedAt: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
}

const KEY = ['escalations'] as const;
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Manager', accountant: 'Accountant', supervisor: 'Site supervisor' };
const LEVEL_TONE: Record<number, BadgeTone> = { 1: 'amber', 2: 'violet', 3: 'red' };
const CONDITION_HINT: Record<string, string> = {
  approval_pending: 'Optional: one document type, e.g. voucher, purchase_bill, purchase_order',
  document_expiry: 'Optional: one folder, e.g. statutory, project',
};
const hours = (h: number) => (h === 0 ? 'at once' : h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} h`);

function Ladder({ r }: { r: Rule }) {
  const steps = [
    [r.level1Hours, r.level1Role],
    [r.level2Hours, r.level2Role],
    [r.level3Hours, r.level3Role],
  ] as const;
  return (
    <ol className="flex flex-wrap items-center gap-1.5">
      {steps.map(([h, role], i) => (
        <li key={i} className="flex items-center gap-1.5">
          {i > 0 && <ArrowRight className="size-3.5 text-slate-300" aria-hidden="true" />}
          <span className={cn('rounded-md px-2 py-1 text-label ring-1 ring-inset', i === 0 ? 'bg-amber-50 text-amber-900 ring-amber-200' : i === 1 ? 'bg-violet-50 text-violet-900 ring-violet-200' : 'bg-red-50 text-red-900 ring-red-200')}>
            <span className="font-semibold">L{i + 1}</span> {ROLE_LABEL[role]} · {hours(h)}
          </span>
          {r.unfilledRoles?.includes(role) && <span className="text-label font-medium text-amber-800">No active {ROLE_LABEL[role].toLowerCase()}: goes to the owner</span>}
        </li>
      ))}
    </ol>
  );
}

function RuleDialog({ rule, sources, onClose }: { rule: Rule | null; sources: Array<{ id: string; label: string }>; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: rule?.name ?? '',
    source: rule?.source ?? sources[0]?.id ?? 'approval_pending',
    condition: rule?.condition ?? '',
    level1Hours: rule?.level1Hours ?? 24,
    level2Hours: rule?.level2Hours ?? 48,
    level3Hours: rule?.level3Hours ?? 72,
    level1Role: rule?.level1Role ?? ('accountant' as Role),
    level2Role: rule?.level2Role ?? ('manager' as Role),
    level3Role: rule?.level3Role ?? ('owner' as Role),
    active: rule?.active ?? true,
  });
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((o) => ({ ...o, [k]: val }));
  const order = v.level1Hours <= v.level2Hours && v.level2Hours <= v.level3Hours;
  const run = useMutation({
    mutationFn: () => api(rule ? `/api/escalations/rules/${rule.id}` : '/api/escalations/rules', { method: rule ? 'PUT' : 'POST', body: { ...v, name: v.name.trim(), condition: v.condition.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      toast.success(rule ? 'Rule saved' : 'Rule added');
      onClose();
    },
  });
  return (
    <Dialog
      title={rule ? 'Edit escalation rule' : 'New escalation rule'}
      icon={Siren}
      size="md"
      description="Hours count from when the item became pending. Each level alerts its role once; the ticket closes by itself when the item is dealt with."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!v.name.trim() || !order} loading={run.isPending} onClick={() => run.mutate()}>
            {rule ? 'Save rule' : 'Add rule'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" required>
          <Input value={v.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Payments waiting for approval" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Watches" required>
            <Select value={v.source} onChange={(e) => set('source', e.target.value)}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Only" hint={CONDITION_HINT[v.source] ?? 'Optional narrowing'}>
            <Input value={v.condition} onChange={(e) => set('condition', e.target.value)} />
          </Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">Levels</legend>
          {([1, 2, 3] as const).map((n) => (
            <div key={n} className="grid grid-cols-[40px_minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-3">
              <Badge tone={LEVEL_TONE[n]!}>L{n}</Badge>
              <label className="relative block">
                <span className="sr-only">Level {n} after hours</span>
                <Input type="number" min={0} inputMode="numeric" value={v[`level${n}Hours`]} onChange={(e) => set(`level${n}Hours`, Number(e.target.value))} className="pr-14 text-right tabular-nums" />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-slate-400">hours</span>
              </label>
              <Select aria-label={`Level ${n} alerts`} value={v[`level${n}Role`]} onChange={(e) => set(`level${n}Role`, e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            </div>
          ))}
          {!order && (
            <p role="alert" className="text-label font-medium text-red-700">
              Each level must come at or after the one before it.
            </p>
          )}
        </fieldset>
        <Checkbox label="Active" description="Turning a rule off closes its open escalations." checked={v.active} onChange={(e) => set('active', e.target.checked)} />
        <ErrorBanner error={run.error} />
      </div>
    </Dialog>
  );
}

type Tab = 'open' | 'rules' | 'resolved';

/** M12 escalation matrix: open escalations by level, the SLA rules (owner edits), run the check now. */
export function EscalationsPage() {
  const me = useMe().data;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('open');
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const manage = !!me && can(me.role, 'escalations.manage');
  const rules = useQuery({ queryKey: [...KEY, 'rules'], queryFn: () => api<Rule[]>('/api/escalations/rules') });
  const sources = useQuery({ queryKey: [...KEY, 'sources'], queryFn: () => api<Array<{ id: string; label: string }>>('/api/escalations/sources') });
  const open = useQuery({ queryKey: [...KEY, 'tickets', 'open'], queryFn: () => api<Ticket[]>('/api/escalations/tickets?status=open') });
  // Read ahead so the button opens WhatsApp straight from the tap (a browser blocks a late window).
  const summary = useQuery({ queryKey: [...KEY, 'summary-text'], queryFn: () => api<{ text: string }>('/api/alerts/summary-text') });
  const resolved = useQuery({ queryKey: [...KEY, 'tickets', 'all'], enabled: tab === 'resolved', queryFn: () => api<Ticket[]>('/api/escalations/tickets?status=resolved') });
  const evaluate = useMutation({
    mutationFn: () => api<{ rules: number; opened: number; escalated: number; resolved: number; alerts: number }>('/api/escalations/evaluate', { method: 'POST' }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['notifications'] });
      toast.success('Check finished', `${r.opened} opened, ${r.escalated} raised, ${r.resolved} closed; ${r.alerts} alert${r.alerts === 1 ? '' : 's'} sent.`);
    },
  });
  const ack = useMutation({
    mutationFn: (id: string) => api(`/api/escalations/tickets/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      toast.success('Acknowledged');
    },
  });
  const sourceLabel = (id: string) => sources.data?.find((s) => s.id === id)?.label ?? id.replace(/_/g, ' ');
  const tickets = open.data ?? [];
  const byLevel = (n: number) => tickets.filter((t) => t.level === n).length;
  const go = (t: Ticket) => {
    if (!t.link) return;
    const { to, search } = splitLink(t.link);
    void navigate({ to, search: search as never });
  };

  const ticketColumns = (resolvedView: boolean): Column<Ticket>[] => [
    {
      header: 'Level',
      width: '72px',
      cell: (t) => (
        <Badge tone={resolvedView ? 'slate' : LEVEL_TONE[t.level]!} dot>
          L{t.level}
        </Badge>
      ),
    },
    {
      header: 'What is overdue',
      cell: (t) => (
        <div className="max-w-[34rem] min-w-[14rem] leading-5">
          <p className="font-medium text-slate-900">{t.title}</p>
          <p className="text-label text-slate-500">
            {t.ruleName ?? sourceLabel(t.source)}
            {t.acknowledgedAt && !resolvedView && ' · acknowledged'}
            {resolvedView && t.resolution && ` · ${t.resolution}`}
          </p>
        </div>
      ),
    },
    { header: resolvedView ? 'Closed' : 'Pending since', cell: (t) => <span className="whitespace-nowrap text-slate-600">{timeAgo(resolvedView ? (t.resolvedAt ?? t.since) : t.since)}</span> },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1px',
      cell: (t) => (
        <div className="flex justify-end gap-1.5">
          {t.link && (
            <Button size="sm" variant="secondary" icon={Eye} onClick={() => go(t)}>
              Open
            </Button>
          )}
          {!resolvedView && !t.acknowledgedAt && (
            <Button size="sm" variant="ghost" loading={ack.isPending && ack.variables === t.id} onClick={() => ack.mutate(t.id)}>
              Acknowledge
            </Button>
          )}
        </div>
      ),
    },
  ];

  const ruleColumns: Column<Rule>[] = [
    {
      header: 'Rule',
      cell: (r) => (
        <div className="min-w-[12rem] leading-5">
          <p className="font-medium text-slate-900">{r.name}</p>
          <p className="text-label text-slate-500">
            {sourceLabel(r.source)}
            {r.condition && ` · only ${r.condition}`}
          </p>
        </div>
      ),
    },
    { header: 'Who is alerted, and when', cell: (r) => <Ladder r={r} /> },
    {
      header: 'Status',
      cell: (r) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={r.active ? 'green' : 'slate'} size="sm" dot>
            {r.active ? 'Active' : 'Off'}
          </Badge>
          {r.openTickets > 0 && <span className="text-label text-slate-500">{r.openTickets} open</span>}
        </div>
      ),
    },
    {
      header: 'Edit',
      srOnlyHeader: true,
      width: '1px',
      cell: (r) =>
        manage ? (
          <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(r)}>
            Edit
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Escalations"
        description="Work that has waited too long is raised level by level until someone acts on it."
        actions={
          <>
            <Button variant="secondary" icon={Play} loading={evaluate.isPending} onClick={() => evaluate.mutate()}>
              Run check now
            </Button>
            <Button
              variant="secondary"
              icon={MessageCircle}
              disabled={!summary.data || summary.isFetching}
              title="Opens WhatsApp with today's summary. You choose who gets it and press Send."
              onClick={() => summary.data && window.open(whatsappHref(null, summary.data.text), '_blank', 'noopener')}
            >
              Send today's summary on WhatsApp
            </Button>
            {manage && (
              <Button icon={Plus} onClick={() => setEditing('new')}>
                New rule
              </Button>
            )}
          </>
        }
      />
      <div className="space-y-5">
        <ErrorBanner error={rules.error ?? open.error ?? evaluate.error ?? ack.error ?? summary.error} />
        <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
          <StatCard label="Open escalations" value={tickets.length} sub={tickets.length === 0 ? 'Nothing overdue' : 'Across all rules'} icon={BellRing} tone={tickets.length ? 'amber' : 'green'} loading={open.isPending} />
          <StatCard label="Level 1" value={byLevel(1)} sub="First reminder" icon={TriangleAlert} tone="amber" loading={open.isPending} />
          <StatCard label="Level 2" value={byLevel(2)} sub="Raised to the next role" icon={TriangleAlert} tone="violet" loading={open.isPending} />
          <StatCard label="Level 3" value={byLevel(3)} sub="At the top of the ladder" icon={Siren} tone="red" loading={open.isPending} />
        </div>
        <Tabs
          label="Escalations"
          value={tab}
          onChange={setTab}
          className="mb-0"
          tabs={[
            { id: 'open', label: 'Open', count: open.data?.length },
            { id: 'rules', label: 'Rules', count: rules.data?.length },
            { id: 'resolved', label: 'Closed' },
          ]}
        />
        {tab === 'open' && (
          <DataTable
            label="Open escalations"
            columns={ticketColumns(false)}
            rows={tickets}
            rowKey={(t) => t.id}
            loading={open.isPending}
            empty={{ icon: CircleCheckBig, title: 'Nothing overdue', description: 'Approvals, GST mismatches, bank lines and expiring documents are all within their time limits.' }}
            mobileCard={(t) => (
              <div className="space-y-2">
                <div className="flex items-start gap-2">
                  <Badge tone={LEVEL_TONE[t.level]!} dot>
                    L{t.level}
                  </Badge>
                  <p className="min-w-0 flex-1 text-sm font-medium text-slate-900">{t.title}</p>
                </div>
                <p className="text-label text-slate-500">
                  {t.ruleName ?? sourceLabel(t.source)} · {timeAgo(t.since)}
                </p>
                <div className="flex gap-2">
                  {t.link && (
                    <Button size="sm" variant="secondary" icon={Eye} onClick={() => go(t)}>
                      Open
                    </Button>
                  )}
                  {!t.acknowledgedAt && (
                    <Button size="sm" variant="ghost" onClick={() => ack.mutate(t.id)}>
                      Acknowledge
                    </Button>
                  )}
                </div>
              </div>
            )}
          />
        )}
        {tab === 'rules' && (
          <DataTable
            label="Escalation rules"
            columns={ruleColumns}
            rows={rules.data ?? []}
            rowKey={(r) => r.id}
            loading={rules.isPending}
            empty={{ icon: Siren, title: 'No rules', description: 'Add a rule to start raising overdue work.' }}
            mobileCard={(r) => (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">{r.name}</p>
                    <p className="text-label text-slate-500">{sourceLabel(r.source)}</p>
                  </div>
                  <Badge tone={r.active ? 'green' : 'slate'} size="sm" dot>
                    {r.active ? 'Active' : 'Off'}
                  </Badge>
                </div>
                <Ladder r={r} />
                {manage && (
                  <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEditing(r)}>
                    Edit
                  </Button>
                )}
              </div>
            )}
          />
        )}
        {tab === 'resolved' && (
          <DataTable label="Closed escalations" columns={ticketColumns(true)} rows={resolved.data ?? []} rowKey={(t) => t.id} loading={resolved.isPending} empty="No closed escalations yet." pageSize={30} />
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <DueDatesCard />
          <NotSeenOnSite />
        </div>
      </div>
      {editing && sources.data && <RuleDialog rule={editing === 'new' ? null : editing} sources={sources.data} onClose={() => setEditing(null)} />}
    </div>
  );
}
