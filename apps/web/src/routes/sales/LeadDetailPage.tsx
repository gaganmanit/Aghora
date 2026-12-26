import { can, LEAD_SOURCE_LABEL, LEAD_STAGE_LABEL, OPEN_LEAD_STAGES, TIER_LABEL, QUOTE_TIERS, type ActivityKind, type LeadStage, type LostReason, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRightLeft,
  BellRing,
  Building2,
  CalendarClock,
  CalendarPlus,
  ChevronDown,
  CircleX,
  FileText,
  Handshake,
  Home,
  IndianRupee,
  Mail,
  MapPin,
  MessageCircle,
  MessagesSquare,
  NotebookPen,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Ruler,
  Send,
  Users,
  UserRound,
  Footprints,
  Flag,
  Receipt,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { LeadWhatsApp } from './LeadWhatsApp';
import { AddPhotosAfterVisit, LeadPhotos } from './LeadPhotos';
import { api, ApiError } from '../../api';
import { ME_KEY, useMe, type SessionUser } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Badge,
  Button,
  buttonClass,
  Callout,
  Card,
  cn,
  DetailList,
  Dialog,
  DocPageSkeleton,
  DropdownMenu,
  EmptyState,
  Field,
  formatDate,
  formatIstDate,
  formatRupees,
  Input,
  PageHeader,
  Select,
  Textarea,
  toast,
  type MenuItem,
} from '../../components/ui';
import { formatIstDateTime, todayIst } from '../../workflow';
import { ConvertDrawer } from './ConvertDrawer';
import { DoneDialog } from './FollowUpsPage';
import { LeadForm } from './LeadForm';
import { lostChoice, LostReasonPicker, type LostChoice } from './LostReasons';
import { BookingStageBadge, LeadStageBadge, QuoteStatusBadge, StageStepper, TierChip, usePeople } from './parts';
import { bookingBlockReason, compactINR, LEADS_KEY, LEADS_PATH, leadKey, quoteKey, SALES_ROOT, sqft, type FollowUp, type LeadDetail, type QuoteDetail } from './types';

const ACTIVITY: Record<ActivityKind, { icon: LucideIcon; tone: string; label: string }> = {
  note: { icon: NotebookPen, tone: 'bg-slate-100 text-slate-600 ring-slate-200', label: 'Note' },
  call: { icon: PhoneCall, tone: 'bg-blue-50 text-blue-600 ring-blue-200', label: 'Call' },
  whatsapp: { icon: MessageCircle, tone: 'bg-emerald-50 text-emerald-600 ring-emerald-200', label: 'WhatsApp' },
  meeting: { icon: Users, tone: 'bg-violet-50 text-violet-600 ring-violet-200', label: 'Meeting' },
  site_visit: { icon: Footprints, tone: 'bg-amber-50 text-amber-700 ring-amber-200', label: 'Site visit' },
  email: { icon: Mail, tone: 'bg-sky-50 text-sky-600 ring-sky-200', label: 'Email' },
  stage: { icon: Flag, tone: 'bg-slate-100 text-slate-600 ring-slate-200', label: 'Stage' },
  quote: { icon: FileText, tone: 'bg-amber-50 text-amber-700 ring-amber-200', label: 'Quotation' },
  follow_up: { icon: BellRing, tone: 'bg-slate-100 text-slate-600 ring-slate-200', label: 'Follow-up' },
  booking: { icon: Handshake, tone: 'bg-emerald-50 text-emerald-600 ring-emerald-200', label: 'Booking' },
};
const LOGGABLE: ActivityKind[] = ['call', 'whatsapp', 'meeting', 'site_visit', 'email', 'note'];

export function LeadDetailPage({ id }: { id: string }) {
  return <LeadAccess key={id} id={id} />;
}

const deniedLead = (error: unknown): error is ApiError => error instanceof ApiError &&
  ([401, 403, 404].includes(error.status) || error.code === 'LEAD_OPERATOR_CHANGED');

