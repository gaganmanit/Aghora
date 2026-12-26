import { can, SNAG_CATEGORIES, SNAG_CATEGORY_LABEL, type Severity, type SnagCategory } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock, CalendarDays, FolderKanban, HardHat, Home, Pencil, Phone, Plus, Siren, Tag, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, Card, DataTable, DetailList, Dialog, DocPageSkeleton, Field, formatDate, formatIstDate, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { ContractorSelect, PhotoPicker, PhotosCard } from '../site/parts';
import { FixesCard } from './FixesCard';
import { HandoverTabs, QualityFigures, SeverityBadge, severityOptions } from './parts';
import { docKey, HANDOVER_PATH, listKey, type HandoverRow, type TicketDetail, type TicketRow } from './types';

const LIST = `${HANDOVER_PATH}/tickets`;
type Tab = 'open' | 'fixed' | 'closed' | '';

/** Defects the buyer reports after handover, routed to the contractor and tracked against the fix-by date. */
export function TicketsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('open');
  const [q, setQ] = useState('');
  const [logging, setLogging] = useState(false);
  const list = useQuery({ queryKey: listKey('dlp_ticket'), queryFn: () => api<TicketRow[]>('/api/dlp-tickets') });
  const canLog = !!me && can(me.role, 'handover.manage');
  const filtered = (list.data ?? []).filter((t) => matches(q, t.docNo, t.unit, t.description, t.reportedBy, t.contractorName, t.projectCode));
  const rows = filtered.filter((t) => !tab || t.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((x) => x.status === t).length : undefined);
  const tabs = [
    { id: 'open' as Tab, label: 'Open', count: count('open') },
    { id: 'fixed' as Tab, label: 'Fixed, to check', count: count('fixed') },
    { id: 'closed' as Tab, label: 'Closed', count: count('closed') },
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
  ];
  const columns: Column<TicketRow>[] = [
    { header: 'Reported', cell: (t) => <span className="whitespace-nowrap tabular-nums">{formatDate(t.reportedOn)}</span>, width: '112px' },
    {
      header: 'Ticket',
      cell: (t) => (
        <Link to="/handover/tickets/$id" params={{ id: t.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {t.docNo}
        </Link>
      ),
    },
    {
      header: 'Unit',
      cell: (t) => (
        <span className="block">
          <span className="block font-medium text-slate-800">{t.unit}</span>
          <span className="block text-label text-slate-500">{t.projectCode}</span>
        </span>
      ),
    },
    { header: 'Defect', cell: (t) => <span className="line-clamp-2 max-w-[22rem] text-slate-700">{t.description}</span> },
    { header: 'Severity', hideOnSmall: true, cell: (t) => <SeverityBadge severity={t.severity} /> },
    { header: 'Contractor', hideOnSmall: true, cell: (t) => (t.contractorName ? <span className="text-slate-700">{t.contractorName}</span> : <span className="text-slate-400">Our team</span>) },
    { header: 'Fix by', cell: (t) => <span className={t.overdue ? 'font-medium whitespace-nowrap text-red-700' : 'whitespace-nowrap text-slate-600'}>{t.dueDate ? formatDate(t.dueDate) : '—'}</span> },
    { header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
  ];
  const newButton = canLog && (
    <Button icon={Plus} onClick={() => setLogging(true)}>
      Log defect
    </Button>
  );
  return (
    <div>
      <PageHeader title="Handover & DLP" description="Defects reported by buyers during the defect liability period. An open ticket holds the contractor’s retention." actions={newButton} tabs={<HandoverTabs />} />
      <QualityFigures focus="handover" />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="DLP tickets"
        columns={columns}
        rows={rows}
        rowKey={(t) => t.id}
        loading={list.isPending}
        onRowClick={(t) => void navigate({ to: '/handover/tickets/$id', params: { id: t.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search ticket, unit, defect, buyer or contractor" label="Search tickets" />
          </TableToolbar>
        }
        empty={q || tab !== 'open' ? { icon: Siren, title: 'Nothing matches', description: 'Try another tab or search.' } : { icon: Siren, title: 'No open tickets', description: 'When a buyer reports a defect, log it here and route it to the contractor.', action: newButton }}
        mobileCard={(t) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="line-clamp-2 text-[15px] font-medium text-slate-900">{t.description}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {t.docNo} · {t.unit} · {t.contractorName ?? 'Our team'}
              </p>
              {t.overdue && <p className="mt-0.5 text-label font-medium text-red-700">Past due {formatDate(t.dueDate!)}</p>}
            </div>
            <StatusBadge status={t.status} size="sm" />
          </div>
        )}
      />
      {logging && <NewTicketDialog onClose={() => setLogging(false)} />}
    </div>
  );
}

/** Log a buyer's defect against a handed-over unit; the fix-by date defaults from the settings' SLA. */
export function NewTicketDialog({ handover, onClose }: { handover?: Pick<HandoverRow, 'id' | 'projectId' | 'unit' | 'projectCode' | 'receivedBy'>; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const handovers = useQuery({ queryKey: listKey('handover', { status: 'posted' }), queryFn: () => api<HandoverRow[]>('/api/handovers?status=posted'), enabled: !handover });
  const inDlp = (handovers.data ?? []).filter((h) => h.dlpEndsOn >= todayIst());
  const [handoverId, setHandoverId] = useState(handover?.id ?? '');
  const chosen = handover ?? inDlp.find((h) => h.id === handoverId);
  const [reportedOn, setReportedOn] = useState(todayIst());
  const [reportedBy, setReportedBy] = useState(handover?.receivedBy ?? '');
  const [contact, setContact] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<SnagCategory>('plumbing');
  const [severity, setSeverity] = useState<Severity>('major');
  const [contractorId, setContractorId] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const ok = chosen && reportedBy.trim() && description.trim();
  const save = useMutation({
    mutationFn: async () => {
      const t = await api<TicketDetail>('/api/dlp-tickets', {
        method: 'POST',
        body: { projectId: chosen!.projectId, handoverId: chosen!.id, reportedOn, reportedBy: reportedBy.trim(), contact: contact.trim() || null, description: description.trim(), category, severity, contractorId: contractorId || null },
      });
      for (const p of photos) await uploadAttachment('dlp_ticket', t.id, p);
      return t;
    },
    onSuccess: async (t) => {
      await Promise.all([qc.invalidateQueries({ queryKey: listKey('dlp_ticket') }), qc.invalidateQueries({ queryKey: ['doc', 'handover'] }), qc.invalidateQueries({ queryKey: ['quality'] })]);
      toast.success(`Ticket ${t.docNo} logged: fix by ${formatDate(t.dueDate!)}`);
      void navigate({ to: '/handover/tickets/$id', params: { id: t.id } });
    },
  });
  return (
    <Dialog
      title={handover ? `Log a defect in ${handover.unit}` : 'Log a defect'}
      description="Reported by the buyer during the defect liability period."
      icon={Siren}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (ok) save.mutate();
            }}
          >
            Log ticket
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        {!handover && (
          <Field label="Unit" className="md:col-span-2" error={tried && !chosen ? 'Choose the unit' : undefined}>
            <Select
              value={handoverId}
              onChange={(e) => {
                setHandoverId(e.target.value);
                const h = inDlp.find((x) => x.id === e.target.value);
                if (h && !reportedBy) setReportedBy(h.receivedBy);
              }}
            >
              <option value="">{inDlp.length ? 'Choose a handed-over unit' : 'No unit is in its defect liability period'}</option>
              {inDlp.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.projectCode} · {h.unit} ({h.receivedBy}, DLP to {formatDate(h.dlpEndsOn)})
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Reported by" error={tried && !reportedBy.trim() ? 'Who reported it?' : undefined}>
          <Input value={reportedBy} maxLength={120} onChange={(e) => setReportedBy(e.target.value)} />
        </Field>
        <Field label="Phone (optional)">
          <Input type="tel" inputMode="tel" value={contact} maxLength={60} onChange={(e) => setContact(e.target.value)} />
        </Field>
        <Field label="What is wrong" className="md:col-span-2" error={tried && !description.trim() ? 'Describe the defect' : undefined}>
          <Textarea rows={3} maxLength={500} value={description} placeholder="e.g. Seepage on the bedroom wall behind the bathroom" onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Trade">
          <Select value={category} onChange={(e) => setCategory(e.target.value as SnagCategory)}>
            {SNAG_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {SNAG_CATEGORY_LABEL[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Severity">
          <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {severityOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reported on">
          <Input type="date" value={reportedOn} max={todayIst()} onChange={(e) => setReportedOn(e.target.value)} />
        </Field>
        <Field label="Route to contractor" hint="Their retention is held until it is closed">
          <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Our own team" />
        </Field>
        <div className="md:col-span-2">
          <PhotoPicker files={photos} onChange={setPhotos} hint="The buyer's photo or one taken on the visit (optional)" />
        </div>
        <div className="md:col-span-2">
          <ErrorBanner error={save.error ?? handovers.error} />
        </div>
      </div>
    </Dialog>
  );
}

export function TicketDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('dlp_ticket', id), queryFn: () => api<TicketDetail>(`/api/dlp-tickets/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={LIST} backLabel="DLP tickets" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <TicketView t={q.data} />;
}

function TicketView({ t }: { t: TicketDetail }) {
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const mayEdit = can(me.role, 'handover.manage') && t.status !== 'closed';
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={LIST}>DLP tickets</BackLink>}
        title={`${t.unit}: ${SNAG_CATEGORY_LABEL[t.category]}`}
        badge={<StatusBadge status={t.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700 tabular-nums">{t.docNo}</span>
            <span aria-hidden="true">·</span>
            <SeverityBadge severity={t.severity} />
            <span aria-hidden="true">·</span>
            <span>{t.projectCode}</span>
          </>
        }
        actions={
          mayEdit && (
            <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card>
            <p className="text-[15px] whitespace-pre-wrap text-slate-900">{t.description}</p>
            {t.overdue && (
              <Badge tone="red" className="mt-3">
                Past the fix-by date of {formatDate(t.dueDate!)}
              </Badge>
            )}
          </Card>
          <Card flush>
            <DetailList
              items={[
                { label: 'Unit', icon: Home, value: <Link to="/handover/$id" params={{ id: t.handoverId }} className="text-blue-700 hover:underline">{t.unit}</Link>, sub: `${t.handoverNo ?? ''} · DLP to ${formatDate(t.dlpEndsOn)}` },
                { label: 'Site', icon: FolderKanban, value: `${t.projectCode} ${t.projectName}` },
                { label: 'Reported by', icon: UserRound, value: t.reportedBy, sub: formatDate(t.reportedOn) },
                t.contact && { label: 'Phone', icon: Phone, value: <a href={`tel:${t.contact}`} className="text-blue-700 hover:underline">{t.contact}</a> },
                { label: 'Routed to', icon: HardHat, value: t.contractorName ?? 'Our own team' },
                { label: 'Trade', icon: Tag, value: SNAG_CATEGORY_LABEL[t.category] },
                { label: 'Fix by', icon: CalendarClock, value: t.dueDate ? formatDate(t.dueDate) : '—' },
                t.closedAt && { label: 'Closed', icon: CalendarDays, value: formatIstDate(t.closedAt) },
              ]}
            />
          </Card>
          <PhotosCard docType="dlp_ticket" docId={t.id} files={t.attachments} canAdd={mayEdit} inputId={`dt-${t.id}`} queryKey={docKey('dlp_ticket', t.id)} title="Photos as reported" />
        </div>
        <FixesCard subject="dlp_ticket" subjectId={t.id} projectId={t.projectId} status={t.status} fixes={t.fixes} />
      </div>
      {editing && <EditTicketDialog t={t} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditTicketDialog({ t, onClose }: { t: TicketDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [description, setDescription] = useState(t.description);
  const [severity, setSeverity] = useState<Severity>(t.severity);
  const [contractorId, setContractorId] = useState(t.contractorId ?? '');
  const [dueDate, setDueDate] = useState(t.dueDate ?? '');
  const save = useMutation({
    mutationFn: () => api<TicketDetail>(`/api/dlp-tickets/${t.id}`, { method: 'PATCH', body: { description: description.trim(), severity, contractorId: contractorId || null, ...(dueDate ? { dueDate } : {}) } }),
    onSuccess: async (saved) => {
      qc.setQueryData(docKey('dlp_ticket', t.id), saved);
      await qc.invalidateQueries({ queryKey: listKey('dlp_ticket') });
      toast.success('Ticket updated');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Edit ${t.docNo}`}
      icon={Pencil}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button loading={save.isPending} disabled={!description.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="What is wrong">
          <Textarea rows={3} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Severity">
            <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
              {severityOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Fix by">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Routed to">
          <ContractorSelect value={contractorId} onChange={setContractorId} placeholder="Our own team" />
        </Field>
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}
