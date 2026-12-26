import { can, QA_STAGE_LABEL } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ClipboardPen, Plus, RotateCcw } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, DataTable, Dialog, Field, formatDate, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, Textarea, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { SiteSelect, useSites } from '../site/parts';
import { BillingStagesCard } from './BillingStagesCard';
import { InspectionPlan } from './InspectionPlan';
import { PlacePicker, PlacesCard } from './PlacesCard';
import { QualityFigures, QualityTabs } from './parts';
import { docKey, listKey, type InspectionDetail, type InspectionRow, type TemplateRow } from './types';

type Tab = '' | 'draft' | 'submitted' | 'open' | 'posted';

/** Stage-wise QA/QC inspections: filled at site against a checklist, signed off by a manager. */
export function InspectionsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const [starting, setStarting] = useState(false);
  const list = useQuery({ queryKey: listKey('qa_inspection'), queryFn: () => api<InspectionRow[]>('/api/qa-inspections') });
  const sites = useSites().data ?? [];
  const canInspect = !!me && can(me.role, 'quality.inspect');
  const site = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const filtered = (list.data ?? []).filter((r) => (!projectId || r.projectId === projectId) && matches(q, r.docNo, r.templateName, r.location, r.milestone, r.projectCode, QA_STAGE_LABEL[r.stage]));
  const inTab = (r: InspectionRow, t: Tab) => (t === 'open' ? r.open : r.status === t);
  const rows = filtered.filter((r) => !tab || inTab(r, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((r) => inTab(r, t)).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Being filled', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting sign-off', count: count('submitted') },
    { id: 'open' as Tab, label: 'Failed, open', count: count('open') },
    { id: 'posted' as Tab, label: 'Signed off', count: count('posted') },
  ];

  const columns: Column<InspectionRow>[] = [
    { header: 'Date', cell: (r) => <span className="whitespace-nowrap tabular-nums">{formatDate(r.inspectionDate)}</span>, width: '112px' },
    {
      header: 'Inspection',
      cell: (r) => (
        <Link to="/quality/$id" params={{ id: r.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {r.docNo ?? 'Draft'}
        </Link>
      ),
    },
    {
      header: 'Checklist',
      cell: (r) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-slate-800">{r.templateName}</span>
          <span className="block truncate text-label text-slate-500">
            {r.reinspectionOfNo ? `Re-check of ${r.reinspectionOfNo} · ` : ''}
            {r.location}
          </span>
        </span>
      ),
    },
    { header: 'Site', hideOnSmall: true, cell: (r) => <span className="whitespace-nowrap text-slate-700">{r.projectCode}</span> },
    { header: 'Milestone', hideOnSmall: true, cell: (r) => (r.milestone ? <span className="text-slate-700">{r.milestone}</span> : <span className="text-slate-300">—</span>) },
    {
      header: 'Checks',
      numeric: true,
      cell: (r) =>
        r.status === 'draft' ? (
          <span className="text-slate-500">
            {r.checkedCount ?? 0}/{r.itemCount ?? 0}
          </span>
        ) : r.failCount ? (
          <span className="font-medium text-red-700">{r.failCount} failed</span>
        ) : (
          <span className="text-slate-500">{r.itemCount} passed</span>
        ),
    },
    { header: 'Result', cell: (r) => <ResultBadge r={r} /> },
    { header: 'Status', cell: (r) => <StatusBadge status={r.status === 'submitted' ? 'submitted' : r.status} /> },
  ];
  const newButton = canInspect && (
    <Button icon={Plus} onClick={() => setStarting(true)}>
      New inspection
    </Button>
  );

  return (
    <div>
      <PageHeader title="Quality" description="Check each stage against its checklist before the next one starts. A failed check holds its billing milestone." actions={newButton} tabs={<QualityTabs />} />
      <QualityFigures focus="inspections" />
      {site && <InspectionPlan key={`plan-${site}`} projectId={site} />}
      {site && (me?.role === 'owner' || me?.role === 'manager') && <PlacesCard key={`places-${site}`} projectId={site} />}
      {site ? <BillingStagesCard key={site} projectId={site} /> : sites.length > 1 && <p className="mb-4 text-sm text-slate-500">Choose a site below to see the stages that need a passed inspection before billing.</p>}
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Inspections"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        onRowClick={(r) => void navigate({ to: '/quality/$id', params: { id: r.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search number, checklist, place or milestone" label="Search inspections" />
            {sites.length > 1 && (
              <Select aria-label="Site" value={projectId} onChange={(e) => setProjectId(e.target.value)} wrapperClassName="sm:w-56">
                <option value="">All sites</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            )}
          </TableToolbar>
        }
        empty={
          q || tab || projectId
            ? { icon: ClipboardPen, title: 'Nothing matches', description: 'Try another tab, site or search.' }
            : { icon: ClipboardPen, title: 'No inspections yet', description: 'Inspect footings, columns, slabs and finishes against their checklists as work reaches each stage.', action: newButton }
        }
        mobileCard={(r) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{r.templateName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {r.location} · {r.projectCode} · {formatDate(r.inspectionDate)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge status={r.status} size="sm" />
              <ResultBadge r={r} />
            </div>
          </div>
        )}
      />
      {starting && <NewInspectionDialog onClose={() => setStarting(false)} />}
    </div>
  );
}

