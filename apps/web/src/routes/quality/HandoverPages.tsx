import { ACTIONS, can, coverEndsOn, DEFAULT_HANDOVER_CHECKLIST, WARRANTY_CATEGORY_LABEL, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarDays, CalendarRange, FileBadge, PackageOpen, FolderKanban, Handshake, Pencil, Plus, Printer, Save, ShieldCheck, Siren, Trash2, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, Button, buttonClass, Callout, Card, Checkbox, DataTable, DetailList, DocPageSkeleton, Field, formatDate, formatIstDate, IconButton, Input, LoadingState, LogoMark, PageHeader, SearchInput, StatusBadge, TableToolbar, Tabs, Textarea, toast, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { SiteSelect } from '../site/parts';
import { HandoverTabs, QualityFigures } from './parts';
import { NewTicketDialog } from './TicketPages';
import { HandoverPapersCard } from './HandoverPapers';
import { HandoverEndCard } from './HandoverEnd';
import { bookingUnclear, ClientBalanceCard, owedOf } from './HandoverDues';
import { docKey, HANDOVER_PATH, listKey, type ChecklistLine, type HandoverDetail, type HandoverRow } from './types';

type Tab = '' | 'draft' | 'submitted' | 'posted';
const shown = (s: string) => (s === 'posted' ? 'issued' : s);

/** Units handed to their buyers, each with its certificate and defect liability period. */
export function HandoversPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('handover'), queryFn: () => api<HandoverRow[]>('/api/handovers') });
  const canPrepare = !!me && can(me.role, 'handover.manage');
  const today = todayIst();
  const filtered = (list.data ?? []).filter((h) => matches(q, h.docNo, h.unit, h.receivedBy, h.projectCode, h.clientName));
  const rows = filtered.filter((h) => !tab || h.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((h) => h.status === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Being prepared', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting issue', count: count('submitted') },
    { id: 'posted' as Tab, label: 'Handed over', count: count('posted') },
  ];
  const columns: Column<HandoverRow>[] = [
    { header: 'Handover date', cell: (h) => <span className="whitespace-nowrap tabular-nums">{formatDate(h.handoverDate)}</span>, width: '128px' },
    {
      header: 'Unit',
      cell: (h) => (
        <Link to="/handover/$id" params={{ id: h.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
          {h.unit}
        </Link>
      ),
    },
    { header: 'Site', cell: (h) => <span className="whitespace-nowrap text-slate-700">{h.projectCode}</span> },
    { header: 'To', cell: (h) => <span className="text-slate-700">{h.receivedBy}</span> },
    { header: 'Certificate', hideOnSmall: true, cell: (h) => (h.docNo ? <span className="font-medium text-slate-800 tabular-nums">{h.docNo}</span> : <span className="text-slate-300">—</span>) },
    {
      header: 'DLP until',
      cell: (h) =>
        h.status === 'posted' ? (
          <span className={h.dlpEndsOn >= today ? 'whitespace-nowrap text-slate-700' : 'whitespace-nowrap text-slate-400'}>{formatDate(h.dlpEndsOn)}</span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    {
      header: 'Open',
      cell: (h) =>
        h.status === 'posted' ? (
          h.openTickets ? (
            <Badge tone="amber" size="sm">
              {h.openTickets} {h.openTickets === 1 ? 'ticket' : 'tickets'}
            </Badge>
          ) : (
            <span className="text-slate-300">—</span>
          )
        ) : h.openSnags ? (
          <Badge tone="red" size="sm">
            {h.openSnags} {h.openSnags === 1 ? 'snag' : 'snags'}
          </Badge>
        ) : (
          <span className="text-label text-emerald-700">No snags</span>
        ),
    },
    { header: 'Status', cell: (h) => <StatusBadge status={shown(h.status)} /> },
  ];
  const newButton = canPrepare && (
    <Link to="/handover/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New handover
    </Link>
  );
  return (
    <div>
      <PageHeader title="Handover & DLP" description="Hand over a unit once its snags are closed. The defect liability period runs from the handover date." actions={newButton} tabs={<HandoverTabs />} />
      <QualityFigures focus="handover" />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Handovers"
        columns={columns}
        rows={rows}
        rowKey={(h) => h.id}
        loading={list.isPending}
        onRowClick={(h) => void navigate({ to: '/handover/$id', params: { id: h.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search unit, buyer, site or certificate" label="Search handovers" />
          </TableToolbar>
        }
        empty={q || tab ? { icon: Handshake, title: 'Nothing matches', description: 'Try another tab or search.' } : { icon: Handshake, title: 'No handovers yet', description: 'Prepare a handover when a unit is complete and its snags are closed.', action: newButton }}
        mobileCard={(h) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">
                {h.unit} · {h.projectCode}
              </p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {h.receivedBy} · {formatDate(h.handoverDate)}
                {h.status === 'posted' && ` · DLP to ${formatDate(h.dlpEndsOn)}`}
              </p>
            </div>
            <StatusBadge status={shown(h.status)} size="sm" />
          </div>
        )}
      />
    </div>
  );
}

interface Form {
  unit: string;
  handoverDate: string;
  receivedBy: string;
  dlpMonths: string;
  dlpReason: string;
  checklist: ChecklistLine[];
  notes: string;
}

/** Pass 10, 4.1 and 4.2: the months a handover starts with, and where they come from. */
export interface DlpDefault {
  months: number;
  /** Pass 12, 3.11: 'quotation' for a works job's completion note. */
  source: 'agreement' | 'development' | 'setting' | 'quotation';
  agreementNo: string | null;
  minimum: number | null;
}
export const RERA_DLP_NOTE = 'RERA Act section 14(3). CA or lawyer to confirm which units it covers.';

/** Reads the default months for the site and unit typed; fills the months field once per site and unit. */
function useDlpDefault(projectId: string, unit: string, handoverId: string | undefined, fill: ((months: number) => void) | null) {
  const key = unit.trim();
  const q = useQuery({
    queryKey: ['quality', 'dlp-default', projectId, key, handoverId ?? null],
    enabled: !!projectId && !!key,
    queryFn: () => api<DlpDefault>(`/api/handovers/dlp-default?${new URLSearchParams({ projectId, unit: key, ...(handoverId ? { handoverId } : {}) }).toString()}`),
  });
  const filled = useRef<string | null>(null);
  const tag = `${projectId}:${key}`;
  useEffect(() => {
    if (!q.data || !fill || filled.current === tag) return;
    filled.current = tag;
    fill(q.data.months);
  }, [q.data, fill, tag]);
  return q.data ?? null;
}

function dlpHint(d: DlpDefault | null) {
  if (!d) return null;
  if (d.source === 'agreement') return `From agreement ${d.agreementNo ?? ''}`.trim();
  if (d.source === 'quotation') return `From quotation ${d.agreementNo ?? ''}`.trim();
  if (d.source === 'development') return RERA_DLP_NOTE;
  return 'From Settings';
}

function HandoverFields({ f, set, tried, dlp, works = false }: { f: Form; set: (p: Partial<Form>) => void; tried: boolean; dlp: DlpDefault | null; works?: boolean }) {
  const months = Number(f.dlpMonths);
  const quoted = dlp?.source === 'quotation';
  const shorter = !!dlp && (dlp.source === 'agreement' || quoted) && /^\d{1,3}$/.test(f.dlpMonths) && months < dlp.months;
  const belowFloor = !!dlp && dlp.minimum !== null && /^\d{1,3}$/.test(f.dlpMonths) && months < dlp.minimum;
  const setLine = (i: number, p: Partial<ChecklistLine>) => set({ checklist: f.checklist.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  return (
    <>
      <Card title={works ? 'Job and client' : 'Unit and buyer'}>
        <div className="grid gap-4 md:grid-cols-2">
          {/* Pass 12, 3.11: a job's completion note keeps the booking number; no unit or keys. */}
          {!works && (
            <Field label="Unit" hint="Flat, villa or block, as in the snag list" error={tried && !f.unit.trim() ? 'Which unit?' : undefined}>
              <Input value={f.unit} maxLength={60} placeholder="e.g. Flat 302" onChange={(e) => set({ unit: e.target.value })} />
            </Field>
          )}
          <Field label={works ? 'Received by (for the client)' : 'Keys received by'} error={tried && !f.receivedBy.trim() ? (works ? 'Who signs for the client?' : 'Who takes the keys?') : undefined}>
            <Input value={f.receivedBy} maxLength={120} placeholder={works ? 'The client or their representative' : 'The buyer or their representative'} onChange={(e) => set({ receivedBy: e.target.value })} />
          </Field>
          <Field label="Handover date">
            <Input type="date" value={f.handoverDate} onChange={(e) => set({ handoverDate: e.target.value })} />
          </Field>
          <Field
            label="Defect repair period (months)"
            hint={Number.isInteger(months) && months >= 0 && f.handoverDate ? `Covers defects until ${formatDate(coverEndsOn(f.handoverDate, months))}` : undefined}
            error={belowFloor ? `At least ${dlp!.minimum} months for a development unit` : undefined}
          >
            <Input inputMode="numeric" value={f.dlpMonths} onChange={(e) => set({ dlpMonths: e.target.value })} />
          </Field>
          {dlp && (
            <p className={`text-label md:col-span-2 ${dlp.source === 'setting' ? 'text-slate-500' : 'font-medium text-slate-700'}`}>{dlpHint(dlp)}</p>
          )}
          {shorter && (
            <Field label={quoted ? 'Why fewer months than the quotation?' : 'Why fewer months than the agreement?'} className="md:col-span-2" hint={quoted ? `The quotation offers ${dlp!.months} months. 5 to 300 characters.` : `The agreement promises ${dlp!.months} months. 5 to 300 characters.`} error={tried && f.dlpReason.trim().length < 5 ? 'Say why, in at least 5 characters' : undefined}>
              <Textarea rows={2} maxLength={300} value={f.dlpReason} onChange={(e) => set({ dlpReason: e.target.value })} />
            </Field>
          )}
          <Field label="Notes (optional)" className="md:col-span-2">
            <Textarea rows={2} maxLength={1000} value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      </Card>
      <Card
        flush
        title={works ? 'Before handing over' : 'Handed over with the keys'}
        description={works ? 'Tick what is done. Anything not done needs a note (it is printed on the note).' : 'Tick what is given. Anything not given needs a note (it is printed on the certificate).'}
        actions={
          <Button size="sm" variant="secondary" disabled={f.checklist.every((l) => l.handed)} onClick={() => set({ checklist: f.checklist.map((l) => ({ ...l, handed: true })) })}>
            Tick all
          </Button>
        }
      >
        <ul className="divide-y divide-slate-100">
          {f.checklist.map((l, i) => (
            <li key={i} className="grid gap-2 px-4 py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)_auto] md:items-center md:px-5">
              <Checkbox label={l.label} checked={l.handed} onChange={(e) => setLine(i, { handed: e.target.checked })} />
              <Input aria-label={`${l.label} note`} value={l.note ?? ''} maxLength={150} placeholder={l.handed ? 'Note (optional)' : 'Why not? (needed)'} aria-invalid={(tried && !l.handed && !l.note?.trim()) || undefined} onChange={(e) => setLine(i, { note: e.target.value || null })} />
              <IconButton icon={Trash2} size="sm" label={`Remove ${l.label}`} onClick={() => set({ checklist: f.checklist.filter((_, j) => j !== i) })} />
            </li>
          ))}
        </ul>
        <AddLine onAdd={(label) => set({ checklist: [...f.checklist, { label, handed: false, note: null }] })} />
      </Card>
    </>
  );
}

function AddLine({ onAdd }: { onAdd: (label: string) => void }) {
  const [v, setV] = useState('');
  return (
    <form
      className="flex gap-2 border-t border-slate-200 p-3 md:px-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) onAdd(v.trim());
        setV('');
      }}
    >
      <Input aria-label="Add something handed over" value={v} maxLength={150} placeholder="Add an item, e.g. Car parking sticker" onChange={(e) => setV(e.target.value)} />
      <Button type="submit" variant="secondary" icon={Plus} disabled={!v.trim()}>
        Add
      </Button>
    </form>
  );
}

const body = (f: Form) => ({
  unit: f.unit.trim(),
  handoverDate: f.handoverDate,
  receivedBy: f.receivedBy.trim(),
  dlpMonths: Number(f.dlpMonths),
  dlpReason: f.dlpReason.trim() || null,
  checklist: f.checklist.map((l) => ({ label: l.label, handed: l.handed, note: l.note?.trim() || null })),
  notes: f.notes.trim() || null,
});
const formReady = (f: Form) => f.unit.trim() && f.receivedBy.trim() && /^\d{1,3}$/.test(f.dlpMonths) && f.handoverDate;

export function NewHandoverPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const settings = useSettings();
  const [projectId, setProjectId] = useState('');
  const [tried, setTried] = useState(false);
  const [f, setF] = useState<Form | null>(null);
  const form: Form = f ?? { unit: '', handoverDate: todayIst(), receivedBy: '', dlpMonths: settings.data ? String(settings.data.get('dlp.default_months') ?? 12) : '12', dlpReason: '', checklist: DEFAULT_HANDOVER_CHECKLIST.map((label) => ({ label, handed: false, note: null })), notes: '' };
  const formRef = useRef(form);
  formRef.current = form;
  const fill = useCallback((months: number) => setF({ ...formRef.current, dlpMonths: String(months) }), []);
  const dlp = useDlpDefault(projectId, form.unit, undefined, fill);
  const save = useMutation({
    mutationFn: () => api<HandoverDetail>('/api/handovers', { method: 'POST', body: { projectId, ...body(form) } }),
    onSuccess: async (h) => {
      qc.setQueryData(docKey('handover', h.id), h);
      await qc.invalidateQueries({ queryKey: listKey('handover') });
      toast.success('Handover prepared');
      void navigate({ to: '/handover/$id', params: { id: h.id } });
    },
  });
  return (
    <div className="mx-auto max-w-4xl pb-4">
      <PageHeader eyebrow={<BackLink to={HANDOVER_PATH}>Handovers</BackLink>} title="New handover" description="Prepare the certificate. It is issued once every snag of the unit is closed and an owner or manager signs it." />
      <div className="space-y-5">
        <Card>
          <Field label="Site" error={tried && !projectId ? 'Choose the site' : undefined}>
            <SiteSelect value={projectId} onChange={setProjectId} />
          </Field>
        </Card>
        <HandoverFields f={form} set={(p) => setF({ ...form, ...p })} tried={tried} dlp={dlp} />
        <ErrorBanner error={save.error} />
        <div className="flex justify-end">
          <Button
            icon={Save}
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (projectId && formReady(form)) save.mutate();
            }}
          >
            Save handover
          </Button>
        </div>
      </div>
    </div>
  );
}

const STEPS = { submit: 'Sent for issue', approve: 'Certificate issued', reject: 'Sent back', cancel: 'Withdrawn', discard: 'Discarded' };

export function HandoverDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: docKey('handover', id), queryFn: () => api<HandoverDetail>(`/api/handovers/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={HANDOVER_PATH} backLabel="Handovers" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <HandoverView key={q.data.id} h={q.data} />;
}

function HandoverView({ h }: { h: HandoverDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [ticket, setTicket] = useState(false);
  const mine = h.status === 'draft' && h.createdBy === me.id;
  const { buttons, feedback } = useWorkflowActions({
    docType: 'handover',
    doc: h,
    labels: { submit: 'Send for issue', approve: 'Issue certificate' },
    // Pass 9, 4.3: with money due from the client, issuing goes through the Client balance card.
    // Review I-2: so does choosing the booking when the unit matches none.
    only: owedOf(h.clientBalance) > 0 || bookingUnclear(h) ? ACTIONS.filter((a) => a !== 'approve') : undefined,
    dialogs: {
      approve: { title: `Issue the certificate for ${h.unit}?`, description: `It takes an HC number. The ${h.dlpMonths}-month defect liability period runs from ${formatDate(h.handoverDate)} to ${formatDate(h.dlpEndsOn)}.`, label: 'Comment (optional)', confirm: 'Issue', comment: true, required: false },
      cancel: { title: 'Withdraw this handover?', description: 'Only possible while no defect ticket has been logged against it.', label: 'Reason', confirm: 'Withdraw', comment: true },
    },
    onDone: (a) => {
      void qc.invalidateQueries({ queryKey: ['quality'] });
      if (a === 'discard') void navigate({ to: HANDOVER_PATH });
    },
  });
  if (editing) return <EditHandover h={h} onDone={() => setEditing(false)} />;
  const notGiven = h.checklist.filter((c) => !c.handed);
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={HANDOVER_PATH}>Handovers</BackLink>}
        title={`Handover of ${h.unit}`}
        badge={<StatusBadge status={shown(h.status)} />}
        meta={
          <>
            {h.docNo && <span className="font-medium text-slate-700 tabular-nums">{h.docNo}</span>}
            {h.docNo && <span aria-hidden="true">·</span>}
            <span>
              {h.projectCode} {h.projectName}
            </span>
          </>
        }
        actions={
          <>
            {mine && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {h.status === 'posted' && h.dlpActive && can(me.role, 'handover.manage') && (
              <Button variant="secondary" icon={Siren} onClick={() => setTicket(true)}>
                Log defect
              </Button>
            )}
            {/* Pass 12, 3.11: a works job prints its completion note in place of the unit certificate. */}
            {h.kind === 'works' ? (
              <Link to="/handover/$id/works-note" params={{ id: h.id }} className={buttonClass({ variant: h.status === 'posted' && !buttons ? 'primary' : 'secondary' })}>
                <Printer className="size-4" aria-hidden="true" />
                Completion note
              </Link>
            ) : (
              <Link to="/handover/$id/certificate" params={{ id: h.id }} className={buttonClass({ variant: h.status === 'posted' && !buttons ? 'primary' : 'secondary' })}>
                <Printer className="size-4" aria-hidden="true" />
                Certificate
              </Link>
            )}
            {h.status === 'posted' && (
              <Link to="/handover/$id/pack" params={{ id: h.id }} className={buttonClass({ variant: 'secondary' })}>
                <PackageOpen className="size-4" aria-hidden="true" />
                Handover pack
              </Link>
            )}
            {buttons}
          </>
        }
      />
      {feedback && <div className="-mt-2 mb-5">{feedback}</div>}
      {h.status !== 'posted' && h.status !== 'cancelled' && h.snags.pending.length > 0 && (
        <Callout tone="danger" className="mb-5" title={`${h.snags.pending.length} ${h.snags.pending.length === 1 ? 'snag is' : 'snags are'} still open in ${h.unit}`}>
          The certificate can be issued once they are fixed and checked.
          <ul className="mt-2 space-y-1">
            {h.snags.pending.map((s) => (
              <li key={s.id}>
                <Link to="/snags/$id" params={{ id: s.id }} className="font-medium underline">
                  {s.docNo}
                </Link>{' '}
                {s.location}: {s.description} <StatusBadge status={s.status} size="sm" />
              </li>
            ))}
          </ul>
        </Callout>
      )}
      {h.status === 'posted' && (
        <Callout tone={h.dlpActive ? 'info' : 'success'} icon={CalendarRange} className="mb-5" title={h.dlpActive ? `In defect liability until ${formatDate(h.dlpEndsOn)}` : `Defect liability period ended on ${formatDate(h.dlpEndsOn)}`}>
          {h.dlpActive ? 'Defects the buyer reports are logged as DLP tickets and routed to the contractor.' : 'Retention can be released once every ticket is closed.'}
        </Callout>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Site', icon: FolderKanban, value: `${h.projectCode} ${h.projectName}`, sub: h.clientName ?? undefined },
                { label: 'Keys received by', icon: UserRound, value: h.receivedBy },
                { label: 'Handover date', icon: CalendarDays, value: formatDate(h.handoverDate) },
                { label: 'Defect repair period', icon: CalendarRange, value: `${h.dlpMonths} months`, sub: `To ${formatDate(h.dlpEndsOn)}${h.dlpAgreementNo ? ` · as in agreement ${h.dlpAgreementNo}` : h.dlpSource === 'development' ? ' · RERA Act section 14(3)' : ''}` },
                h.dlpReason && { label: 'Fewer months than the agreement', value: <span className="font-normal text-slate-700">{h.dlpReason}</span>, wide: true },
                { label: 'Snags', icon: Handshake, value: `${h.snags.closed} of ${h.snags.total} closed` },
                h.docNo && { label: 'Certificate', icon: FileBadge, value: h.docNo, sub: h.issuedAt ? `Issued ${formatIstDate(h.issuedAt)}` : undefined },
                h.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{h.notes}</span>, wide: true },
              ]}
            />
          </Card>
          <Card flush title="Handed over with the keys" description={notGiven.length ? `${notGiven.length} not given` : 'Everything given'}>
            <ul className="divide-y divide-slate-100">
              {h.checklist.map((c, i) => (
                <li key={i} className="flex items-start justify-between gap-3 px-4 py-2.5 md:px-5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{c.label}</p>
                    {c.note && <p className="text-label text-slate-500">{c.note}</p>}
                  </div>
                  {c.handed ? <Badge tone="green" size="sm">Given</Badge> : <Badge tone="amber" size="sm">Not given</Badge>}
                </li>
              ))}
            </ul>
          </Card>
          {h.status === 'posted' && (
            <Card flush title="Defect tickets" description="Reported by the buyer during the defect liability period.">
              {h.tickets.length === 0 ? (
                <p className="px-4 py-4 text-sm text-slate-500 md:px-5">None reported.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {h.tickets.map((t) => (
                    <li key={t.id} className="flex items-start justify-between gap-3 px-4 py-2.5 md:px-5">
                      <div className="min-w-0">
                        <Link to="/handover/tickets/$id" params={{ id: t.id }} className="text-sm font-medium text-slate-900 hover:text-blue-700 hover:underline">
                          {t.docNo} · {t.description}
                        </Link>
                        <p className="text-label text-slate-500">
                          Reported {formatDate(t.reportedOn)} · fix by {formatDate(t.dueDate)}
                        </p>
                      </div>
                      <StatusBadge status={t.status} size="sm" />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
        <div className="min-w-0 space-y-5">
          <ClientBalanceCard h={h} />
          <HandoverPapersCard h={h} />
          {(h.openHires?.length ?? 0) > 0 && (
            <Card title={`Still on hire: ${h.openHires!.length}`} description="Equipment on this site with no off-hire date. Send it back before the keys.">
              <ul className="space-y-1.5 text-sm">
                {h.openHires!.map((x) => (
                  <li key={x.id}>
                    <span className="font-medium text-slate-900">{x.description}</span>
                    <span className="text-slate-500">
                      {' '}
                      · {x.partyName}
                      {x.expectedOffHire ? ` · due back ${formatDate(x.expectedOffHire)}` : ''}
                      {x.daysOver > 0 ? ` · ${x.daysOver} days late` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Link to="/projects/$id/file" params={{ id: h.projectId }} className="block text-sm font-medium text-blue-700 hover:underline">
            Project file: every record of this site
          </Link>
          <HandoverEndCard h={h} />
          <Card title="Warranties" description="Handed to the buyer with this unit." actions={<Link to="/handover/warranties" className="text-sm font-medium text-blue-700 hover:underline">Register</Link>}>
            {h.warranties.length === 0 ? (
              <p className="text-sm text-slate-500">None on the register for this unit or the project.</p>
            ) : (
              <ul className="space-y-2.5">
                {h.warranties.map((w) => (
                  <li key={w.id} className="flex items-start gap-2.5">
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden="true" />
                    <div className="min-w-0 text-sm">
                      <p className="font-medium text-slate-900">{w.item}</p>
                      <p className="text-label text-slate-500">
                        {WARRANTY_CATEGORY_LABEL[w.category]} · {w.vendorName} · to {formatDate(w.endsOn)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <DocHistory title="History" history={h.history} created={{ at: h.createdAt, by: h.createdByName }} stepLabels={STEPS} statusOf={shown} />
        </div>
      </div>
      {ticket && <NewTicketDialog handover={h} onClose={() => setTicket(false)} />}
    </div>
  );
}

function EditHandover({ h, onDone }: { h: HandoverDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>({ unit: h.unit, handoverDate: h.handoverDate, receivedBy: h.receivedBy, dlpMonths: String(h.dlpMonths), dlpReason: h.dlpReason ?? '', checklist: h.checklist, notes: h.notes ?? '' });
  const [tried, setTried] = useState(false);
  const dlp = useDlpDefault(h.projectId, f.unit, h.id, null);
  const save = useMutation({
    mutationFn: () => api<HandoverDetail>(`/api/handovers/${h.id}`, { method: 'PATCH', body: body(f) }),
    onSuccess: async (saved) => {
      qc.setQueryData(docKey('handover', h.id), saved);
      await qc.invalidateQueries({ queryKey: listKey('handover') });
      toast.success('Handover saved');
      onDone();
    },
  });
  return (
    <div className="mx-auto max-w-4xl pb-4">
      <PageHeader eyebrow={<BackLink to={`${HANDOVER_PATH}/${h.id}`}>{`Handover of ${h.unit}`}</BackLink>} title="Edit handover" />
      <div className="space-y-5">
        <HandoverFields f={f} set={(p) => setF((x) => ({ ...x, ...p }))} tried={tried} dlp={dlp} works={h.kind === 'works'} />
        <ErrorBanner error={save.error} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
          <Button
            icon={Save}
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (formReady(f)) save.mutate();
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A4 handover certificate for the browser's print dialog. A certificate not yet issued prints as a draft. */
export function HandoverCertificatePage({ id }: { id: string }) {
  const qc = useQueryClient();
  const [printing, setPrinting] = useState(false);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const [denied, setDenied] = useState<{ id: string; error: ApiError } | null>(null);
  const denial = denied?.id === id ? denied.error : null;
  const printBusy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const q = useQuery({ queryKey: docKey('handover', id), queryFn: () => api<HandoverDetail>(`/api/handovers/${id}`), enabled: !denial });
  const displayed = useRef(q.data);
  displayed.current = q.data;
  const currentId = useRef(id);
  currentId.current = id;
  if (denial || q.error) return <div className="space-y-4"><BackLink to={HANDOVER_PATH}>Back to handovers</BackLink><ErrorBanner error={denial ?? q.error} /></div>;
  if (!q.data) return <LoadingState />;
  const h = q.data;
  if (h.id !== id) return <Callout tone="danger">The requested certificate could not be loaded.</Callout>;
  const issued = h.status === 'posted' || (h.status === 'cancelled' && !!(h.issuedAt || h.certificateSnapshot));
  const withdrawn = h.status === 'cancelled' && issued;
  const discarded = h.status === 'cancelled' && !issued;
  const captured = issued ? h.certificateSnapshot : null;
  const details = captured ?? h;
  const sameDocument = (a: HandoverDetail, b: HandoverDetail) => a.id === b.id && !!a.updatedAt && a.updatedAt === b.updatedAt && a.status === b.status && a.docNo === b.docNo;
  const print = async () => {
    if (printBusy.current) return;
    printBusy.current = true;
    setPrinting(true);
    setPrintMessage(null);
    try {
      // Cancel a pending cache refresh so it cannot overwrite this explicit read-back.
      await qc.cancelQueries({ queryKey: docKey('handover', id), exact: true });
      const fresh = await api<HandoverDetail>(`/api/handovers/${id}`);
      if (!mounted.current || currentId.current !== id) return;
      if (fresh.id !== id) {
        setPrintMessage(RECOVERY.notChecked('certificate'));
        return;
      }
      const current = displayed.current;
      if (current && !sameDocument(h, current) && !sameDocument(fresh, current)) {
        // Another read already changed this preview; an older reply must not undo it.
        setPrintMessage('The certificate has changed. Review the refreshed preview, then select Print again.');
        return;
      }
      const unchanged = sameDocument(h, fresh) && !!current && sameDocument(h, current);
      // Commit current register values before opening the browser print dialog, too.
      flushSync(() => {
        qc.setQueryData(docKey('handover', id), fresh);
        setPrinting(false);
      });
      if (!unchanged) {
        setPrintMessage('The certificate has changed. Review the refreshed preview, then select Print again.');
        return;
      }
      window.print();
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        // A denied read invalidates this cached certificate even if the user left the page.
        qc.removeQueries({ queryKey: docKey('handover', id), exact: true });
        if (mounted.current && currentId.current === id) setDenied({ id, error });
      } else if (mounted.current && currentId.current === id) setPrintMessage('Could not refresh the certificate. Try Print again.');
    } finally {
      printBusy.current = false;
      if (mounted.current) setPrinting(false);
    }
  };
  const watermark = h.status === 'posted' ? null : withdrawn ? 'WITHDRAWN' : discarded ? 'DISCARDED' : 'DRAFT – not issued';
  const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
  const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-left text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`${HANDOVER_PATH}/${h.id}`}>Back to the handover</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print copies for signatures.</p>
        </div>
        <Button icon={Printer} loading={printing} onClick={() => void print()}>
          Print
        </Button>
      </div>
      {printMessage && <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900 print:hidden">{printMessage}</div>}
      <article
        aria-label="Handover certificate"
        className="relative mx-auto max-w-[210mm] overflow-hidden rounded-sm bg-white px-5 py-6 sm:px-[14mm] sm:py-[12mm] text-[12.5px] leading-snug text-slate-900 [overflow-wrap:anywhere] shadow-pop ring-1 ring-slate-200 print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        {watermark && (
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
            <span className="-rotate-30 text-5xl font-bold whitespace-nowrap text-red-600/15">{watermark}</span>
          </div>
        )}
        <header className="flex flex-col items-start justify-between gap-4 border-b-2 sm:flex-row sm:gap-6 print:flex-row print:gap-6 border-slate-900 pb-4">
          <div className="flex min-w-0 items-start gap-3">
            <LogoMark className="size-11 rounded-lg print:shadow-none" />
            <div>
              <p className="text-xl leading-tight font-bold tracking-tight">{details.company.name}</p>
              {details.company.address && <p className="mt-0.5 whitespace-pre-line text-slate-700">{details.company.address}</p>}
              {details.company.gstin && <p className="mt-1 font-medium">GSTIN: {details.company.gstin}</p>}
            </div>
          </div>
          <div className="min-w-0 sm:text-right print:text-right">
            <h1 className="text-lg font-bold tracking-wide uppercase">Handover certificate</h1>
            <p className="mt-1 tabular-nums">
              No. <span className="font-semibold">{h.docNo ?? '—'}</span>
            </p>
            <p className="tabular-nums">Date: {formatDate(h.handoverDate)}</p>
            <p className="mt-1 font-semibold">Status: {h.status === 'posted' ? 'Issued' : withdrawn ? 'Withdrawn' : discarded ? 'Discarded' : h.status === 'submitted' ? 'Awaiting issue' : 'Draft'}</p>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 print:grid-cols-2 print:gap-6">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Project</p>
            <p className="mt-0.5 font-semibold">
              {details.projectName} ({details.projectCode})
            </p>
            {details.siteAddress && <p className="whitespace-pre-line text-slate-700">{details.siteAddress}</p>}
            <p className="mt-2 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Unit</p>
            <p className="mt-0.5 text-base font-semibold">{h.unit}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Handed over to</p>
            <p className="mt-0.5 font-semibold">{h.receivedBy}</p>
            {details.clientName && details.clientName !== h.receivedBy && <p className="text-slate-700">For {details.clientName}</p>}
            {details.clientAddress && <p className="whitespace-pre-line text-slate-700">{details.clientAddress}</p>}
          </div>
        </section>

        <p className="mt-5">
          {withdrawn ? <>This certificate has been withdrawn. The issued record states that possession of the unit above was handed over on <strong>{formatDate(h.handoverDate)}</strong> with the items recorded below.</> : issued ? <>Possession of the unit above was handed over on <strong>{formatDate(h.handoverDate)}</strong> with the items recorded below.</> : <>Proposed handover on <strong>{formatDate(h.handoverDate)}</strong>. The items below are recorded for handover.</>}
          {captured && captured.closedSnags > 0 && <> {captured.closedSnags} {captured.closedSnags === 1 ? 'snag was' : 'snags were'} closed before issue.</>}
        </p>

        <table className="mt-4 w-full table-fixed border-collapse">
          <thead>
            <tr>
              <th className={`${head} w-10`}>#</th>
              <th className={head}>Handed over</th>
              <th className={`${head} w-20 text-center`}>Given</th>
              <th className={head}>Remarks</th>
            </tr>
          </thead>
          <tbody>
            {h.checklist.map((c, i) => (
              <tr key={i}>
                <td className={`${cell} tabular-nums`}>{i + 1}</td>
                <td className={cell}>{c.label}</td>
                <td className={`${cell} text-center font-semibold`}>{c.handed ? 'Yes' : 'No'}</td>
                <td className={cell}>{c.note ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {details.warranties.length > 0 && (
          <>
            <p className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Warranties passed on</p>
            <table className="mt-1.5 w-full table-fixed border-collapse">
              <thead>
                <tr>
                  <th className={head}>Item</th>
                  <th className={head}>Supplier</th>
                  <th className={head}>Reference</th>
                  <th className={`${head} text-right`}>Valid until</th>
                </tr>
              </thead>
              <tbody>
                {details.warranties.map((w) => (
                  <tr key={w.id}>
                    <td className={cell}>{w.item}</td>
                    <td className={cell}>{w.vendorName}</td>
                    <td className={cell}>{w.reference ?? ''}</td>
                    <td className={`${cell} text-right tabular-nums`}>{formatDate(w.endsOn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        <section className="mt-5 rounded border border-slate-300 p-3 print:border-slate-500">
          <p className="font-semibold">Defect liability period</p>
          <p className="mt-1 font-medium">
            Defect repair period {h.dlpMonths} months{(captured?.dlpAgreementNo ?? h.dlpAgreementNo) ? `, as in agreement ${captured?.dlpAgreementNo ?? h.dlpAgreementNo}` : ''}
          </p>
          <p className="mt-1">
            {details.company.name} will rectify, at no cost to the buyer, any structural or workmanship defect reported in writing within <strong>{h.dlpMonths} months</strong> of handover, that is up to <strong>{formatDate(h.dlpEndsOn)}</strong>. Damage from misuse, alterations or normal wear is not covered.
          </p>
        </section>

        {h.notes && <p className="mt-4 whitespace-pre-line text-slate-700">{h.notes}</p>}

        <footer className="mt-10 grid grid-cols-2 gap-5 sm:mt-14 sm:gap-10 print:mt-14 print:gap-10">
          <div>
            <div className="h-12 border-b border-slate-400" />
            <p className="mt-1.5 font-medium">Received by: {h.receivedBy}</p>
            <p className="text-slate-600">Signature and date</p>
          </div>
          <div className="min-w-0 sm:text-right print:text-right">
            <div className="h-12 border-b border-slate-400" />
            <p className="mt-1.5 font-medium">For {details.company.name}</p>
            <p className="text-slate-600">Authorised signatory</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
