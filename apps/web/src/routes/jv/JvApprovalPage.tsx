import { AUTHORITY_STATUS_LABEL, AUTHORITY_STATUSES, can, type AuthorityStatus, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building, CalendarCheck, CalendarClock, CalendarDays, Hash, Save } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  BackLink,
  Button,
  Callout,
  Card,
  DetailList,
  DocPageSkeleton,
  Field,
  formatDate,
  Input,
  PageHeader,
  Select,
  Textarea,
  toast,
} from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { orNull } from '../sales/form';
import { AuthorityBadge, SignOffBadge } from './parts';
import { JV_PATH, JV_ROOT, jvApprovalKey, type JvApprovalDetail } from './types';

const STEPS = {
  submit: 'Sent for sign-off',
  verify: 'Signed off by manager',
  approve: 'Signed off by owner',
  reject: 'Sent back',
  cancel: 'Sign-off revoked',
};
const statusOf = (s: string) => (s === 'posted' ? 'approved' : s);

const privateFailure = (error: unknown) =>
  error instanceof ApiError && ([401, 403, 404].includes(error.status) || error.code === 'JV_OPERATOR_CHANGED');
const version = (a: JvApprovalDetail) => JSON.stringify([a.updatedAt, a.status, a.attachments.map((f) => f.id).sort()]);

export function JvApprovalPage({ id }: { id: string }) {
  const me = useMe().data;
  return me ? <ApprovalSession key={id} id={id} /> : <DocPageSkeleton />;
}
function ApprovalSession({ id }: { id: string }) {
  const me = useMe().data!,
    qc = useQueryClient();
  const [operator] = useState(me.id);
  const [openingRole] = useState(me.role);
  const [concealed, setConcealed] = useState(false);
  useEffect(() => {
    if (me.id !== operator || !me.active || me.role !== openingRole || me.role === 'supervisor') setConcealed(true);
  }, [me.id, me.active, me.role, operator, openingRole]);
  const checkActor = async () => {
    const token = getTokens()?.accessToken,
      generation = qc.getQueryState(ME_KEY)?.dataUpdateCount;
    const fresh = await api<SessionUser>('/api/me');
    const cached = qc.getQueryData<SessionUser>(ME_KEY);
    if (
      getTokens()?.accessToken !== token ||
      (generation !== qc.getQueryState(ME_KEY)?.dataUpdateCount &&
        (cached?.id !== fresh.id || cached?.role !== fresh.role || cached?.active !== fresh.active)) ||
      fresh.id !== operator ||
      !fresh.active ||
      fresh.role !== openingRole ||
      fresh.role === 'supervisor'
    ) {
      throw new ApiError(409, 'JV_OPERATOR_CHANGED', CONFLICT_MESSAGES.JV_OPERATOR_CHANGED);
    }
    return fresh;
  };
  const q = useQuery({
    queryKey: jvApprovalKey(id),
    refetchOnMount: 'always',
    retry: false,
    refetchOnWindowFocus: 'always',
    queryFn: async () => {
      try {
        await checkActor();
        const result = await api<JvApprovalDetail>(`/api/jv/approvals/${id}`, { cache: 'no-store' });
        if (result.id !== id || !Number.isFinite(Date.parse(result.updatedAt)))
          throw new ApiError(403, 'JV_OPERATOR_CHANGED', RECOVERY.notChecked('approval'));
        return result;
      } catch (error) {
        if (privateFailure(error)) setConcealed(true);
        throw error;
      }
    },
  });
  // Do not render another visit's cached approval until this visit has a successful read.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (q.isFetchedAfterMount && q.isSuccess) setOpened(true);
  }, [q.isFetchedAfterMount, q.isSuccess]);
  const handleError = (error: unknown) => {
    if (privateFailure(error)) setConcealed(true);
    if (error instanceof ApiError && error.code === 'JV_APPROVAL_CHANGED') void q.refetch();
  };
  const check = async () => {
    const result = await q.refetch();
    if (result.error) throw result.error;
    if (!result.data) throw new Error('Approval not available');
    setConcealed(false);
    return result.data;
  };
  if (!q.data || !opened)
    return q.error ? <DocLoadError error={q.error} backTo={JV_PATH} backLabel="All JV parcels" /> : <DocPageSkeleton />;
  return (
    <ApprovalView
      a={q.data}
      operator={operator}
      concealed={concealed || me.id !== operator || !me.active || me.role !== openingRole || me.role === 'supervisor'}
      unavailable={q.isFetching || !!q.error}
      error={q.error}
      check={check}
      checkActor={checkActor}
      onError={handleError}
    />
  );
}

