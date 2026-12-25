import { bpsPct, can, formatINR, JV_APPROVAL_KINDS, PAID_BEFORE_ERP_NOTE, JV_APPROVAL_LABEL, trancheInputSchema, type JvApprovalKind, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Banknote, CalendarDays, CalendarRange, ChevronRight, FileText, FolderKanban, Lock, MapPin, Paperclip, Pencil, Plus, Ruler, Scale, Trash2, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, fetchMe, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { OfficeDetail } from '../../components/OfficeDetail';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Button, ButtonContent, buttonClass, Callout, Card, cn, DetailList, Dialog, DocPageSkeleton, Drawer, Field, formatDate, IconButton, Input, PageHeader, Select, StatusBadge, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from '../sales/CashBankSelect';
import { fieldErrors } from '../sales/form';
import { Meter } from '../sales/parts';
import { JvForm } from './JvForm';
import { ReraAccountCard } from './ReraAccountCard';
import { ReraQuarterCard } from './ReraQuarter';
import { AuthorityBadge, JvStatusBadge, SignOffBadge, TrancheBadge } from './parts';
import { trancheBody, trancheDraft, TrancheFields, type TrancheDraft } from './TrancheFields';
import { paymentRequestKey, readPaymentRequest } from './paymentRequest';
import { acres, JV_PATH, JV_ROOT, jvKey, landownerStatementKey, type JvDetail, type LandownerStatement, type Tranche } from './types';

const inr = (p: number) => formatINR(p).replace(/\.00$/, '');

export function JvDetailPage({ id }: { id: string }) {
  return <OfficeDetail section={JV_PATH} record={jvKey(id)}><JvRecord id={id} /></OfficeDetail>;
}

function JvRecord({ id }: { id: string }) {
  const q = useQuery({ queryKey: jvKey(id), queryFn: () => api<JvDetail>(`/api/jv/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={JV_PATH} backLabel="All JV parcels" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <JvView jv={q.data} />;
}

function JvView({ jv }: { jv: JvDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [tranche, setTranche] = useState<Tranche | 'new' | null>(null);
  const [paying, setPaying] = useState<Tranche | null>(null);
  const [addingApproval, setAddingApproval] = useState(false);
  const canManage = can(me.role, 'jv.manage');
  const canPay = can(me.role, 'vouchers.create');
  const closed = jv.status === 'closed' || jv.status === 'terminated';
  const scheduled = jv.tranches.reduce((s, t) => s + t.amountPaise, 0);
  const paid = jv.tranches.reduce((s, t) => s + t.paidPaise, 0);
  const inFlight = jv.tranches.reduce((s, t) => s + t.pendingPaise, 0);
  const paidKind = (k: 'deposit' | 'advance') => jv.tranches.filter((t) => t.kind === k).reduce((s, t) => s + t.paidPaise, 0);
  const overdue = jv.tranches.filter((t) => t.state === 'overdue');
  const signed = jv.approvals.filter((a) => a.status === 'posted').length;
  const counted = jv.approvals.filter((a) => a.authorityStatus !== 'not_required' || a.status === 'posted').length;
  const expired = jv.approvals.filter((a) => a.expired);
  const expiring = jv.approvals.filter((a) => a.expiring);
  const remove = useMutation({
    mutationFn: (t: Tranche) => api<JvDetail>(`/api/jv/tranches/${t.id}`, { method: 'DELETE' }),
    onSuccess: async (saved) => {
      qc.setQueryData(jvKey(jv.id), saved);
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success('Tranche removed');
    },
  });

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={JV_PATH}>All JV parcels</BackLink>}
        title={jv.name}
        badge={<JvStatusBadge status={jv.status} />}
        meta={
          <>
            <span className="tabular-nums">{jv.code}</span>
            <span aria-hidden="true">·</span>
            <span>
              {jv.village}
              {jv.tehsil ? `, ${jv.tehsil}` : ''}, {jv.district}
            </span>
            <span aria-hidden="true">·</span>
            <span>{acres(jv.areaSqft)}</span>
          </>
        }
        actions={
          canManage ? (
            <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
              Edit parcel
            </Button>
          ) : undefined
        }
      />
      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {overdue.length > 0 && (
          <Callout tone="danger" title={`${overdue.length} tranche${overdue.length > 1 ? 's' : ''} overdue`}>
            <p>
              {overdue.map((t) => `${t.name} (due ${formatDate(t.dueDate!)}, ${formatINR(t.amountPaise - t.paidPaise)} left)`).join('; ')}.
              {overdue.some((t) => t.blockedBy.length) ? ' Some are waiting on approvals to be signed off.' : ''}
            </p>
          </Callout>
        )}
        {(expired.length > 0 || expiring.length > 0) && (
          <Callout tone={expired.length ? 'danger' : 'warning'} title={expired.length ? 'Approvals have expired' : 'Approvals expiring soon'}>
            <p>{[...expired, ...expiring].map((a) => `${a.label}: ${a.expired ? 'expired' : 'valid until'} ${formatDate(a.validUntil!)}`).join('; ')}. Renew them with the authority.</p>
          </Callout>
        )}
      </div>

      <section aria-label="Money" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Landowners’ share" value={bpsPct(jv.ownerShareBps)} sub={`of ${jv.shareModel === 'area' ? 'built area' : 'revenue'}; we keep ${bpsPct(10000 - jv.ownerShareBps)}`} />
        <Tile label="Deposit paid" value={formatINR(paidKind('deposit'))} sub={`of ${inr(jv.depositPaise)} agreed · refundable`} />
        <Tile label="Advance paid" value={formatINR(paidKind('advance'))} sub={`of ${inr(jv.advancePaise)} agreed · adjustable`} />
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
          <p className="text-label font-medium text-slate-500">Schedule paid</p>
          <p className="mt-1 text-xl font-semibold tracking-tight text-slate-900 tabular-nums">{scheduled ? Math.round((paid / scheduled) * 100) : 0}%</p>
          <div className="mt-2">
            <Meter value={paid} total={scheduled} tone="green" label="Tranche schedule paid" />
          </div>
          <p className="mt-1.5 truncate text-label text-slate-500">{inFlight ? `${inr(inFlight)} in approval` : `${inr(scheduled - paid)} still to pay`}</p>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card
            flush
            title="Tranches"
            description="Deposit and advance payouts; each is paid by a voucher once its approvals are signed off."
            actions={
              canManage && !closed ? (
                <Button size="sm" variant="secondary" icon={Plus} onClick={() => setTranche('new')}>
                  Add tranche
                </Button>
              ) : undefined
            }
          >
            <ErrorBanner error={remove.error} />
            {jv.tranches.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No tranches scheduled.</p>
            ) : (
              <ol className="divide-y divide-slate-100">
                {jv.tranches.map((t) => {
                  const left = t.amountPaise - t.paidPaise - t.pendingPaise;
                  const recovery = readPaymentRequest(me.id, t.id);
                  const unavailable = closed || t.blockedBy.length > 0 || left <= 0;
                  return (
                    <li key={t.id} className="px-4 py-3.5 md:px-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-slate-900">
                            {t.name}
                            <span className="ml-2 text-label font-normal text-slate-500">{t.kind === 'deposit' ? 'Refundable deposit' : 'Land advance'}</span>
                          </p>
                          <p className="mt-0.5 text-label text-slate-500 tabular-nums">
                            {formatINR(t.amountPaise)}
                            {t.dueDate ? ` · due ${formatDate(t.dueDate)}` : ' · no due date'}
                            {t.paidPaise > 0 && t.paidPaise < t.amountPaise ? ` · ${formatINR(t.paidPaise)} paid` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <TrancheBadge state={t.state} size="sm" />
                          {canPay && (recovery || (!closed && left > 0)) && (
                            <Button size="sm" icon={t.blockedBy.length ? Lock : Banknote} variant={t.state === 'overdue' || t.state === 'due' ? 'primary' : 'secondary'} disabled={!recovery && t.blockedBy.length > 0} onClick={() => setPaying(t)}>
                              {recovery && unavailable ? 'Check payment' : 'Pay'}
                            </Button>
                          )}
                          {canManage && !closed && (
                            <>
                              <IconButton icon={Pencil} size="sm" label={`Edit ${t.name}`} onClick={() => setTranche(t)} />
                              {t.payments.length === 0 && !t.beforeErp && <IconButton icon={Trash2} size="sm" label={`Remove ${t.name}`} onClick={() => remove.mutate(t)} />}
                            </>
                          )}
                        </div>
                      </div>
                      {t.requires.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-label text-slate-500">{t.blockedBy.length ? 'Waiting on sign-off:' : 'Gate cleared:'}</span>
                          {t.requires.map((k) => {
                            const open = t.blockedBy.includes(k);
                            const a = jv.approvals.find((x) => x.kind === k);
                            const chip = (
                              <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-label ring-1 ring-inset', open ? 'bg-amber-50 text-amber-800 ring-amber-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200')}>
                                {open && <Lock className="size-3" aria-hidden="true" />}
                                {JV_APPROVAL_LABEL[k]}
                              </span>
                            );
                            return a ? (
                              <Link key={k} to="/jv/approvals/$id" params={{ id: a.id }} className="hover:opacity-80">
                                {chip}
                              </Link>
                            ) : (
                              <span key={k}>{chip}</span>
                            );
                          })}
                        </div>
                      )}
                      {t.beforeErp && (
                        <div className="mt-2 text-label">
                          <p className="font-medium text-slate-700 tabular-nums">
                            {`Paid before the ERP: ${t.beforeErp.reference}, ${formatDate(t.beforeErp.paidOn)}`}
                            <span className="ml-1.5 font-normal text-slate-500">
                              {`· ${formatINR(t.beforeErp.amountPaise)} · ${t.beforeErp.posted ? `in opening ${t.beforeErp.openingNo ?? ''}`.trim() : "waiting for the opening's approval"}`}
                            </span>
                          </p>
                          <p className="text-slate-500">{PAID_BEFORE_ERP_NOTE}</p>
                        </div>
                      )}
                      {t.payments.length > 0 && (
                        <ul className="mt-2 space-y-1">
                          {t.payments.map((p) => (
                            <li key={p.voucherId} className="flex items-center gap-2 text-label">
                              <FileText className="size-3.5 text-slate-400" aria-hidden="true" />
                              <Link to="/vouchers/$id" params={{ id: p.voucherId }} className="font-medium text-blue-700 hover:underline">
                                {p.voucherNo ?? 'Draft voucher'}
                              </Link>
                              <span className="text-slate-500 tabular-nums">
                                {formatDate(p.date)} · {formatINR(p.amountPaise)}
                              </span>
                              <StatusBadge status={p.status} size="sm" />
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>

          <Card
            flush
            title="Approvals"
            description={`${signed} of ${counted} signed off. Record where each stands with the authority, attach the papers, and send it for the owner’s sign-off.`}
            actions={
              canManage ? (
                <Button size="sm" variant="secondary" icon={Plus} onClick={() => setAddingApproval(true)}>
                  Add approval
                </Button>
              ) : undefined
            }
          >
            <ul className="divide-y divide-slate-100">
              {jv.approvals.map((a) => (
                <li key={a.id}>
                  <Link to="/jv/approvals/$id" params={{ id: a.id }} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-900">{a.label}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-label text-slate-500">
                        {a.refNo && <span className="tabular-nums">Ref {a.refNo}</span>}
                        {a.grantedOn && <span>Granted {formatDate(a.grantedOn)}</span>}
                        {!a.grantedOn && a.appliedOn && <span>Applied {formatDate(a.appliedOn)}</span>}
                        {a.validUntil && (
                          <span className={cn(a.expired ? 'font-medium text-red-700' : a.expiring ? 'font-medium text-amber-700' : '')}>
                            {a.expired ? 'Expired' : 'Valid until'} {formatDate(a.validUntil)}
                            {a.expiring && a.daysLeft != null ? ` (${a.daysLeft} days)` : ''}
                          </span>
                        )}
                        {a.fileCount > 0 && (
                          <span className="inline-flex items-center gap-0.5">
                            <Paperclip className="size-3" aria-hidden="true" />
                            {a.fileCount}
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="hidden shrink-0 sm:block">
                      <AuthorityBadge status={a.authorityStatus} size="sm" />
                    </div>
                    <SignOffBadge status={a.status} size="sm" />
                    <ChevronRight className="size-4 shrink-0 text-slate-300" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              columns={2}
              items={[
                { label: 'Land', icon: MapPin, value: `${jv.village}${jv.tehsil ? `, ${jv.tehsil}` : ''}`, sub: `District ${jv.district}` },
                { label: 'Khasra', icon: FileText, value: jv.khasraNos },
                { label: 'Area', icon: Ruler, value: acres(jv.areaSqft), sub: `${Number(jv.areaSqft).toLocaleString('en-IN')} sq ft` },
                { label: 'Share', icon: Scale, value: `${bpsPct(jv.ownerShareBps)} to landowners`, sub: jv.shareModel === 'area' ? 'Of the built-up area' : 'Of sale revenue' },
                { label: 'Agreement', icon: CalendarDays, value: jv.agreementDate ? formatDate(jv.agreementDate) : 'Not signed yet' },
                {
                  label: 'Project',
                  icon: FolderKanban,
                  value: jv.projectId ? (
                    <Link to="/units" search={{ projectId: jv.projectId }} className="text-blue-700 hover:underline">
                      {jv.projectCode} {jv.projectName}
                    </Link>
                  ) : (
                    'Not linked yet'
                  ),
                },
                jv.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap">{jv.notes}</span>, wide: true },
              ]}
            />
          </Card>
          {jv.shareModel === 'area' && jv.totalSaleableSqft != null && <LandownerUnits jv={jv} />}
          {jv.shareModel === 'revenue' && <LandownerStatementCard jvId={jv.id} />}
          {jv.projectId && (
            <ReraAccountCard
              projectId={jv.projectId}
              footer={
                <Link to="/projects/$id/rera-year" params={{ id: jv.projectId }} search={{}} className={cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'mt-3')}>
                  <ButtonContent icon={CalendarRange} size="sm">Statement for the year</ButtonContent>
                </Link>
              }
            />
          )}
          {jv.projectId && <ReraQuarterCard projectId={jv.projectId} />}
          <Card title="Landowners" bodyClassName="p-0">
            <ul className="divide-y divide-slate-100">
              {jv.landowners.map((o) => (
                <li key={o.id} className="flex items-start gap-3 px-4 py-3 md:px-5">
                  <UserRound className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-slate-900">{o.name}</p>
                    <p className="text-label text-slate-500">{[o.phone, o.pan && `PAN ${o.pan}`].filter(Boolean).join(' · ') || '—'}</p>
                  </div>
                  <span className="text-sm font-semibold text-slate-900 tabular-nums">{bpsPct(o.shareBps)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      {editing && <JvForm jv={jv} onClose={() => setEditing(false)} onSaved={() => (toast.success('Parcel saved'), setEditing(false))} />}
      {tranche && <TrancheDrawer jv={jv} tranche={tranche === 'new' ? undefined : tranche} onClose={() => setTranche(null)} />}
      {paying && <PayTrancheDialog t={jv.tranches.find(t => t.id === paying.id) ?? paying} closed={closed} jvId={jv.id} onClose={() => setPaying(null)} />}
      {addingApproval && <AddApprovalDialog jv={jv} onClose={() => setAddingApproval(false)} />}
    </div>
  );
}

const sqftNo = (n: number) => n.toLocaleString('en-IN');

/** Pass 7, 2.7: units marked for the landowners on the linked project, against the area agreed. */
function LandownerUnits({ jv }: { jv: JvDetail }) {
  const allotted = jv.landownerAreaSqft ?? 0, target = jv.targetAreaSqft ?? 0;
  const short = target - allotted;
  return (
    <Card title="Landowners’ area">
      <p className="text-sm text-slate-800 tabular-nums">
        Landowner units {sqftNo(allotted)} of {sqftNo(target)} sq ft agreed ({bpsPct(jv.ownerShareBps)} of {sqftNo(jv.totalSaleableSqft ?? 0)})
      </p>
      <p className="mt-1 text-label text-slate-500">
        {short > 0 ? `Mark ${sqftNo(short)} sq ft more as the landowners' share on the units page.` : short < 0 ? `${sqftNo(-short)} sq ft more than agreed is marked for the landowners.` : 'The landowners have their agreed area.'}
      </p>
    </Card>
  );
}

/** Pass 7, 2.8: what a revenue-share JV owes the landowners from posted collections, less the advance. */
function LandownerStatementCard({ jvId }: { jvId: string }) {
  const q = useQuery({ queryKey: landownerStatementKey(jvId), queryFn: () => api<LandownerStatement>(`/api/jv/${jvId}/landowner-statement`) });
  const s = q.data;
  const row = (label: string, value: number, strong = false) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className={cn('text-sm', strong ? 'font-semibold text-slate-900' : 'text-slate-600')}>{label}</dt>
      <dd className={cn('text-sm tabular-nums', strong ? 'font-semibold text-slate-900' : 'text-slate-800')}>{formatINR(value)}</dd>
    </div>
  );
  return (
    <Card title="Landowner statement" titleId="landowner-statement" aria-labelledby="landowner-statement" description="From posted receipts on the linked project">
      {q.error ? (
        <ErrorBanner error={q.error} />
      ) : !s ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <dl className="divide-y divide-slate-100">
            {row('Collected from buyers', s.collectionsPaise)}
            {row(`Landowners’ share (${bpsPct(s.shareBps)})`, s.sharePaise)}
            {row('Less advance paid', s.advancePaidPaise)}
            {row(s.balancePaise < 0 ? 'Advance not yet earned' : 'Due to the landowners', Math.abs(s.balancePaise), true)}
          </dl>
          {s.depositPaidPaise > 0 && <p className="mt-2 text-label text-slate-500">Refundable deposit paid {formatINR(s.depositPaidPaise)} is not deducted.</p>}
          <Callout tone="warning" className="mt-3">
            <p>{s.note}</p>
          </Callout>
        </>
      )}
    </Card>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
      <p className="text-label font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight text-slate-900 tabular-nums">{value.replace(/\.00$/, '')}</p>
      <p className="mt-1.5 text-label text-slate-500">{sub}</p>
    </div>
  );
}

function TrancheDrawer({ jv, tranche, onClose }: { jv: JvDetail; tranche?: Tranche; onClose: () => void }) {
  const qc = useQueryClient();
  const [t, setT] = useState<TrancheDraft>(() =>
    trancheDraft(tranche ? { name: tranche.name, kind: tranche.kind, amountPaise: tranche.amountPaise, dueDate: tranche.dueDate ?? '', requires: tranche.requires } : {}),
  );
  const [tried, setTried] = useState(false);
  const [kindConflict, setKindConflict] = useState(false);
  const [reviewed, setReviewed] = useState<Tranche | null>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kindConflict) {
      reviewRef.current?.focus();
      reviewRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [kindConflict]);
  const body = trancheBody(t);
  const parsed = trancheInputSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const save = useMutation({
    mutationFn: () => (tranche ? api<JvDetail>(`/api/jv/tranches/${tranche.id}`, { method: 'PATCH', body }) : api<JvDetail>(`/api/jv/${jv.id}/tranches`, { method: 'POST', body })),
    onError: error => {
      if (error instanceof ApiError && error.code === 'TRANCHE_KIND_POSTED') {
        setKindConflict(true);
        setReviewed(null);
      }
    },
    onSuccess: async (saved) => {
      qc.setQueryData(jvKey(jv.id), saved);
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success(tranche ? 'Tranche saved' : 'Tranche added');
      onClose();
    },
  });
  const check = useMutation({
    mutationFn: async () => {
      const saved = await api<JvDetail>(`/api/jv/${jv.id}`);
      const current = saved.id === jv.id && saved.tranches.find(row => row.id === tranche?.id && row.agreementId === jv.id);
      if (!current) throw new ApiError(409, 'TRANCHE_NOT_CONFIRMED', RECOVERY.notChecked('tranche'));
      return current;
    },
    onMutate: () => setReviewed(null),
    onSuccess: current => setReviewed(current),
  });
  const postedKind = reviewed ? (reviewed.paidPaise > 0 ? reviewed.kind : null) : tranche && tranche.paidPaise > 0 ? tranche.kind : null;
  const needsReview = kindConflict && (!reviewed || reviewed.paidPaise > 0 && t.kind !== reviewed.kind);
  return (
    <Drawer
      width="lg"
      title={tranche ? `Edit ${tranche.name}` : 'Add a tranche'}
      description={tranche && tranche.paidPaise + tranche.pendingPaise > 0 ? `The amount cannot go below ${formatINR(tranche.paidPaise + tranche.pendingPaise)} already paid or being paid.` : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            disabled={check.isPending || needsReview}
            onClick={() => {
              setTried(true);
              if (parsed.success) save.mutate();
            }}
          >
            {tranche ? 'Save tranche' : 'Add tranche'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} shownBelow={['TRANCHE_KIND_POSTED']} />
        {(postedKind || kindConflict) && <div ref={reviewRef} tabIndex={-1} className="scroll-mt-5 rounded-lg outline-none">
          <Callout tone={kindConflict ? 'warning' : 'info'} role={kindConflict ? 'alert' : undefined} title={kindConflict ? 'Payment needs review' : 'Payment kind is fixed'}
            action={kindConflict ? <>
              <Button variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>Review saved tranche</Button>
              {reviewed && reviewed.paidPaise > 0 && t.kind !== reviewed.kind && <Button variant="secondary" onClick={() => {
                setT(previous => ({ ...previous, kind: reviewed.kind }));
                setKindConflict(false);
                save.reset();
              }}>Use saved kind</Button>}
            </> : undefined}>
            {kindConflict && <p>A payment was posted while this form was open. Your entries are kept. Review the saved tranche before continuing.</p>}
            {postedKind && <p>Posted payments use the {postedKind === 'deposit' ? 'refundable deposit' : 'land advance'} ledger. Reverse every posted payment before changing the kind.</p>}
            {reviewed && reviewed.paidPaise === 0 && <p>No posted payment remains. Review your entries, then save when ready.</p>}
          </Callout>
          <div className="mt-3"><ErrorBanner error={check.error} /></div>
        </div>}
        <fieldset disabled={save.isPending || check.isPending}>
          <TrancheFields idPrefix="tranche" value={t} onChange={setT} errors={errors} kindLocked={!!postedKind} />
        </fieldset>
      </div>
    </Drawer>
  );
}

function PayTrancheDialog({ t, closed, jvId, onClose }: { t: Tranche; closed: boolean; jvId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const identity = useMe();
  const [opening] = useState(() => ({ operatorId: identity.data!.id, trancheId: t.id, jvId }));
  const eligible = (actor: SessionUser | undefined) => !!actor && actor.id === opening.operatorId && actor.active && can(actor.role, 'vouchers.create');
  const denied = identity.error instanceof ApiError && [401, 403, 404].includes(identity.error.status);
  const validContext = eligible(identity.data) && !denied && t.id === opening.trancheId && jvId === opening.jvId;
  const context = useRef({ valid: validContext, epoch: 0 });
  if (context.current.valid !== validContext) {
    if (!validContext) context.current.epoch++;
    context.current.valid = validContext;
  }
  const [needsCheck, setNeedsCheck] = useState(false);
  const left = t.amountPaise - t.paidPaise - t.pendingPaise;
  const [amount, setAmount] = useState<number | null>(left);
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const [narration, setNarration] = useState('');
  const [restored] = useState(() => readPaymentRequest(opening.operatorId, opening.trancheId));
  const [requestId, setRequestId] = useState(restored);
  const [storageFailed, setStorageFailed] = useState(false);
  const [resolved, setResolved] = useState<string | null>(null);
  type Payment = { date: string; cashBankAccountId: string; amountPaise: number; narration: string | null };
  const [original, setOriginal] = useState<Payment | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const bad = !amount || amount <= 0 ? 'Enter the amount' : amount > left ? `At most ${formatINR(left)} is left` : null;
  const contextError = () => new ApiError(409, 'JV_PAYMENT_OPERATOR_CHANGED', RECOVERY.loginOrAccessChanged('payment'));
  const hold = () => {
    context.current.epoch++;
    if (mounted.current) { setNeedsCheck(true); setResolved(null); }
  };
  const sameAttempt = (epoch: number) => mounted.current && context.current.epoch === epoch && eligible(qc.getQueryData<SessionUser>(['me'])) && t.id === opening.trancheId && jvId === opening.jvId;
  const confirmOperator = async (epoch: number) => {
    // Cache updates precede React renders. Never let the old payment's follow-up
    // request replace an account that was switched while the voucher was in flight.
    if (!sameAttempt(epoch)) throw contextError();
    const before = qc.getQueryState<SessionUser>(['me']);
    let fresh: SessionUser;
    try { fresh = await fetchMe(); }
    catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) hold();
      throw error;
    }
    const current = qc.getQueryState<SessionUser>(['me']);
    if (!sameAttempt(epoch) || current?.data !== before?.data || current?.dataUpdateCount !== before?.dataUpdateCount) throw contextError();
    qc.setQueryData(['me'], fresh);
    if (!eligible(fresh)) { hold(); throw contextError(); }
  };
  const forget = (key: string) => {
    try {
      const storageKey = paymentRequestKey(opening.operatorId, opening.trancheId);
      if (sessionStorage.getItem(storageKey) === key) sessionStorage.removeItem(storageKey);
    } catch { /* The request remains recoverable in this dialog. */ }
  };
  const refresh = () => {
    for (const queryKey of [jvKey(opening.jvId), JV_ROOT, ['docs', 'voucher'], ['vouchers']]) {
      void qc.invalidateQueries({ queryKey, refetchType: 'none' });
    }
  };
  const close = () => {
    onClose();
    void qc.invalidateQueries({ queryKey: JV_ROOT });
  };
  const found = (voucherId: string, key: string, epoch: number) => {
    if (!sameAttempt(epoch)) return;
    setResolved(voucherId);
    void qc.invalidateQueries({ queryKey: ['doc', 'voucher', voucherId], refetchType: 'none' });
    forget(key);
    refresh();
  };
  const check = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async (key: string | null) => {
      const epoch = context.current.epoch;
      await confirmOperator(epoch);
      if (!sameAttempt(epoch)) throw contextError();
      const result = key ? await api<{ voucherId: string | null }>(`/api/jv/tranches/${opening.trancheId}/payment-requests/${key}?expectedOperatorId=${opening.operatorId}`) : { voucherId: null };
      // The lookup can outlast another sign-in or permission change.
      await confirmOperator(epoch);
      if (!sameAttempt(epoch)) throw contextError();
      return { ...result, epoch };
    },
    onSuccess: (result, key) => {
      if (!sameAttempt(result.epoch)) return;
      setNeedsCheck(false);
      if (key && result.voucherId) found(result.voucherId, key, result.epoch);
    },
    onError: error => {
      if (error instanceof ApiError && (error.code === 'JV_PAYMENT_OPERATOR_CHANGED' || [401, 403, 404].includes(error.status))) hold();
    },
  });
  useEffect(() => { if (restored) check.mutate(restored); }, []);
  useEffect(() => {
    if (!validContext) { setNeedsCheck(true); setResolved(null); check.reset(); }
  }, [validContext, check.reset]);
  const pay = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async ({ body, key, epoch }: { body: Payment; key: string; recovery: boolean; epoch: number }) => {
      await confirmOperator(epoch);
      if (!sameAttempt(epoch)) throw contextError();
      const result = await api<{ voucherId: string; replayed?: boolean }>(`/api/jv/tranches/${opening.trancheId}/pay`, { method: 'POST', body: { ...body, requestId: key, expectedOperatorId: opening.operatorId } });
      await confirmOperator(epoch);
      if (!sameAttempt(epoch)) throw contextError();
      return result;
    },
    onSuccess: (result, variables) => {
      if (!sameAttempt(variables.epoch)) return;
      forget(variables.key);
      refresh();
      if (variables.recovery || result.replayed) found(result.voucherId, variables.key, variables.epoch);
      else {
        void qc.invalidateQueries({ queryKey: JV_ROOT });
        toast.success('Payment voucher created for the accountant');
        onClose();
      }
    },
    onError: (error, variables) => {
      if (error instanceof ApiError && (error.code === 'JV_PAYMENT_OPERATOR_CHANGED' || [401, 403, 404].includes(error.status))) { hold(); return; }
      if (!sameAttempt(variables.epoch)) return;
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) && error.code !== 'JV_PAYMENT_REQUEST_CHANGED') {
        forget(variables.key);
        setRequestId(null);
        setOriginal(null);
        check.reset();
      } else check.mutate(variables.key);
    },
    onSettled: () => { busy.current = false; },
  });
  const privateDraft = !validContext || needsCheck;
  const confirmedAbsent = check.isSuccess && !check.data.voucherId && check.data.epoch === context.current.epoch;
  const waiting = check.isPending || pay.isPending;
  const paymentBlocked = closed || t.blockedBy.length > 0 || left <= 0;
  const canSend = !privateDraft && !paymentBlocked && !resolved && !waiting && (!requestId || confirmedAbsent);
  const businessError = pay.error instanceof ApiError && pay.error.status >= 400 && pay.error.status < 500 && ![401, 408, 429].includes(pay.error.status);
  const showFields = !privateDraft && !paymentBlocked && (!requestId || original || confirmedAbsent);
  const frozen = !!original || waiting;
  const submit = () => {
    if (busy.current || !canSend || (!original && (bad || !account))) return;
    busy.current = true;
    const key = requestId ?? crypto.randomUUID();
    const body = original ?? { date, cashBankAccountId: account, amountPaise: amount!, narration: narration.trim() || null };
    setRequestId(key);
    setOriginal(body);
    try { sessionStorage.setItem(paymentRequestKey(opening.operatorId, opening.trancheId), key); }
    catch { setStorageFailed(true); }
    pay.mutate({ body, key, recovery: !!requestId, epoch: context.current.epoch });
  };
  return (
    <Dialog
      title={`Pay ${t.name}`}
      description={`A draft payment voucher debits the JV ${t.kind === 'deposit' ? 'refundable deposit' : 'land advance'} ledger; attach the landowners’ receipt before submitting it.`}
      size="md"
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close}>Close</Button>
          {privateDraft && !waiting ? <Button variant="secondary" onClick={() => check.mutate(requestId)}>{requestId ? 'Check payment request' : 'Check payment account'}</Button>
            : !resolved && requestId && (!confirmedAbsent || paymentBlocked) && !waiting && <Button variant="secondary" onClick={() => check.mutate(requestId)}>Check payment request</Button>}
          {canSend && <Button icon={Banknote} disabled={!original && (!!bad || !account)} loading={pay.isPending} onClick={submit}>
            {requestId ? 'Retry payment request' : 'Create payment'}
          </Button>}
        </>
      }
    >
      <div className="space-y-3">
        {!resolved && !waiting && <ErrorBanner error={businessError ? pay.error : check.error ?? (!requestId ? pay.error : null)} shownBelow={privateDraft ? ['JV_PAYMENT_OPERATOR_CHANGED'] : undefined} />}
        {privateDraft ? <Callout tone="warning" title="You signed in as someone else"><p>{RECOVERY.keptHere}</p><p className="recovery">{RECOVERY.otherLogin('payment')}</p></Callout>
          : resolved ? (
          <Callout tone="success" title="Payment request found" action={<Link to="/vouchers/$id" params={{ id: resolved }} className="font-semibold underline">Open voucher</Link>}>
            Review the voucher and its current status before continuing.
          </Callout>
        ) : <>
          {waiting && <Callout role="status">{pay.isPending ? 'Saving the payment request…' : 'Checking the payment request…'}</Callout>}
          {requestId && !waiting && <Callout tone="warning" title={confirmedAbsent ? 'No voucher found for this request' : 'Payment result unconfirmed'}>
            {confirmedAbsent ? (paymentBlocked ? 'This tranche cannot take another payment. Close this dialog to inspect its payments and approval conditions.' : 'Retrying may create a draft voucher if the earlier request did not reach the server. Check the tranche payments before continuing.') : 'Check this request before creating another payment. You can close this dialog to inspect the tranche payments.'}
          </Callout>}
          {storageFailed && <Callout tone="warning">Keep this dialog open until the request is resolved. This browser could not keep its recovery reference.</Callout>}
          {showFields && <fieldset disabled={frozen} className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount" error={amount ? (bad ?? undefined) : undefined}>
              <MoneyInput aria-label="Amount" value={amount} onChange={setAmount} />
            </Field>
            <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Pay from" className="sm:col-span-2"><CashBankSelect value={account} onChange={setAccount} /></Field>
            <Field label="Narration (optional)" className="sm:col-span-2"><Input value={narration} maxLength={300} onChange={(e) => setNarration(e.target.value)} /></Field>
          </fieldset>}
        </>}
      </div>
    </Dialog>
  );
}

function AddApprovalDialog({ jv, onClose }: { jv: JvDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<JvApprovalKind>('other');
  const [label, setLabel] = useState('');
  const save = useMutation({
    mutationFn: () => api(`/api/jv/${jv.id}/approvals`, { method: 'POST', body: { kind, label: label.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: jvKey(jv.id) });
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success('Approval added to the checklist');
      onClose();
    },
  });
  return (
    <Dialog
      title="Add an approval"
      description="For a renewal, an NOC or anything else this parcel needs."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={kind === 'other' && !label.trim()} onClick={() => save.mutate()}>
            Add approval
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as JvApprovalKind)}>
            {JV_APPROVAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {JV_APPROVAL_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" hint={kind === 'other' ? 'e.g. Fire NOC, Airport height NOC' : 'Leave blank for the standard name'}>
          <Input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
