import { bpsPct, can, formatINR, JV_APPROVAL_KINDS, JV_APPROVAL_LABEL, trancheInputSchema, type JvApprovalKind } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Banknote, CalendarDays, ChevronRight, FileText, FolderKanban, Lock, MapPin, Paperclip, Pencil, Plus, Ruler, Scale, Trash2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { BackLink, Button, Callout, Card, cn, DetailList, Dialog, DocPageSkeleton, Drawer, Field, formatDate, IconButton, Input, PageHeader, Select, StatusBadge, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from '../sales/CashBankSelect';
import { fieldErrors } from '../sales/form';
import { Meter } from '../sales/parts';
import { JvForm } from './JvForm';
import { AuthorityBadge, JvStatusBadge, SignOffBadge, TrancheBadge } from './parts';
import { trancheBody, trancheDraft, TrancheFields, type TrancheDraft } from './TrancheFields';
import { acres, JV_PATH, JV_ROOT, jvKey, type JvDetail, type Tranche } from './types';

const inr = (p: number) => formatINR(p).replace(/\.00$/, '');

export function JvDetailPage({ id }: { id: string }) {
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
                          {canPay && !closed && left > 0 && (
                            <Button size="sm" icon={t.blockedBy.length ? Lock : Banknote} variant={t.state === 'overdue' || t.state === 'due' ? 'primary' : 'secondary'} disabled={t.blockedBy.length > 0} onClick={() => setPaying(t)}>
                              Pay
                            </Button>
                          )}
                          {canManage && !closed && (
                            <>
                              <IconButton icon={Pencil} size="sm" label={`Edit ${t.name}`} onClick={() => setTranche(t)} />
                              {t.payments.length === 0 && <IconButton icon={Trash2} size="sm" label={`Remove ${t.name}`} onClick={() => remove.mutate(t)} />}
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
      {paying && <PayTrancheDialog t={paying} jvId={jv.id} onClose={() => setPaying(null)} />}
      {addingApproval && <AddApprovalDialog jv={jv} onClose={() => setAddingApproval(false)} />}
    </div>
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
  const body = trancheBody(t);
  const parsed = trancheInputSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const save = useMutation({
    mutationFn: () => (tranche ? api<JvDetail>(`/api/jv/tranches/${tranche.id}`, { method: 'PATCH', body }) : api<JvDetail>(`/api/jv/${jv.id}/tranches`, { method: 'POST', body })),
    onSuccess: async (saved) => {
      qc.setQueryData(jvKey(jv.id), saved);
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success(tranche ? 'Tranche saved' : 'Tranche added');
      onClose();
    },
  });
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
        <ErrorBanner error={save.error} />
        <TrancheFields idPrefix="tranche" value={t} onChange={setT} errors={errors} />
      </div>
    </Drawer>
  );
}

function PayTrancheDialog({ t, jvId, onClose }: { t: Tranche; jvId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const left = t.amountPaise - t.paidPaise - t.pendingPaise;
  const [amount, setAmount] = useState<number | null>(left);
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const [narration, setNarration] = useState('');
  const bad = !amount || amount <= 0 ? 'Enter the amount' : amount > left ? `At most ${formatINR(left)} is left` : null;
  const pay = useMutation({
    mutationFn: () => api(`/api/jv/tranches/${t.id}/pay`, { method: 'POST', body: { date, cashBankAccountId: account, amountPaise: amount, narration: narration.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: jvKey(jvId) });
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success('Payment voucher created for the accountant');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Pay ${t.name}`}
      description={`A draft payment voucher debits the JV ${t.kind === 'deposit' ? 'refundable deposit' : 'land advance'} ledger; attach the landowners’ receipt before submitting it.`}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Banknote} disabled={!!bad || !account} loading={pay.isPending} onClick={() => pay.mutate()}>
            Create payment
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={pay.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount" error={amount ? (bad ?? undefined) : undefined}>
            <MoneyInput value={amount} onChange={setAmount} />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Pay from" className="sm:col-span-2">
            <CashBankSelect value={account} onChange={setAccount} />
          </Field>
          <Field label="Narration (optional)" className="sm:col-span-2">
            <Input value={narration} maxLength={300} onChange={(e) => setNarration(e.target.value)} />
          </Field>
        </div>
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
