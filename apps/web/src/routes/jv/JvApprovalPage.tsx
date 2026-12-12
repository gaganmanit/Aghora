import { AUTHORITY_STATUS_LABEL, AUTHORITY_STATUSES, can, type AuthorityStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building, CalendarCheck, CalendarClock, CalendarDays, Hash, Save } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, Card, DetailList, DocPageSkeleton, Field, formatDate, Input, PageHeader, Select, Textarea, toast } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { orNull } from '../sales/form';
import { AuthorityBadge, SignOffBadge } from './parts';
import { JV_PATH, JV_ROOT, jvApprovalKey, type JvApprovalDetail } from './types';

const STEPS = { submit: 'Sent for sign-off', verify: 'Signed off by manager', approve: 'Signed off by owner', reject: 'Sent back', cancel: 'Sign-off revoked' };
const statusOf = (s: string) => (s === 'posted' ? 'approved' : s);

export function JvApprovalPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: jvApprovalKey(id), queryFn: () => api<JvApprovalDetail>(`/api/jv/approvals/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={JV_PATH} backLabel="All JV parcels" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <ApprovalView a={q.data} />;
}

function ApprovalView({ a }: { a: JvApprovalDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  const draft = a.status === 'draft';
  const canEdit = draft && can(me.role, 'jv.manage');
  const workflow = useWorkflowActions({
    docType: 'jv_approval',
    doc: a,
    attachmentInputId: fileInputId,
    labels: { submit: 'Send for sign-off', verify: 'Sign off', approve: 'Final sign-off', cancel: 'Revoke sign-off' },
    dialogs: { cancel: { title: 'Revoke this sign-off?', description: 'Tranches gated on it cannot be paid until it is signed off again. Payments already made stand.', confirm: 'Revoke', comment: true, required: true } },
    onDone: () => void qc.invalidateQueries({ queryKey: JV_ROOT }),
  });

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={`/jv/${a.agreement.id}`}>{a.agreement.name}</BackLink>}
        title={a.label}
        badge={<SignOffBadge status={a.status} />}
        meta={
          <>
            <Link to="/jv/$id" params={{ id: a.agreement.id }} className="font-medium text-slate-700 hover:text-blue-700 hover:underline">
              {a.agreement.code}
            </Link>
            {a.docNo && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Sign-off {a.docNo}
                  {a.status !== 'posted' && ' (revoked; kept for the new sign-off)'}
                </span>
              </>
            )}
          </>
        }
        actions={workflow.buttons}
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}
      <div className="-mt-1 mb-5 space-y-3 empty:hidden">
        {a.expired && (
          <Callout tone="danger" title={`Expired on ${formatDate(a.validUntil!)}`}>
            <p>Renew it with the authority; revoke the sign-off and record the renewal.</p>
          </Callout>
        )}
        {a.expiring && (
          <Callout tone="warning" title={`Expires in ${a.daysLeft} days`}>
            <p>Valid until {formatDate(a.validUntil!)}. Start the renewal now.</p>
          </Callout>
        )}
        {draft && a.authorityStatus !== 'granted' && a.authorityStatus !== 'not_required' && (
          <Callout tone="info" title="Not ready for sign-off">
            <p>Record it as granted (with its papers) or not required, then send it for sign-off. A manager signs off first and the owner gives the final sign-off.</p>
          </Callout>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          {canEdit ? (
            <AuthorityForm a={a} />
          ) : (
            <Card flush title="With the authority" actions={<AuthorityBadge status={a.authorityStatus} size="sm" />}>
              <DetailList
                columns={2}
                items={[
                  { label: 'Authority', icon: Building, value: a.authority ?? '—' },
                  { label: 'Reference no.', icon: Hash, value: a.refNo ?? '—' },
                  { label: 'Applied on', icon: CalendarDays, value: a.appliedOn ? formatDate(a.appliedOn) : '—' },
                  { label: 'Granted on', icon: CalendarCheck, value: a.grantedOn ? formatDate(a.grantedOn) : '—' },
                  { label: 'Valid until', icon: CalendarClock, value: a.validUntil ? formatDate(a.validUntil) : 'No expiry' },
                  a.notes && { label: 'Notes', value: <span className="font-normal whitespace-pre-wrap">{a.notes}</span>, wide: true },
                ]}
              />
            </Card>
          )}
          <Card title="Papers" description="The order, certificate or report itself; needed before sign-off when granted.">
            <AttachmentList files={a.attachments} empty="No papers attached yet." />
            {canEdit && (
              <div className="mt-3">
                <FileCapture docType="jv_approval" docId={a.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: jvApprovalKey(a.id) })} />
              </div>
            )}
          </Card>
        </div>
        <DocHistory title="Sign-off history" history={a.history} created={{ at: a.createdAt, by: a.createdByName }} stepLabels={STEPS} statusOf={statusOf} />
      </div>
    </div>
  );
}

function AuthorityForm({ a }: { a: JvApprovalDetail }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthorityStatus>(a.authorityStatus);
  const [authority, setAuthority] = useState(a.authority ?? '');
  const [refNo, setRefNo] = useState(a.refNo ?? '');
  const [appliedOn, setApplied] = useState(a.appliedOn ?? '');
  const [grantedOn, setGranted] = useState(a.grantedOn ?? '');
  const [validUntil, setValid] = useState(a.validUntil ?? '');
  const [notes, setNotes] = useState(a.notes ?? '');
  const body = { authorityStatus: status, authority: orNull(authority), refNo: orNull(refNo), appliedOn: orNull(appliedOn), grantedOn: orNull(grantedOn), validUntil: orNull(validUntil), notes: orNull(notes) };
  const dirty =
    body.authorityStatus !== a.authorityStatus ||
    body.authority !== a.authority ||
    body.refNo !== a.refNo ||
    body.appliedOn !== a.appliedOn ||
    body.grantedOn !== a.grantedOn ||
    body.validUntil !== a.validUntil ||
    body.notes !== a.notes;
  const bad =
    grantedOn && appliedOn && grantedOn < appliedOn ? { grantedOn: 'Cannot be before the application' } : validUntil && grantedOn && validUntil < grantedOn ? { validUntil: 'Cannot be before the grant' } : ({} as Record<string, string>);
  const save = useMutation({
    mutationFn: () => api<JvApprovalDetail>(`/api/jv/approvals/${a.id}`, { method: 'PATCH', body }),
    onSuccess: async (saved) => {
      qc.setQueryData(jvApprovalKey(a.id), saved);
      await qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success('Saved');
    },
  });
  return (
    <Card
      title="With the authority"
      description="Where this stands outside the company."
      footer={
        <div className="flex justify-end">
          <Button icon={Save} disabled={!dirty || Object.keys(bad).length > 0} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </div>
      }
    >
      <ErrorBanner error={save.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value as AuthorityStatus)}>
            {AUTHORITY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {AUTHORITY_STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Authority" hint="e.g. SDM Huzur, T&CP Bhopal, MP RERA">
          <Input value={authority} maxLength={120} onChange={(e) => setAuthority(e.target.value)} />
        </Field>
        <Field label="Reference / order no.">
          <Input value={refNo} maxLength={80} onChange={(e) => setRefNo(e.target.value)} />
        </Field>
        <Field label="Applied on">
          <Input type="date" value={appliedOn} onChange={(e) => setApplied(e.target.value)} />
        </Field>
        <Field label="Granted on" error={bad.grantedOn}>
          <Input type="date" value={grantedOn} onChange={(e) => setGranted(e.target.value)} />
        </Field>
        <Field label="Valid until" hint="Blank if it does not expire" error={bad.validUntil}>
          <Input type="date" value={validUntil} onChange={(e) => setValid(e.target.value)} />
        </Field>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </Card>
  );
}