function ReviewedActions({
  a,
  operator,
  fileInputId,
  onError,
}: {
  a: JvApprovalDetail;
  operator: string;
  fileInputId: string;
  onError: (error: unknown) => void;
}) {
  const qc = useQueryClient();
  const workflow = useWorkflowActions({
    docType: 'jv_approval',
    doc: a,
    attachmentInputId: fileInputId,
    reviewHeaders: { 'if-match': JSON.stringify(a.updatedAt), 'x-expected-operator-id': operator },
    labels: { submit: 'Send for sign-off', verify: 'Sign off', approve: 'Final sign-off', cancel: 'Revoke sign-off' },
    dialogs: {
      cancel: {
        title: 'Revoke this sign-off?',
        description: 'Tranches gated on it cannot be paid until it is signed off again. Payments already made stand.',
        confirm: 'Revoke',
        comment: true,
        required: true,
      },
    },
    onError,
    onDone: () => void qc.invalidateQueries({ queryKey: JV_ROOT }),
  });
  return (
    <div>
      {workflow.buttons}
      {workflow.feedback}
    </div>
  );
}

function ApprovalView({
  a,
  operator,
  concealed,
  unavailable,
  error,
  check,
  checkActor,
  onError,
}: {
  a: JvApprovalDetail;
  operator: string;
  concealed: boolean;
  unavailable: boolean;
  error: unknown;
  check: () => Promise<JvApprovalDetail>;
  checkActor: () => Promise<SessionUser>;
  onError: (error: unknown) => void;
}) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  const draft = a.status === 'draft';
  const canEdit = draft && can(me.role, 'jv.manage');
  const [dirty, setDirty] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const decisionError = (failure: unknown) => {
    if (failure instanceof ApiError && failure.code === 'JV_APPROVAL_CHANGED') setNeedsReview(true);
    onError(failure);
  };
  return (
    <div>
      {concealed && (
        <Callout
          title="Approval access needs checking"
          action={<Button onClick={() => void check().catch(setCheckError)}>Check saved approval</Button>}
        >
          {RECOVERY.keptHere}
          <ErrorBanner error={checkError} />
        </Callout>
      )}
      {!concealed && (
        <>
          <PageHeader
            eyebrow={<BackLink to={`/jv/${a.agreement.id}`}>{a.agreement.name}</BackLink>}
            title={a.label}
            badge={<SignOffBadge status={a.status} />}
            meta={
              <>
                <Link
                  to="/jv/$id"
                  params={{ id: a.agreement.id }}
                  className="font-medium text-slate-700 hover:text-blue-700 hover:underline"
                >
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
            actions={
              !dirty &&
              !needsReview &&
              !unavailable && (
                <ReviewedActions key={version(a) + operator} a={a} operator={operator} fileInputId={fileInputId} onError={decisionError} />
              )
            }
          />
          <ErrorBanner error={error} shownBelow={needsReview ? ['JV_APPROVAL_CHANGED'] : undefined} />
          <div className="-mt-1 mb-5 space-y-3 empty:hidden">
            {needsReview && (
              <Callout
                title="Approval changed"
                tone="warning"
                role="alert"
                action={
                  <Button variant="secondary" disabled={unavailable} onClick={() => setNeedsReview(false)}>
                    Continue after review
                  </Button>
                }
              >
                Your decision was not recorded. Check the current details and papers before deciding again.
              </Callout>
            )}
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
                <p>
                  Record it as granted (with its papers) or not required, then send it for sign-off. A manager signs off first and the owner
                  gives the final sign-off.
                </p>
              </Callout>
            )}
          </div>
        </>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          {dirty || canEdit ? (
            <AuthorityForm
              a={a}
              operator={operator}
              concealed={concealed}
              unavailable={unavailable}
              check={check}
              checkActor={checkActor}
              onError={onError}
              onDirty={setDirty}
            />
          ) : (
            !concealed && (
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
            )
          )}
          {!concealed && (
            <Card title="Papers" description="The order, certificate or report itself; needed before sign-off when granted.">
              <AttachmentList files={a.attachments} empty="No papers attached yet." />
              {canEdit && (
                <div className="mt-3">
                  <FileCapture
                    docType="jv_approval"
                    docId={a.id}
                    inputId={fileInputId}
                    onUploaded={() => void qc.invalidateQueries({ queryKey: jvApprovalKey(a.id) })}
                  />
                </div>
              )}
            </Card>
          )}
        </div>
        {!concealed && (
          <DocHistory
            title="Sign-off history"
            history={a.history}
            created={{ at: a.createdAt, by: a.createdByName }}
            stepLabels={STEPS}
            statusOf={statusOf}
          />
        )}
      </div>
    </div>
  );
}