function LeadAccess({ id }: { id: string }) {
  const qc = useQueryClient();
  const session = useMe();
  const me = session.data;
  const [operator, setOperator] = useState(me?.id);
  const [denied, setDenied] = useState<ApiError | null>(null);
  const switched = me && operator && me.id !== operator;
  const allowed = !!me && me.active && me.role !== 'supervisor' && !switched && !denied;
  const q = useQuery({
    queryKey: leadKey(id), enabled: allowed, retry: false,
    queryFn: async () => {
      const row = await api<LeadDetail>(`/api/leads/${id}`, { cache: 'no-store' });
      if (row.id !== id) throw new ApiError(409, 'WRONG_LEAD', RECOVERY.unexpectedReply('lead'));
      return row;
    },
  });
  const blocked = denied || (deniedLead(q.error) && q.error) || (deniedLead(session.error) && session.error);
  useEffect(() => {
    if (!operator && me) setOperator(me.id);
    if (blocked || (me && !allowed)) {
      setDenied(blocked || new ApiError(403, 'LEAD_OPERATOR_CHANGED', RECOVERY.loginOrAccessChanged('lead')));
      qc.removeQueries({ queryKey: leadKey(id) });
      qc.removeQueries({ queryKey: LEADS_KEY });
    }
  }, [allowed, blocked, id, me, operator, qc]);
  if (blocked || (me && !allowed) || (!q.data && q.error)) return <DocLoadError error={blocked || q.error} backTo={LEADS_PATH} backLabel="All leads" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <LeadView key={q.data.id} lead={q.data} readError={q.error || session.error} onDenied={setDenied}
    checkSaved={async () => {
      if (session.error && !(await session.refetch()).isSuccess) return false;
      return (await q.refetch()).isSuccess;
    }} />;
}

