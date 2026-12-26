import { can, SNAG_CATEGORIES, SNAG_CATEGORY_LABEL, type AssigneeType, type Severity, type SnagCategory } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock, CalendarDays, FolderKanban, Home, ListChecks, MapPin, MessageCircle, Pencil, Plus, Tag, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { BackLink, Badge, buttonClass, Button, Card, DataTable, DetailList, Dialog, DocPageSkeleton, Field, formatDate, formatIstDate, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { ContractorSelect, PersonSelect, PhotoPicker, PhotosCard, SiteSelect, useSites } from '../site/parts';
import { FixesCard } from './FixesCard';
import { QualityFigures, SeverityBadge, severityOptions } from './parts';
import { docKey, listKey, SNAGS_PATH, type SnagDetail, type SnagRow } from './types';
import { PlacePicker, usePlaces } from './PlacesCard';
import { whatsappHref } from '../../components/share';

type Tab = 'open' | 'fixed' | 'closed' | '';

/** Snag list: defects found before handover, routed to whoever fixes them, closed on a checked fix. */
export function SnagsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('open');
  const [projectId, setProjectId] = useState('');
  const [severity, setSeverity] = useState<Severity | ''>('');
  const [contractorId, setContractorId] = useState('');
  const [placeId, setPlaceId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('snag'), queryFn: () => api<SnagRow[]>('/api/snags') });
  const sites = useSites().data ?? [];
  // Pass 11, 4.4: snags on one place of the chosen site filter together.
  const placeSite = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const places = usePlaces(placeSite).data ?? [];
  const canLog = !!me && can(me.role, 'snags.manage');
  // Contractors who have snags in the list, for "Send to contractor on WhatsApp" (Pass 8, 4.4).
  const contractors = [...new Map((list.data ?? []).filter((s) => s.assigneeContractorId).map((s) => [s.assigneeContractorId!, s.assigneeName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const filtered = (list.data ?? []).filter(
    (s) => (!projectId || s.projectId === projectId) && (!severity || s.severity === severity) && (!contractorId || s.assigneeContractorId === contractorId) && (!placeId || s.placeId === placeId) && matches(q, s.docNo, s.unit, s.location, s.description, s.assigneeName),
  );
  const shareSite = projectId || (sites.length === 1 ? sites[0]!.id : '');
  const rows = filtered.filter((s) => !tab || s.status === tab).sort((a, b) => (tab === 'open' ? Number(b.overdue) - Number(a.overdue) || rank(b.severity) - rank(a.severity) : 0));
  const count = (t: Tab) => (list.data ? filtered.filter((s) => s.status === t).length : undefined);
  const tabs = [
    { id: 'open' as Tab, label: 'Open', count: count('open') },
    { id: 'fixed' as Tab, label: 'Fixed, to check', count: count('fixed') },
    { id: 'closed' as Tab, label: 'Closed', count: count('closed') },
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
  ];
  const columns: Column<SnagRow>[] = [
    {
      header: 'Snag',
      cell: (s) => (
        <Link to="/snags/$id" params={{ id: s.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {s.docNo}
        </Link>
      ),
    },
    {
      header: 'Where',
      cell: (s) => (
        <span className="block min-w-0">
          <span className="block font-medium text-slate-800">{s.unit}</span>
          <span className="block truncate text-label text-slate-500">
            {s.location} · {s.projectCode}
          </span>
        </span>
      ),
    },
    { header: 'Defect', cell: (s) => <span className="line-clamp-2 max-w-[24rem] text-slate-700">{s.description}</span> },
    { header: 'Severity', cell: (s) => <SeverityBadge severity={s.severity} /> },
    { header: 'Fixed by', hideOnSmall: true, cell: (s) => <span className="text-slate-700">{s.assigneeName}</span> },
    {
      header: 'Due',
      cell: (s) =>
        s.dueDate ? (
          <span className={s.overdue ? 'font-medium whitespace-nowrap text-red-700' : 'whitespace-nowrap text-slate-600'}>
            {formatDate(s.dueDate)}
            {s.overdue && <span className="sr-only"> (overdue)</span>}
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
  ];
  const newButton = canLog && (
    <Link to="/snags/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      Log snag
    </Link>
  );
  return (
    <div>
      <PageHeader title="Snags" description="Defects found before handover. A unit is handed over only once every snag in it is closed." actions={newButton} />
      <QualityFigures focus="snags" />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      {contractorId && (
        <SendToContractor
          projectId={shareSite}
          contractorId={contractorId}
          name={contractors.find(([id]) => id === contractorId)?.[1] ?? 'the contractor'}
          open={filtered.filter((s) => s.status === 'open' && (!shareSite || s.projectId === shareSite))}
          canSend={canLog}
        />
      )}
      <DataTable
        label="Snags"
        columns={columns}
        rows={rows}
        rowKey={(s) => s.id}
        loading={list.isPending}
        onRowClick={(s) => void navigate({ to: '/snags/$id', params: { id: s.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search unit, room, defect or person" label="Search snags" />
            {sites.length > 1 && (
              <Select aria-label="Site" value={projectId} onChange={(e) => { setProjectId(e.target.value); setPlaceId(''); }} wrapperClassName="sm:w-52">
                <option value="">All sites</option>
                {sites.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            )}
            {places.length > 0 && (
              <Select aria-label="Place" value={placeId} onChange={(e) => setPlaceId(e.target.value)} wrapperClassName="sm:w-52">
                <option value="">Any place</option>
                {places.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
            {contractors.length > 0 && (
              <Select aria-label="Contractor" value={contractorId} onChange={(e) => setContractorId(e.target.value)} wrapperClassName="sm:w-52">
                <option value="">Any contractor</option>
                {contractors.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            )}
            <Select aria-label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value as Severity | '')} wrapperClassName="sm:w-40">
              <option value="">Any severity</option>
              {severityOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          q || projectId || severity || tab !== 'open'
            ? { icon: ListChecks, title: 'Nothing matches', description: 'Try another tab or filter.' }
            : { icon: ListChecks, title: 'No open snags', description: 'Walk each unit before handover and log what needs fixing, with a photo.', action: newButton }
        }
        mobileCard={(s) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="line-clamp-2 text-[15px] font-medium text-slate-900">{s.description}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {s.unit} · {s.location} · {s.assigneeName}
              </p>
              {s.overdue && <p className="mt-0.5 text-label font-medium text-red-700">Past due {formatDate(s.dueDate!)}</p>}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <SeverityBadge severity={s.severity} />
              {s.status !== 'open' && <StatusBadge status={s.status} size="sm" />}
            </div>
          </div>
        )}
      />
    </div>
  );
}

/**
 * Pass 8, 4.4 (research QA2): a contractor's open snags on one site, sent as one WhatsApp text to
 * their number. Pressing the button records "Sent on WhatsApp {date} by {name}" on those snags;
 * that is when it was sent, not when it was read.
 */
function SendToContractor({ projectId, contractorId, name, open, canSend }: { projectId: string; contractorId: string; name: string; open: SnagRow[]; canSend: boolean }) {
  const qc = useQueryClient();
  // Pass 13, 1.7: the contractor's language, or the other one for this message only.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const send = useMutation({
    mutationFn: async () => {
      const share = await api<{ text: string; phone: string | null; count: number }>(`/api/snags/share-text?projectId=${projectId}&contractorId=${contractorId}${langParam(lang, true)}`);
      window.open(whatsappHref(share.phone, share.text), '_blank', 'noopener');
      await api('/api/snags/notified', { method: 'POST', body: { projectId, contractorId } });
    },
    onSuccess: () => {
      setLang(undefined);
      return qc.invalidateQueries({ queryKey: listKey('snag') });
    },
  });
  const last = open.reduce<SnagRow | null>((m, s) => (s.notifiedAt && (!m || s.notifiedAt > m.notifiedAt!) ? s : m), null);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-card">
      <div className="min-w-0 flex-1 text-sm">
        {!projectId ? (
          <p className="text-slate-600">Choose a site to send {name} their snags there.</p>
        ) : open.length === 0 ? (
          <p className="text-slate-600">{name} has no open snags here.</p>
        ) : (
          <p className="text-slate-700">
            <span className="font-medium text-slate-900">{open.length}</span> open {open.length === 1 ? 'snag' : 'snags'} for {name}.
            {last?.notifiedAt && <span className="ml-1 text-slate-500">Sent on WhatsApp {formatIstDate(last.notifiedAt)} by {last.notifiedByName ?? 'someone'}.</span>}
          </p>
        )}
        <ErrorBanner error={send.error} />
      </div>
      {canSend && projectId && open.length > 0 && <ShareLangSwitch value={lang} onChange={setLang} own />}
      {canSend && projectId && open.length > 0 && (
        <Button icon={MessageCircle} loading={send.isPending} aria-label={`Send ${name} their ${open.length} ${open.length === 1 ? 'snag' : 'snags'} on WhatsApp`} onClick={() => send.mutate()}>
          Send on WhatsApp
        </Button>
      )}
    </div>
  );
}

const rank = (s: Severity) => ({ minor: 0, major: 1, critical: 2 })[s];

interface SnagFields {
  unit: string;
  location: string;
  /** Pass 11, 4.4: a place from the site's list, or null for Other. */
  placeId: string | null;
  description: string;
  category: SnagCategory;
  severity: Severity;
  assigneeType: AssigneeType;
  assigneeUserId: string;
  assigneeContractorId: string;
  dueDate: string;
}

function SnagFieldset({ projectId, v, set, tried }: { projectId: string; v: SnagFields; set: (p: Partial<SnagFields>) => void; tried: boolean }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Unit" hint="Flat, villa or block" error={tried && !v.unit.trim() ? 'Which unit?' : undefined}>
        <Input value={v.unit} maxLength={60} placeholder="e.g. Flat 302" onChange={(e) => set({ unit: e.target.value })} />
      </Field>
      <PlacePicker
        projectId={projectId}
        placeId={v.placeId}
        location={v.location}
        onChange={set}
        label="Room or area"
        placeholder="e.g. Master bathroom"
        error={tried && !v.location.trim() ? 'Where in the unit?' : undefined}
      />
      <Field label="What is wrong" className="md:col-span-2" error={tried && !v.description.trim() ? 'Describe the defect' : undefined}>
        <Textarea rows={3} maxLength={500} value={v.description} placeholder="e.g. Hairline crack along the window sill; tile hollow near the drain" onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <Field label="Trade">
        <Select value={v.category} onChange={(e) => set({ category: e.target.value as SnagCategory })}>
          {SNAG_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {SNAG_CATEGORY_LABEL[c]}
            </option>
          ))}
        </Select>
      </Field>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-slate-700">Severity</legend>
        <div className="grid grid-cols-3 gap-1.5">
          {severityOptions.map((o) => (
            <label key={o.value} className="flex h-11 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-700 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/20 md:h-10">
              <input type="radio" name="severity" className="sr-only" value={o.value} checked={v.severity === o.value} onChange={() => set({ severity: o.value })} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Fixed by">
        <Select value={v.assigneeType} onChange={(e) => set({ assigneeType: e.target.value as AssigneeType })}>
          <option value="contractor">A contractor</option>
          <option value="user">Our staff</option>
        </Select>
      </Field>
      <Field label={v.assigneeType === 'user' ? 'Person' : 'Contractor'} error={tried && (v.assigneeType === 'user' ? !v.assigneeUserId : !v.assigneeContractorId) ? 'Choose who fixes it' : undefined}>
        {v.assigneeType === 'user' ? (
          <PersonSelect projectId={projectId} value={v.assigneeUserId} onChange={(id) => set({ assigneeUserId: id })} />
        ) : (
          <ContractorSelect value={v.assigneeContractorId} onChange={(id) => set({ assigneeContractorId: id })} placeholder="Choose the contractor" />
        )}
      </Field>
      <Field label="Fix by (optional)">
        <Input type="date" value={v.dueDate} min={todayIst()} onChange={(e) => set({ dueDate: e.target.value })} />
      </Field>
    </div>
  );
}

const fieldsReady = (v: SnagFields) => v.unit.trim() && v.location.trim() && v.description.trim() && (v.assigneeType === 'user' ? v.assigneeUserId : v.assigneeContractorId);
const fieldsBody = (v: SnagFields) => ({
  unit: v.unit.trim(),
  location: v.location.trim(),
  placeId: v.placeId,
  description: v.description.trim(),
  category: v.category,
  severity: v.severity,
  assigneeType: v.assigneeType,
  assigneeUserId: v.assigneeType === 'user' ? v.assigneeUserId : null,
  assigneeContractorId: v.assigneeType === 'contractor' ? v.assigneeContractorId : null,
  dueDate: v.dueDate || null,
});

/** Log a snag at site with its before-photo. */
export function NewSnagPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [projectId, setProjectId] = useState('');
  const [v, setV] = useState<SnagFields>({ unit: '', location: '', placeId: null, description: '', category: 'civil', severity: 'minor', assigneeType: 'contractor', assigneeUserId: '', assigneeContractorId: '', dueDate: '' });
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      const s = await api<SnagDetail>('/api/snags', { method: 'POST', body: { projectId, ...fieldsBody(v) } });
      for (const p of photos) await uploadAttachment('snag', s.id, p);
      return s;
    },
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: listKey('snag') });
      toast.success(`Snag ${s.docNo} logged`);
      void navigate({ to: '/snags/$id', params: { id: s.id } });
    },
  });
  return (
    <div className="mx-auto max-w-3xl pb-4">
      <PageHeader eyebrow={<BackLink to={SNAGS_PATH}>Snags</BackLink>} title="Log a snag" description="One defect per snag, with a photo of it as found." />
      <div className="space-y-5">
        <Card>
          <div className="space-y-4">
            <Field label="Site" error={tried && !projectId ? 'Choose the site' : undefined}>
              <SiteSelect value={projectId} onChange={setProjectId} />
            </Field>
            <SnagFieldset projectId={projectId} v={v} set={(p) => setV((x) => ({ ...x, ...p }))} tried={tried} />
          </div>
        </Card>
        <Card title="Photo of the defect">
          <PhotoPicker files={photos} onChange={setPhotos} required invalid={tried && photos.length === 0} />
        </Card>
        <ErrorBanner error={save.error} />
        <div className="flex justify-end">
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (projectId && fieldsReady(v) && photos.length) save.mutate();
            }}
          >
            Log snag
          </Button>
        </div>
      </div>
    </div>
  );
}

export function SnagDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('snag', id), queryFn: () => api<SnagDetail>(`/api/snags/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={SNAGS_PATH} backLabel="Snags" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <SnagView s={q.data} />;
}

function SnagView({ s }: { s: SnagDetail }) {
  const me = useMe().data!;
  const [editing, setEditing] = useState(false);
  const mayEdit = can(me.role, 'snags.manage') && s.status !== 'closed';
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={SNAGS_PATH}>Snags</BackLink>}
        title={`${s.unit}: ${s.location}`}
        badge={<StatusBadge status={s.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700 tabular-nums">{s.docNo}</span>
            <span aria-hidden="true">·</span>
            <SeverityBadge severity={s.severity} />
            <span aria-hidden="true">·</span>
            <span>{SNAG_CATEGORY_LABEL[s.category]}</span>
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
            <p className="text-[15px] whitespace-pre-wrap text-slate-900">{s.description}</p>
            {s.overdue && (
              <Badge tone="red" className="mt-3">
                Past due since {formatDate(s.dueDate!)}
              </Badge>
            )}
          </Card>
          <Card flush>
            <DetailList
              items={[
                { label: 'Site', icon: FolderKanban, value: `${s.projectCode} ${s.projectName}` },
                { label: 'Unit', icon: Home, value: s.unit },
                { label: 'Room or area', icon: MapPin, value: s.location },
                { label: 'Trade', icon: Tag, value: SNAG_CATEGORY_LABEL[s.category] },
                { label: 'Fixed by', icon: UserRound, value: s.assigneeName, sub: s.assigneeType === 'contractor' ? 'Contractor' : 'Staff' },
                { label: 'Fix by', icon: CalendarClock, value: s.dueDate ? formatDate(s.dueDate) : <span className="text-slate-400">No date</span> },
                { label: 'Logged', icon: CalendarDays, value: formatIstDate(s.createdAt), sub: s.createdByName ?? undefined },
                s.closedAt && { label: 'Closed', icon: CalendarDays, value: formatIstDate(s.closedAt) },
              ]}
            />
          </Card>
          <PhotosCard docType="snag" docId={s.id} files={s.attachments} canAdd={mayEdit} inputId={`snag-${s.id}`} queryKey={docKey('snag', s.id)} title="Before photos" />
        </div>
        <FixesCard subject="snag" subjectId={s.id} projectId={s.projectId} status={s.status} fixes={s.fixes} />
      </div>
      {editing && <EditSnagDialog s={s} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditSnagDialog({ s, onClose }: { s: SnagDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState<SnagFields>({
    unit: s.unit,
    location: s.location,
    placeId: s.placeId ?? null,
    description: s.description,
    category: s.category,
    severity: s.severity,
    assigneeType: s.assigneeType,
    assigneeUserId: s.assigneeUserId ?? '',
    assigneeContractorId: s.assigneeContractorId ?? '',
    dueDate: s.dueDate ?? '',
  });
  const save = useMutation({
    mutationFn: () => api<SnagDetail>(`/api/snags/${s.id}`, { method: 'PATCH', body: fieldsBody(v) }),
    onSuccess: async (saved) => {
      qc.setQueryData(docKey('snag', s.id), saved);
      await qc.invalidateQueries({ queryKey: listKey('snag') });
      toast.success('Snag updated');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Edit ${s.docNo}`}
      icon={Pencil}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button loading={save.isPending} disabled={!fieldsReady(v)} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <SnagFieldset projectId={s.projectId} v={v} set={(p) => setV((x) => ({ ...x, ...p }))} tried />
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}
