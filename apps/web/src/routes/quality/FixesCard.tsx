import { can, type Action, type RectificationSubject, RECOVERY } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { Hammer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { AttachmentList } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { DocLoadError } from '../../components/DocLoadError';
import { Button, Card, Dialog, Field, LoadingState, StatusBadge, Textarea } from '../../components/ui';
import { useWorkflowContext } from '../../components/WorkflowActions';
import { allowedActions, formatIstDateTime } from '../../workflow';
import { useRereadAfterRemount } from '../../remount';
import { FixRecoveryDialog } from './FixRecoveryDialog';
import { docKey, SNAGS_PATH, type Fix } from './types';

const SUBJECT = {
  snag: { api: '/api/snags', doc: 'snag' as const, word: 'snag' },
  dlp_ticket: { api: '/api/dlp-tickets', doc: 'dlp_ticket' as const, word: 'defect' },
};

/**
 * The fixes of a snag or DLP ticket: the one waiting to be checked (accept or send back), a
 * draft to finish (photos, then mark fixed), and earlier attempts that were sent back.
 */
export function FixesCard({ subject, subjectId, projectId, status, fixes }: { subject: RectificationSubject; subjectId: string; projectId: string; status: 'open' | 'fixed' | 'closed'; fixes: Fix[] }) {
  const me = useMe().data;
  const [recovery,setRecovery]=useState<{subject:RectificationSubject;subjectId:string;projectId:string;existingFixId?:string}>();
  const [review,setReview]=useState<ReviewPin>();
  const mayFix = !!me?.active && can(me.role, 'snags.manage') && (me.role !== 'supervisor' || me.projectIds.includes(projectId));
  const live = fixes.find((f) => f.status === 'draft' || f.status === 'submitted' || f.status === 'posted');
  const earlier = fixes.filter((f) => f !== live);
  return (
    <Card
      title="Repair"
      description={status === 'closed' ? 'Fix checked and accepted.' : status === 'fixed' ? 'Marked fixed: an owner or manager checks the after-photos.' : 'Record the repair with an after-photo, then mark it fixed.'}
      actions={
        status === 'open' &&
        !live &&
        mayFix && (
          <Button size="sm" icon={Hammer} onClick={() => {if(!recovery&&!review)setRecovery({subject,subjectId,projectId});}}>
            Record fix
          </Button>
        )
      }
      bodyClassName="space-y-4 p-4 md:p-5"
    >
      {live ? <FixItem key={`fix:${subject}:${subjectId}:${live.id}`} fix={live} subject={subject} subjectId={subjectId} projectId={projectId} onContinue={()=>{if(!recovery&&!review)setRecovery({subject,subjectId,projectId,existingFixId:live.id});}} onReview={pin=>{if(!recovery&&!review)setReview(pin);}} /> : <p className="text-sm text-slate-500">No repair recorded yet.</p>}
      {earlier.length > 0 && (
        <details className="group rounded-lg border border-slate-200">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-slate-700">Earlier attempts ({earlier.length})</summary>
          <ul className="space-y-3 border-t border-slate-200 p-3">
            {earlier.map((f) => (
              <li key={f.id} className="text-sm">
                <p className="text-slate-800">{f.note}</p>
                <p className="text-label text-slate-500">
                  {f.byName} · {formatIstDateTime(f.createdAt)} · <StatusBadge status={f.status} size="sm" />
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {recovery && <FixRecoveryDialog key={`recovery:${recovery.subject}:${recovery.subjectId}:${recovery.existingFixId??'new'}`} {...recovery} onClose={()=>setRecovery(undefined)}/>}
      {review && <RepairReviewDialog key={review.nonce} pin={review} onClose={()=>setReview(undefined)}/>}
    </Card>
  );
}

type RepairAction = Extract<Action, 'approve' | 'reject' | 'discard'>;
type RepairSubject = { id: string; projectId: string; status: string; updatedAt: string; assigneeName?: string | null; contractorName?: string | null; fixes: Fix[] };
type RepairDetail = Fix & { projectId: string; subjectType: RectificationSubject; subjectId: string; subject: RepairSubject };
type ReviewPin = { nonce: string; actorId: string; fix: Fix; subject: RectificationSubject; subjectId: string; projectId: string; subjectRevision?: string; action: RepairAction };
const validRevision = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const actorState = (actor?: SessionUser) => JSON.stringify(actor ? [actor.id, actor.active, actor.role, actor.projectIds] : null);
const actorChanged = () => new ApiError(409, 'RECTIFICATION_OPERATOR_CHANGED', RECOVERY.otherLogin('repair review'));
const wrongRepair = () => new ApiError(502, 'RECTIFICATION_IDENTITY', RECOVERY.notChecked('repair'));
const evidence = (fix: Fix) => JSON.stringify({ id: fix.id, createdBy: fix.createdBy, status: fix.status, note: fix.note, updatedAt: fix.updatedAt,
  files: fix.attachments.map(file => [file.id,file.filename,file.mime,file.size,file.uploadedBy,file.at]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))) });
const hardFailure = (error: unknown) => error instanceof ApiError && ([401,403,404].includes(error.status) || error.code === 'RECTIFICATION_OPERATOR_CHANGED');

function FixItem({ fix, subject, subjectId, projectId, onContinue, onReview }: { fix: Fix; subject: RectificationSubject; subjectId: string; projectId: string; onContinue:()=>void; onReview:(pin:ReviewPin)=>void }) {
  const ctx = useWorkflowContext(), qc = useQueryClient(), me = ctx.me;
  const lastBack = [...fix.history].reverse().find(h => h.action === 'reject');
  const actions = me?.active ? allowedActions({ docType:'rectification', role:me.role, userId:me.id, status:fix.status, createdBy:fix.createdBy,
    awaitingMe:fix.status==='submitted', ownerSelfApprove:ctx.ownerSelfApprove }).filter((action): action is RepairAction => action==='approve'||action==='reject'||action==='discard') : [];
  const mayContinue = !!me?.active && me.id === fix.createdBy && can(me.role,'snags.manage') && (me.role!=='supervisor'||me.projectIds.includes(projectId));
  const startReview = (action: RepairAction) => {
    if (!me) return;
    const source = qc.getQueryData<RepairSubject>(docKey(subject,subjectId));
    onReview({ nonce:crypto.randomUUID(), actorId:me.id, fix:structuredClone(fix), subject,subjectId,projectId,
      subjectRevision:validRevision(source?.updatedAt)?source.updatedAt:undefined, action });
  };
  return <div className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0"><p className="text-sm font-medium text-slate-900">{fix.note}</p><p className="text-label text-slate-500">{fix.byName} · {formatIstDateTime(fix.updatedAt)}</p></div>
      <StatusBadge status={fix.status==='submitted'?'fixed':fix.status==='posted'?'closed':fix.status} size="sm"/>
    </div>
    {fix.status==='draft' && lastBack?.comment && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Sent back: {lastBack.comment}</p>}
    <AttachmentList files={fix.attachments} empty="No after-photo."/>
    <div className="flex flex-wrap justify-end gap-2">
      {fix.status==='draft' && mayContinue && <Button size="sm" onClick={onContinue}>Continue repair</Button>}
      {actions.map(action=><Button key={action} size="sm" variant={action==='approve'?'primary':'danger-soft'} onClick={()=>startReview(action)}>{action==='approve'?'Accept fix':action==='reject'?'Not fixed':'Discard draft'}</Button>)}
    </div>
  </div>;
}

/** A review pins both the displayed evidence and its opening operator; refreshing never silently accepts changes. */
function RepairReviewDialog({pin,onClose}:{pin:ReviewPin;onClose:()=>void}) {
  const qc=useQueryClient(),ctx=useWorkflowContext(),me=ctx.me;
  const [comment,setComment]=useState(''),[missing,setMissing]=useState(false),[error,setError]=useState<unknown>();
  const [basis,setBasis]=useState({evidence:evidence(pin.fix),subjectRevision:pin.subjectRevision});
  const [held,setHeld]=useState(false),[proofInvalid,setProofInvalid]=useState(false),[privateReview,setPrivate]=useState(false),[writing,setWriting]=useState(false);
  const busy=useRef(false),mounted=useRef(true),epoch=useRef(0),authority=actorState(me),previous=useRef(authority);
  if(previous.current!==authority){previous.current=authority;epoch.current++;}
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++;};},[]);
  const eligible=(actor?:SessionUser)=>!!actor?.active && actor.id===pin.actorId && can(actor.role,'snags.manage') && (actor.role!=='supervisor'||actor.projectIds.includes(pin.projectId));
  useEffect(()=>{if(!eligible(me)){setPrivate(true);setHeld(true);}},[authority]);
  const observe=()=>{
    const started=epoch.current,token=getTokens()?.accessToken;let accepted=qc.getQueryState<SessionUser>(ME_KEY);
    const guard=()=>{const now=qc.getQueryState<SessionUser>(ME_KEY);if(!mounted.current||epoch.current!==started||getTokens()?.accessToken!==token||now?.data!==accepted?.data||now?.dataUpdateCount!==accepted?.dataUpdateCount)throw actorChanged();};
    const confirm=async()=>{guard();const actor=await api<SessionUser>('/api/me');guard();const changed=actorState(actor)!==actorState(accepted?.data);qc.setQueryData(ME_KEY,actor);accepted=qc.getQueryState<SessionUser>(ME_KEY);if(changed||!eligible(actor))throw actorChanged();};
    return{guard,confirm};
  };
  const validate=(record:RepairDetail)=>{
    if(!record||record.id!==pin.fix.id||record.createdBy!==pin.fix.createdBy||record.projectId!==pin.projectId||record.subjectId!==pin.subjectId||record.subjectType!==pin.subject
      ||!validRevision(record.updatedAt)||typeof record.note!=='string'||!Array.isArray(record.attachments)||!record.subject||record.subject.id!==pin.subjectId||record.subject.projectId!==pin.projectId
      ||!validRevision(record.subject.updatedAt)||!Array.isArray(record.subject.fixes)||!['draft','submitted','posted','cancelled'].includes(record.status))throw wrongRepair();
    const listed=record.subject.fixes.find(fix=>fix.id===record.id);
    if(record.status!=='cancelled'&&(!listed||evidence(listed)!==evidence(record)))throw wrongRepair();
    return record;
  };
  const readCurrent=async(witness=observe())=>{await witness.confirm();const record=validate(await api<RepairDetail>('/api/rectifications/'+pin.fix.id));witness.guard();await witness.confirm();return record;};
  const readKey=['rectification-review',pin.actorId,pin.fix.id,pin.nonce];
  const current=useQuery({queryKey:readKey,queryFn:()=>readCurrent(),enabled:eligible(me),retry:false,refetchOnWindowFocus:'always',gcTime:0});
  useRereadAfterRemount(readKey,current.refetch,eligible(me));
  useEffect(()=>{if(current.error&&hardFailure(current.error)){setPrivate(true);setHeld(true);}},[current.error]);
  const concealed=privateReview||!eligible(me);
  const shown=!concealed&&!proofInvalid&&!current.isFetching&&!current.isError?current.data:undefined;
  const supports=(record:RepairDetail)=>!!me&&allowedActions({docType:'rectification',role:me.role,userId:me.id,status:record.status,createdBy:record.createdBy,awaitingMe:record.status==='submitted',ownerSelfApprove:ctx.ownerSelfApprove}).includes(pin.action);
  const sameBasis=!!shown&&evidence(shown)===basis.evidence&&(!basis.subjectRevision||shown.subject.updatedAt===basis.subjectRevision);
  const ready=!!shown&&sameBasis&&supports(shown)&&!held&&!writing;
  const check=async()=>{
    if(busy.current||me?.id!==pin.actorId)return;
    busy.current=true;setError(undefined);
    try{const result=await current.refetch();if(result.error)throw result.error;if(!result.data||!mounted.current||!eligible(qc.getQueryData(ME_KEY)))throw actorChanged();setPrivate(false);setProofInvalid(false);setHeld(false);}
    catch(cause){if(mounted.current){setError(cause);if(hardFailure(cause))setPrivate(true);setHeld(true);}}
    finally{busy.current=false;}
  };
  const write=async()=>{
    if(busy.current||!ready||!shown)return;
    if(pin.action==='reject'&&!comment.trim()){setMissing(true);return;}
    busy.current=true;setWriting(true);setError(undefined);const reviewed=shown,witness=observe();
    try{
      const latest=await readCurrent(witness);
      if(evidence(latest)!==evidence(reviewed)||latest.subject.updatedAt!==reviewed.subject.updatedAt||latest.subject.status!==reviewed.subject.status){qc.setQueryData(readKey,latest);setHeld(true);return;}
      if(!supports(latest))throw new ApiError(409,'RECTIFICATION_CHANGED','This repair no longer supports this action. Check its current status.');
      witness.guard();
      const result=await api<RepairSubject>('/api/rectifications/'+pin.fix.id+'/'+pin.action,{method:'POST',headers:{'if-match':JSON.stringify(reviewed.updatedAt)},body:{...(comment.trim()?{comment:comment.trim()}:{}),expectedOperatorId:pin.actorId,expectedSubjectUpdatedAt:reviewed.subject.updatedAt,expectedAttachmentIds:reviewed.attachments.map(file=>file.id)}});
      witness.guard();await witness.confirm();
      const changed=result?.fixes?.find(fix=>fix.id===pin.fix.id),expected=pin.action==='approve'?'posted':pin.action==='reject'?'draft':'cancelled';
      if(!result||result.id!==pin.subjectId||result.projectId!==pin.projectId||!Array.isArray(result.fixes)||pin.action==='discard'&&changed||pin.action!=='discard'&&(!changed||changed.status!==expected||changed.createdBy!==pin.fix.createdBy))throw wrongRepair();
      qc.setQueryData(docKey(pin.subject,pin.subjectId),result);void qc.invalidateQueries({queryKey:['docs',pin.subject]});void qc.invalidateQueries({queryKey:['quality']});void qc.invalidateQueries({queryKey:['approvals']});onClose();
    }catch(cause){if(mounted.current){setError(cause);setHeld(true);setProofInvalid(true);if(hardFailure(cause))setPrivate(true);}}
    finally{busy.current=false;if(mounted.current)setWriting(false);}
  };
  const title=pin.action==='approve'?'Accept this fix?':pin.action==='reject'?'Not fixed?':'Discard this draft?';
  const confirmLabel=pin.action==='approve'?'Accept':pin.action==='reject'?'Send back':'Discard draft';
  return <Dialog title={title} size="md" onClose={()=>{if(!busy.current)onClose();}} footer={<>
    <Button variant="secondary" disabled={writing||current.isFetching} onClick={()=>{if(!busy.current)onClose();}}>Back</Button>
    <Button variant="secondary" disabled={writing||current.isFetching||me?.id!==pin.actorId} onClick={()=>void check()}>Check current repair</Button>
    <Button disabled={!ready} loading={writing} variant={pin.action==='approve'?'primary':'danger'} onClick={()=>void write()}>{confirmLabel}</Button>
  </>}>
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <ErrorBanner error={error||current.error} shownBelow={concealed?['RECTIFICATION_OPERATOR_CHANGED']:undefined}/>
      {concealed?<div><p>{RECOVERY.keptHere}</p><p className="recovery">{RECOVERY.otherLogin('repair review')}</p></div>:<>
        {current.isFetching&&<p>Checking the current repair…</p>}
        {shown&&<section aria-label="Current saved repair" className="space-y-3">
          <p className="font-medium">{shown.note}</p><p className="text-sm">Current repair status: {shown.status}</p>
          {(shown.subject.assigneeName||shown.subject.contractorName)&&<p className="text-sm">Current assignment: {shown.subject.assigneeName||shown.subject.contractorName}</p>}
          <AttachmentList files={shown.attachments} empty="No after-photo."/>
          {!sameBasis&&<p>The repair or its assignment changed. Review the current note and photos before continuing.</p>}
          {!sameBasis&&supports(shown)&&<Button variant="secondary" disabled={writing} onClick={()=>{setBasis({evidence:evidence(shown),subjectRevision:shown.subject.updatedAt});setHeld(false);setError(undefined);}}>Continue with reviewed repair</Button>}
          {!supports(shown)&&<p>This repair no longer supports this action. No further change has been sent.</p>}
        </section>}
        {pin.action!=='discard'&&<Field label={pin.action==='approve'?'Comment (optional)':'What is still wrong'} error={missing?'Enter a reason':undefined}><Textarea rows={3} maxLength={500} value={comment} onChange={event=>{setComment(event.target.value);setMissing(false);}} disabled={writing}/></Field>}
      </>}
    </div>
  </Dialog>;
}

/** /snags/fixes/$id (from the approvals inbox): opens the snag or ticket the fix belongs to. */
export function FixRedirectPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['doc', 'rectification', id], queryFn: () => api<{ subjectType: RectificationSubject; subjectId: string }>(`/api/rectifications/${id}`) });
  if (q.error) return <DocLoadError error={q.error} backTo={SNAGS_PATH} backLabel="Snags" />;
  if (!q.data) return <LoadingState />;
  return q.data.subjectType === 'snag' ? <Navigate to="/snags/$id" params={{ id: q.data.subjectId }} replace /> : <Navigate to="/handover/tickets/$id" params={{ id: q.data.subjectId }} replace />;
}