function LeadView({ lead, readError, checkSaved, onDenied }: {
  lead: LeadDetail;
  readError: unknown;
  checkSaved: () => Promise<boolean>;
  onDenied: (error: ApiError) => void;
}) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [losing, setLosing] = useState<string | null>(null);
  // Keep the chosen version open while a recovery lookup refreshes the page behind the drawer.
  const [converting, setConverting] = useState<QuoteDetail | null>(null);
  const canEdit = can(me.role, 'crm.manage');
  const canQuote = can(me.role, 'quotes.create');
  const canBook = can(me.role, 'bookings.manage');
  const open = OPEN_LEAD_STAGES.includes(lead.stage);
  const liveBooking = lead.bookings.find((b) => b.stage !== 'cancelled');
  const accepted = lead.quotations.find((q) => q.status === 'posted' && q.outcome === 'accepted' && q.acceptedTier);
  const acceptedQuote = useQuery({ queryKey: quoteKey(accepted?.id ?? ''), queryFn: () => api<QuoteDetail>(`/api/quotations/${accepted!.id}`), enabled: !!accepted && !liveBooking && lead.stage !== 'lost' && canBook });
  const current = acceptedQuote.data;
  const canConvert = !liveBooking && lead.stage !== 'lost' && canBook && !!current && !bookingBlockReason(current);

  const stage = useMutation({
    mutationFn: ({ revision, ...body }: { stage: LeadStage; reason?: string; reasonCode?: LostReason; revision: string }) =>
      api<LeadDetail>(`/api/leads/${lead.id}/stage`, {
        method: 'POST', body, headers: { 'if-match': JSON.stringify(revision), 'x-expected-operator-id': me.id },
      }),
    onError: error => { if (deniedLead(error)) onDenied(error); },
    onSuccess: async (saved, b) => {
      const current = qc.getQueryData<SessionUser>(ME_KEY);
      if (!current?.active || current.id !== me.id || current.role === 'supervisor' || saved.id !== lead.id) return;
      qc.setQueryData(leadKey(lead.id), saved);
      setLosing(null);
      toast.success(b.stage === 'lost' ? 'Lead marked lost' : `Moved to ${LEAD_STAGE_LABEL[b.stage]}`);
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
    },
  });

  const moves: MenuItem[] = [
    ...OPEN_LEAD_STAGES.filter((s) => s !== lead.stage).map((s) => ({ label: LEAD_STAGE_LABEL[s], onSelect: () => stage.mutate({ stage: s, revision: lead.updatedAt }) })),
    ...(lead.stage !== 'lost' ? [{ type: 'separator' as const }, { label: 'Mark lost…', icon: CircleX, danger: true, onSelect: () => { stage.reset(); setLosing(lead.updatedAt); } }] : []),
  ];

  const primary =
    lead.path === 'turnkey' ? (
      canConvert ? (
        <Button icon={Handshake} onClick={() => setConverting(current)}>
          Convert to booking
        </Button>
      ) : open && canQuote ? (
        <Link to="/quotations/new" search={{ leadId: lead.id }} className={buttonClass()}>
          <Plus className="size-4" aria-hidden="true" />
          New quotation
        </Link>
      ) : null
    ) : !liveBooking && lead.stage !== 'lost' && canBook ? (
      <Link to="/units" search={{ ...(lead.projectId ? { projectId: lead.projectId } : {}), leadId: lead.id }} className={buttonClass()}>
        <Building2 className="size-4" aria-hidden="true" />
        Book a unit
      </Link>
    ) : null;

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={LEADS_PATH}>All leads</BackLink>}
        title={lead.name}
        badge={<LeadStageBadge stage={lead.stage} />}
        meta={
          <>
            <span className="tabular-nums">{lead.leadNo}</span>
            <span aria-hidden="true">·</span>
            <a href={`tel:${lead.phone}`} className="font-medium text-slate-700 tabular-nums hover:text-blue-700">
              {lead.phone}
            </a>
            <span aria-hidden="true">·</span>
            <span>{lead.channelPartnerName ? `Via ${lead.channelPartnerName}` : lead.referredByName ? `Referred by ${lead.referredByName}` : LEAD_SOURCE_LABEL[lead.source]}</span>
          </>
        }
        actions={
          <>
            <a href={`tel:${lead.phone}`} className={buttonClass({ variant: 'secondary' })}>
              <Phone className="size-4" aria-hidden="true" />
              Call
            </a>
            <LeadWhatsApp leadId={lead.id} phone={lead.phone} />
            {canEdit && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {canEdit && !readError && !stage.isPending && !stage.isError && lead.stage !== 'won' && (
              <DropdownMenu
                label="Move lead"
                items={moves}
                trigger={(p) => (
                  <button type="button" {...p} className={buttonClass({ variant: 'secondary' })}>
                    <ArrowRightLeft className="size-4" aria-hidden="true" />
                    {lead.stage === 'lost' ? 'Reopen' : 'Move'}
                    <ChevronDown className="size-4 text-slate-400" aria-hidden="true" />
                  </button>
                )}
              />
            )}
            {primary}
          </>
        }
      />
      <ErrorBanner error={stage.error} />
      {(!!readError || stage.isError) && <Callout title="Check the current lead before continuing" tone="warning"
        action={<Button variant="secondary" onClick={async () => { if (await checkSaved()) stage.reset(); }}>Refresh details</Button>}>
        No changes will be submitted.
      </Callout>}

      <Card className="mb-5" bodyClassName="px-4 py-3.5 md:px-5">
        {lead.stage === 'lost' ? (
          <div className="flex items-center gap-3 text-sm">
            <CircleX className="size-5 shrink-0 text-red-600" aria-hidden="true" />
            <p className="text-slate-700">
              <span className="font-semibold text-red-700">Lost</span>
              {lead.lostReason ? ` · ${lead.lostReason}` : ''}
            </p>
          </div>
        ) : (
          <StageStepper stage={lead.stage} />
        )}
      </Card>

      {accepted && canConvert && lead.path === 'turnkey' && (
        <Callout tone="success" title={`${TIER_LABEL[accepted.acceptedTier!]} tier accepted`} className="mb-5">
          <p>
            {accepted.docNo}
            {accepted.version > 1 ? ` v${accepted.version}` : ''} for {formatRupees(accepted.tiers[accepted.acceptedTier!])} incl. GST. Convert it to open the project and the payment schedule.
          </p>
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                {
                  label: 'Looking for',
                  icon: lead.path === 'turnkey' ? Home : Building2,
                  value: lead.path === 'turnkey' ? 'House on their own plot' : lead.projectName ? `A unit in ${lead.projectName}` : 'A unit',
                  sub: lead.tierInterest ? `Interested in ${TIER_LABEL[lead.tierInterest]}` : undefined,
                },
                lead.path === 'turnkey' && { label: 'Plot', icon: Ruler, value: lead.plotAreaSqft ? sqft(lead.plotAreaSqft) : <span className="text-slate-400">Not known</span>, sub: lead.plotDimensions ?? undefined },
                { label: 'Location', icon: MapPin, value: lead.location ?? <span className="text-slate-400">Not given</span> },
                { label: 'Budget', icon: IndianRupee, value: lead.budgetPaise ? compactINR(lead.budgetPaise) : <span className="text-slate-400">Not given</span> },
                { label: 'Followed up by', icon: UserRound, value: lead.assignedName ?? <span className="text-slate-400">Nobody</span> },
                lead.email && { label: 'Email', icon: Mail, value: lead.email },
                { label: 'Added', icon: CalendarClock, value: formatIstDate(lead.createdAt) },
                lead.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap text-slate-700">{lead.notes}</span>, wide: true },
              ]}
            />
          </Card>

          {lead.path === 'turnkey' && (
            <Card
              title="Quotations"
              description={lead.quotations.length ? `${lead.quotations.length} ${lead.quotations.length === 1 ? 'version' : 'versions'}` : undefined}
              bodyClassName="p-0"
              actions={
                open && canQuote && lead.quotations.length > 0 ? (
                  <Link to="/quotations/new" search={{ leadId: lead.id }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    New
                  </Link>
                ) : undefined
              }
            >
              {lead.quotations.length === 0 ? (
                <EmptyState icon={FileText} title="No quotation yet" description="Price the house in three tiers, or quote trade works from the rate list." className="py-8" />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {lead.quotations.map((q) => (
                    <li key={q.id}>
                      <Link to="/quotations/$id" params={{ id: q.id }} className="block px-4 py-3.5 transition-colors hover:bg-slate-50 md:px-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-900 tabular-nums">
                            {q.docNo ?? 'Draft quotation'}
                            {q.version > 1 && <span className="ml-1.5 text-slate-500">v{q.version}</span>}
                            <span className="ml-2 text-label font-normal text-slate-500">
                              {q.kind === 'works' ? 'Trade works' : sqft(q.builtUpSqft)} · {formatDate(q.quoteDate)}
                            </span>
                          </span>
                          <QuoteStatusBadge quote={q} size="sm" />
                        </div>
                        {q.kind === 'works' ? (
                          <div className={cn('mt-2 rounded-lg border px-2.5 py-1.5', q.outcome === 'accepted' ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50/60')}>
                            <p className="text-label font-medium text-slate-500">Trade works, incl. GST</p>
                            <p className="mt-1 text-sm font-semibold text-slate-900 tabular-nums">{compactINR(q.worksTotalPaise ?? 0)}</p>
                          </div>
                        ) : (
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          {QUOTE_TIERS.map((t) => (
                            <div key={t} className={cn('rounded-lg border px-2.5 py-1.5', q.acceptedTier === t ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50/60')}>
                              <TierChip tier={t} />
                              <p className="mt-1 text-sm font-semibold text-slate-900 tabular-nums">{compactINR(q.tiers[t])}</p>
                            </div>
                          ))}
                        </div>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {lead.bookings.length > 0 && (
            <Card title="Bookings" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {lead.bookings.map((b) => (
                  <li key={b.id}>
                    <Link to="/bookings/$id" params={{ id: b.id }} className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
                          <Receipt className="size-4" aria-hidden="true" />
                        </span>
                        <span>
                          <span className="block font-medium text-slate-900 tabular-nums">{b.bookingNo}</span>
                          <span className="block text-label text-slate-500 tabular-nums">
                            {formatDate(b.bookingDate)} · {formatRupees(b.agreementValuePaise)}
                          </span>
                        </span>
                      </span>
                      <BookingStageBadge stage={b.stage} size="sm" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Timeline lead={lead} canLog={canEdit && lead.stage !== 'lost'} />
        </div>

        <div className="min-w-0 space-y-5">
          <FollowUps lead={lead} canEdit={canEdit && open} />
          <LeadPhotos lead={lead} canWrite={canEdit} />
        </div>
      </div>

      {editing && <LeadForm lead={lead} readFailed={!!readError} checkSaved={checkSaved} onDenied={onDenied} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {converting && <ConvertDrawer lead={lead} quote={converting} onClose={() => setConverting(null)} />}
      {losing && <LostDialog pending={stage.isPending} error={stage.error} blocked={!!readError || stage.isError || lead.updatedAt !== losing}
        onClose={() => setLosing(null)} onConfirm={choice => stage.mutate({ stage: 'lost', ...choice, revision: losing })} />}
    </div>
  );
}

/** Pass 8, 2.2: marking a lead lost names the reason from the list; the note is needed only for "Other". */
export function LostDialog({ onClose, onConfirm, pending, error, blocked }: { blocked: boolean; onClose: () => void; onConfirm: (choice: LostChoice) => void; pending: boolean; error: unknown }) {
  const [code, setCode] = useState<LostReason | ''>('');
  const [note, setNote] = useState('');
  const choice = lostChoice(code, note);
  return (
    <Dialog
      tone="danger"
      title="Mark this lead lost?"
      description="Open follow-ups are closed. You can reopen the lead later."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Keep open
          </Button>
          <Button variant="danger" loading={pending} disabled={blocked || !choice} onClick={() => choice && onConfirm(choice)}>
            Mark lost
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {/* The page behind already shows a stage error; the dialog adds only what to do next. */}
        <ErrorBanner error={error} shownBelow={blocked ? ['LEAD_CHANGED'] : undefined} />
        {blocked && <Callout tone="warning" title="Review the lead again">Close this dialog and check the latest details before marking the lead lost.</Callout>}
        <LostReasonPicker legend="Why was the lead lost?" code={code} onCode={setCode} note={note} onNote={setNote} />
      </div>
    </Dialog>
  );
}

function Timeline({ lead, canLog }: { lead: LeadDetail; canLog: boolean }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<ActivityKind>('call');
  const [body, setBody] = useState('');
  const [visited, setVisited] = useState(false);
  const log = useMutation({
    mutationFn: () => api<LeadDetail>(`/api/leads/${lead.id}/activities`, { method: 'POST', body: { kind, body: body.trim() } }),
    onSuccess: async (saved) => {
      qc.setQueryData(leadKey(lead.id), saved);
      setVisited(kind === 'site_visit');
      setBody('');
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
    },
  });
  return (
    <Card title="Activity" description="Calls, visits and everything that happened, newest first.">
      {canLog && (
        <form
          className="mb-5 rounded-xl border border-slate-200 bg-slate-50/60 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (body.trim()) log.mutate();
          }}
        >
          <div className="mb-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Kind of activity">
            {LOGGABLE.map((k) => {
              const A = ACTIVITY[k];
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-label font-medium transition-colors', kind === k ? 'border-blue-300 bg-white text-blue-700 shadow-xs' : 'border-transparent text-slate-600 hover:bg-white')}
                >
                  <A.icon className="size-3.5" aria-hidden="true" />
                  {A.label}
                </button>
              );
            })}
          </div>
          <Textarea aria-label="What happened" rows={2} maxLength={2000} value={body} placeholder={kind === 'site_visit' ? 'Who came, what they liked, what they asked…' : 'What was discussed…'} onChange={(e) => setBody(e.target.value)} />
          <ErrorBanner error={log.error} />
          {visited && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-700">
              Site visit logged. Add photos of the plot while you have them.
              <AddPhotosAfterVisit />
            </p>
          )}
          <div className="mt-2 flex items-center justify-between gap-3">
            <p className="text-label text-slate-500">{kind === 'site_visit' ? 'Moves the lead to Site visit.' : lead.stage === 'new' && kind !== 'note' && kind !== 'email' ? 'Moves the lead to Contacted.' : ''}</p>
            <Button type="submit" size="sm" icon={Send} loading={log.isPending} disabled={!body.trim()}>
              Log
            </Button>
          </div>
        </form>
      )}
      {lead.activities.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing logged yet.</p>
      ) : (
        <ol>
          {lead.activities.map((a, i) => {
            const A = ACTIVITY[a.kind];
            return (
              <li key={a.id} className="relative flex gap-3 pb-5 last:pb-0">
                {i < lead.activities.length - 1 && <span aria-hidden="true" className="absolute top-8 bottom-0 left-[13px] w-px bg-slate-200" />}
                <span className={cn('relative flex size-7 shrink-0 items-center justify-center rounded-full ring-1 ring-inset', A.tone)}>
                  <A.icon className="size-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <p className="text-sm text-slate-800">
                    <span className="font-medium text-slate-900">{A.label}</span>
                    {a.kind === 'stage' || a.kind === 'quote' || a.kind === 'booking' || a.kind === 'follow_up' ? ': ' : ' · '}
                    <span className="whitespace-pre-wrap">{a.body}</span>
                  </p>
                  <p className="mt-0.5 text-label text-slate-500">
                    {formatIstDateTime(a.at)}
                    {a.byName ? ` · ${a.byName}` : ''}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function FollowUps({ lead, canEdit }: { lead: LeadDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const people = usePeople().data ?? [];
  const today = todayIst();
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState<FollowUp | null>(null);
  const [dueDate, setDueDate] = useState(today);
  const [purpose, setPurpose] = useState('');
  const [assignedTo, setAssigned] = useState(lead.assignedTo ?? '');
  const open = lead.followUps.filter((f) => f.status === 'open');
  const past = lead.followUps.filter((f) => f.status !== 'open');
  const add = useMutation({
    mutationFn: () => api<LeadDetail>(`/api/leads/${lead.id}/follow-ups`, { method: 'POST', body: { dueDate, purpose: purpose.trim(), assignedTo: assignedTo || null } }),
    onSuccess: async (saved) => {
      qc.setQueryData(leadKey(lead.id), saved);
      setPurpose('');
      setAdding(false);
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
    },
  });
  return (
    <Card
      title="Follow-ups"
      description={open.length ? `${open.length} open` : 'None open'}
      bodyClassName="p-0"
      actions={
        canEdit && !adding ? (
          <Button size="sm" variant="secondary" icon={CalendarPlus} onClick={() => setAdding(true)}>
            Add
          </Button>
        ) : undefined
      }
    >
      {adding && (
        <form
          className="space-y-3 border-b border-slate-200 bg-slate-50/60 px-4 py-4 md:px-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (purpose.trim()) add.mutate();
          }}
        >
          <ErrorBanner error={add.error} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Due">
              <Input type="date" value={dueDate} min={today} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            <Field label="With">
              <Select value={assignedTo} onChange={(e) => setAssigned(e.target.value)}>
                <option value="">Me</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="To do">
            <Input value={purpose} maxLength={300} placeholder="e.g. Call to fix the site visit" onChange={(e) => setPurpose(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size="sm" type="submit" loading={add.isPending} disabled={!purpose.trim()}>
              Add follow-up
            </Button>
          </div>
        </form>
      )}
      {open.length === 0 && past.length === 0 && !adding && <p className="px-4 py-4 text-sm text-slate-500 md:px-5">No follow-ups yet.</p>}
      <ul className="divide-y divide-slate-100">
        {open.map((f) => (
          <li key={f.id} className="flex items-start gap-3 px-4 py-3 md:px-5">
            <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset', f.dueDate < today ? 'bg-red-50 text-red-600 ring-red-100' : f.dueDate === today ? 'bg-amber-50 text-amber-600 ring-amber-100' : 'bg-blue-50 text-blue-600 ring-blue-100')}>
              <BellRing className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">{f.purpose}</p>
              <p className={cn('mt-0.5 text-label tabular-nums', f.dueDate < today ? 'font-medium text-red-700' : 'text-slate-500')}>
                {f.dueDate < today ? 'Overdue · ' : ''}
                {f.dueDate === today ? 'Today' : formatDate(f.dueDate)}
                {f.assignedName ? ` · ${f.assignedName}` : ''}
              </p>
            </div>
            {canEdit && (
              <Button size="sm" variant="secondary" onClick={() => setClosing(f)}>
                Done
              </Button>
            )}
          </li>
        ))}
        {past.slice(0, 6).map((f) => (
          <li key={f.id} className="flex items-start gap-3 px-4 py-3 md:px-5">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-50 text-slate-400 ring-1 ring-slate-100 ring-inset">
              <MessagesSquare className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-slate-600 line-through decoration-slate-300">{f.purpose}</p>
              <p className="mt-0.5 text-label text-slate-500">
                <Badge tone={f.status === 'done' ? 'green' : 'slate'} size="sm">
                  {f.status === 'done' ? 'Done' : 'Cancelled'}
                </Badge>{' '}
                {f.outcome ?? ''}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {closing && <DoneDialog followUp={{ ...closing, leadName: lead.name }} onClose={() => setClosing(null)} />}
    </Card>
  );
}