function ResultBadge({ r }: { r: Pick<InspectionRow, 'result' | 'open' | 'resolvedByNo'> }) {
  if (!r.result) return <span className="text-slate-300">—</span>;
  if (r.result === 'pass') return <StatusBadge status="pass" size="sm" />;
  return r.open ? (
    <StatusBadge status="fail" size="sm" />
  ) : (
    <Badge tone="slate" size="sm">
      Failed, cleared by {r.resolvedByNo ?? 're-check'}
    </Badge>
  );
}

const SITE_WIDE = 'site';
interface IssuedOrder { id: string; docNo: string | null; title: string; contractorName: string }

/** Starts an inspection: the checklist's checks are copied and filled in at site. A re-inspection keeps the failed one's checklist and milestone. */
export function NewInspectionDialog({ onClose, reinspect }: { onClose: () => void; reinspect?: InspectionDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const templates = useQuery({ queryKey: ['qa-templates'], queryFn: () => api<TemplateRow[]>('/api/qa-templates'), enabled: !reinspect });
  const [projectId, setProjectId] = useState(reinspect?.projectId ?? '');
  const [templateId, setTemplateId] = useState(reinspect?.templateId ?? '');
  const [date, setDate] = useState(todayIst());
  const [location, setLocation] = useState(reinspect?.location ?? '');
  const [placeId, setPlaceId] = useState<string | null>(reinspect?.placeId ?? null);
  const [milestone, setMilestone] = useState(reinspect?.milestone ?? '');
  const [note, setNote] = useState('');
  // Whose work: a work order id, SITE_WIDE, or '' (not chosen yet).
  const [scope, setScope] = useState('');
  const active = (templates.data ?? []).filter((t) => t.active);
  const orders = useQuery({
    queryKey: ['work-orders', 'issued', projectId],
    queryFn: () => api<IssuedOrder[]>(`/api/work-orders?status=posted&projectId=${projectId}`),
    enabled: !reinspect && !!projectId,
  });
  const chosen = scope && scope !== SITE_WIDE ? scope : '';
  const stages = useQuery({
    queryKey: ['work-orders', chosen, 'stages'],
    queryFn: () => api<{ milestones: Array<{ name: string }> }>(`/api/work-orders/${chosen}`),
    enabled: !!chosen,
  });
  const stageListId = useId();
  // A failed check holds billing, so say whose work it is whenever a billing stage is named.
  const needsScope = !reinspect && !!milestone.trim() && !scope;
  const start = useMutation({
    mutationFn: () =>
      api<InspectionDetail>('/api/qa-inspections', {
        method: 'POST',
        body: { projectId: reinspect?.projectId ?? projectId, templateId: reinspect?.templateId ?? templateId, inspectionDate: date, location: location.trim(), placeId, milestone: reinspect ? reinspect.milestone : milestone.trim() || null, note: note.trim() || null, reinspectionOf: reinspect?.id ?? null,
          ...(!reinspect && chosen ? { workOrderId: chosen } : {}), ...(!reinspect && scope === SITE_WIDE ? { projectWide: true } : {}) },
      }),
    onSuccess: async (r) => {
      qc.setQueryData(docKey('qa_inspection', r.id), r);
      await qc.invalidateQueries({ queryKey: listKey('qa_inspection') });
      void navigate({ to: '/quality/$id', params: { id: r.id } });
    },
  });
  return (
    <Dialog
      title={reinspect ? `Re-inspect ${reinspect.docNo}` : 'New inspection'}
      description={reinspect ? 'Repeat the original checklist after repairs. A signed pass clears this inspection only.' : 'Pick the checklist for the stage of work. Its checks are copied for you to mark at site.'}
      icon={reinspect ? RotateCcw : ClipboardPen}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button loading={start.isPending} disabled={!projectId || !templateId || !location.trim() || needsScope} onClick={() => start.mutate()}>
            Start checklist
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!reinspect && (
          <>
            <Field label="Site">
              <SiteSelect value={projectId} onChange={(id) => { setProjectId(id); setScope(''); setPlaceId(null); }} />
            </Field>
            <Field label="Checklist">
              <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">Choose the checklist</option>
                {active.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({QA_STAGE_LABEL[t.stage]}, {t.itemCount} checks)
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
        {reinspect && (
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
            <p>Same site, checklist and milestone as {reinspect.docNo}.</p>
            <p className="mt-1">The recorded checks, critical flags and hints are reused, even if the checklist was changed or retired.</p>
            <p className="mt-1 font-medium text-slate-900">{reinspect.projectCode} · {reinspect.templateName}</p>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <PlacePicker
            projectId={reinspect?.projectId ?? projectId}
            placeId={placeId}
            location={location}
            onChange={(v) => {
              setPlaceId(v.placeId);
              setLocation(v.location);
            }}
            label="Where"
            placeholder="e.g. Block A, 2nd floor slab"
          />
          <Field label="Date">
            <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        {!reinspect && (
          <Field label="Whose work" hint="If this check fails, only this contractor's bills and stage are held.">
            <Select value={scope} disabled={!projectId} onChange={(e) => setScope(e.target.value)}>
              <option value="">{projectId ? 'Choose the contractor work order' : 'Choose the site first'}</option>
              {(orders.data ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {o.contractorName} · {o.docNo} · {o.title}
                </option>
              ))}
              <option value={SITE_WIDE}>Whole site: every contractor on this stage</option>
            </Select>
          </Field>
        )}
        {reinspect && (reinspect.contractorName || reinspect.projectWide) && (
          <p className="text-sm text-slate-600">Work checked: {reinspect.projectWide ? 'whole site, every contractor on this stage' : `${reinspect.contractorName} · ${reinspect.workOrderNo}`}</p>
        )}
        <Field label="Billing milestone (optional)" hint={reinspect ? 'Retained from the failed inspection' : needsScope ? 'Choose whose work this is above. A failed check holds this stage.' : 'The billing stage this check clears, e.g. Plinth or Slab 2'}>
          <Input value={milestone} readOnly={!!reinspect} maxLength={100} list={chosen ? stageListId : undefined} autoComplete="off" onChange={(e) => setMilestone(e.target.value)} />
        </Field>
        {chosen && (
          <datalist id={stageListId}>
            {(stages.data?.milestones ?? []).map((m) => <option key={m.name} value={m.name} />)}
          </datalist>
        )}
        <Field label="Note (optional)">
          <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorBanner error={start.error ?? templates.error ?? orders.error} />
      </div>
    </Dialog>
  );
}