type AuthorityValues = Pick<
  JvApprovalDetail,
  'authorityStatus' | 'authority' | 'refNo' | 'appliedOn' | 'grantedOn' | 'validUntil' | 'notes'
>;
const fields = {
  authorityStatus: 'Status',
  authority: 'Authority',
  refNo: 'Reference / order no.',
  appliedOn: 'Applied on',
  grantedOn: 'Granted on',
  validUntil: 'Valid until',
  notes: 'Notes',
} as const;
const values = (a: JvApprovalDetail): AuthorityValues =>
  Object.fromEntries(Object.keys(fields).map((key) => [key, a[key as keyof AuthorityValues]])) as AuthorityValues;
function AuthorityForm({
  a,
  operator,
  concealed,
  unavailable,
  check,
  checkActor,
  onError,
  onDirty,
}: {
  a: JvApprovalDetail;
  operator: string;
  concealed: boolean;
  unavailable: boolean;
  check: () => Promise<JvApprovalDetail>;
  checkActor: () => Promise<SessionUser>;
  onError: (error: unknown) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const qc = useQueryClient();
  const [base, setBase] = useState(a);
  const [body, setBody] = useState(() => values(a));
  const [review, setReview] = useState<JvApprovalDetail | null>(null);
  const [keep, setKeep] = useState<Partial<Record<keyof AuthorityValues, boolean>>>({});
  const [interrupted, setInterrupted] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const busy = useRef(false);
  const dirty = JSON.stringify(body) !== JSON.stringify(values(base));
  const stale = version(base) !== version(a) || interrupted;
  const bad =
    body.grantedOn && body.appliedOn && body.grantedOn < body.appliedOn
      ? { grantedOn: 'Cannot be before the application' }
      : body.validUntil && body.grantedOn && body.validUntil < body.grantedOn
        ? { validUntil: 'Cannot be before the grant' }
        : {};
  // A clean draft can advance to the read-only decision view. Keep local edits until the operator resolves them.
  useEffect(() => onDirty(dirty || interrupted), [dirty, interrupted, onDirty]);
  useEffect(() => {
    if (!dirty && !interrupted && !review && !unavailable && !concealed && stale) {
      setBase(a);
      setBody(values(a));
    }
  }, [a, dirty, interrupted, review, unavailable, concealed, stale]);
  const save = useMutation({
    mutationFn: async () => {
      await checkActor();
      return api<JvApprovalDetail>(`/api/jv/approvals/${base.id}`, {
        method: 'PATCH',
        headers: { 'if-match': JSON.stringify(base.updatedAt), 'x-expected-operator-id': operator },
        body,
      });
    },
    onSuccess: (saved) => {
      if (saved.id !== base.id || JSON.stringify(values(saved)) !== JSON.stringify(body)) {
        setInterrupted(true);
        return;
      }
      setBase(saved);
      setBody(values(saved));
      setInterrupted(false);
      setReview(null);
      qc.setQueryData(jvApprovalKey(base.id), saved);
      void qc.invalidateQueries({ queryKey: JV_ROOT });
      toast.success('Saved');
    },
    onError: (e) => {
      setInterrupted(true);
      setError(e);
      onError(e);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  async function inspect(adopt = false) {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setError(null);
    try {
      const current = await check();
      if (adopt && review && version(current) === version(review)) {
        const merged = values(current);
        if (current.status === 'draft') {
          for (const key of Object.keys(fields) as (keyof AuthorityValues)[]) if (keep[key]) Object.assign(merged, { [key]: body[key] });
        }
        setBase(current);
        setBody(merged);
        setReview(null);
        setInterrupted(false);
      } else {
        setReview(current);
        setKeep({});
      }
    } catch (e) {
      setError(e);
      onError(e);
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }
  if (concealed) return null;
  const blocked = unavailable || stale || a.status !== 'draft' || save.isPending || checking;
  return (
    <Card
      title="With the authority"
      description="Where this stands outside the company."
      footer={
        <div className="flex justify-end">
          <Button
            icon={Save}
            disabled={!dirty || blocked || Object.keys(bad).length > 0}
            loading={save.isPending}
            onClick={() => {
              if (busy.current || blocked) return;
              busy.current = true;
              setError(null);
              save.mutate();
            }}
          >
            Save
          </Button>
        </div>
      }
    >
      <ErrorBanner error={error} shownBelow={stale || a.status !== 'draft' ? ['JV_APPROVAL_CHANGED'] : undefined} />
      {(stale || a.status !== 'draft') && (
        <Callout
          title="Saved approval changed"
          action={
            <Button loading={checking} onClick={() => void inspect()}>
              Review saved approval
            </Button>
          }
        >
          Your entries are kept. Review the saved authority details and papers before continuing.
        </Callout>
      )}
      {review && (
        <section aria-label="Compare saved approval" className="my-3 space-y-3">
          <p>Current saved status: {review.status}</p>
          {(Object.keys(fields) as (keyof AuthorityValues)[]).map((key) => (
            <div key={key}>
              <p>
                {fields[key]} — Saved: {review[key] || '—'}
              </p>
              {body[key] !== base[key] && review.status === 'draft' && (
                <label>
                  <input type="checkbox" checked={!!keep[key]} onChange={(e) => setKeep((old) => ({ ...old, [key]: e.target.checked }))} />{' '}
                  Keep my change to {fields[key]}
                </label>
              )}
            </div>
          ))}
          <Button loading={checking} onClick={() => void inspect(true)}>
            {review.status === 'draft' ? 'Continue with reviewed changes' : 'Discard my edits and view saved approval'}
          </Button>
        </section>
      )}
      <fieldset disabled={save.isPending || checking || a.status !== 'draft'} className="grid gap-4 sm:grid-cols-2">
        <Field label="Status">
          <Select
            value={body.authorityStatus}
            onChange={(e) => setBody((old) => ({ ...old, authorityStatus: e.target.value as AuthorityStatus }))}
          >
            {AUTHORITY_STATUSES.map((status) => (
              <option key={status} value={status}>
                {AUTHORITY_STATUS_LABEL[status]}
              </option>
            ))}
          </Select>
        </Field>
        {(Object.keys(fields).filter((key) => key !== 'authorityStatus') as Exclude<keyof AuthorityValues, 'authorityStatus'>[]).map(
          (key) => (
            <Field
              key={key}
              label={fields[key]}
              error={key in bad ? bad[key as keyof typeof bad] : undefined}
              className={key === 'notes' ? 'sm:col-span-2' : undefined}
            >
              {key === 'notes' ? (
                <Textarea
                  rows={2}
                  value={body[key] ?? ''}
                  maxLength={1000}
                  onChange={(e) => setBody((old) => ({ ...old, [key]: orNull(e.target.value) }))}
                />
              ) : (
                <Input
                  value={body[key] ?? ''}
                  type={key.endsWith('On') || key === 'validUntil' ? 'date' : 'text'}
                  maxLength={key === 'refNo' ? 80 : 120}
                  onChange={(e) => setBody((old) => ({ ...old, [key]: orNull(e.target.value) }))}
                />
              )}
            </Field>
          ),
        )}
      </fieldset>
    </Card>
  );
}
