import { can, type RectificationSubject } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useRouter } from '@tanstack/react-router';
import { Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, Field, Textarea } from '../../components/ui';
import type { Attachment } from '../../workflow';
import { PhotoPicker } from '../site/parts';
import { docKey, type Fix } from './types';

const basePath = (subject: RectificationSubject) => subject === 'snag' ? '/api/snags' : '/api/dlp-tickets';
type Subject = { id: string; projectId: string; status: 'open' | 'fixed' | 'closed'; updatedAt: string; assigneeName?: string; contractorName?: string | null; fixes: Fix[] };
type Repair = Fix & { projectId: string; subjectType: RectificationSubject; subjectId: string; subject: Subject };
type Checked = { subject: Subject; repair?: Repair; files: Map<string, Attachment> };
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
const revision = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const cleanFilename = (name: string) => name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200) || 'file';
const hard = (error: unknown) => error instanceof ApiError && ([401, 403, 404].includes(error.status) || error.code === 'RECTIFICATION_OPERATOR_CHANGED');
const wrongRepair = () => new ApiError(409, 'RECTIFICATION_IDENTITY', 'The saved repair could not be confirmed. Your entries and photos are kept.');

const EXIT_REPAIR = 'Close this repair? Keep this form open to check and continue. Closing removes local photos and pending upload references. Saved repairs remain on the defect.';
function RepairNavigationGuard({ dirty, pending }: { dirty: boolean; pending: () => boolean }) {
  useBlocker({ shouldBlockFn: () => pending() || dirty && !window.confirm(EXIT_REPAIR), enableBeforeUnload: false });
  return null;
}

function LocalPhotoDownload({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => { const value = URL.createObjectURL(file); setUrl(value); return () => URL.revokeObjectURL(value); }, [file]);
  return <a href={url} download={file.name} className="block min-h-11 py-2 font-medium text-blue-800 underline break-all">Download {file.name}</a>;
}

/** No repair is inferred from matching business text. A returned exact ID stays pinned. */
export function FixRecoveryDialog({ subject, subjectId, projectId, existingFixId, onClose }: { subject: RectificationSubject; subjectId: string; projectId: string; existingFixId?: string; onClose: () => void }) {
  const qc = useQueryClient(), session = useMe(), router = useRouter({ warn: false });
  const key = docKey(subject, subjectId), path = basePath(subject) + '/' + subjectId;
  const [opening] = useState(() => ({ actorId: session.data!.id, subjectId, projectId, subject, existingFixId }));
  const isExisting = opening.existingFixId !== undefined;
  const [note, setNote] = useState(''), [photos, setPhotos] = useState<File[]>([]), [tried, setTried] = useState(false);
  const [basis, setBasis] = useState<Subject | undefined>(() => qc.getQueryData<Subject>(key));
  const [started, setStarted] = useState(isExisting), [knownId, setKnownId] = useState<string | undefined>(opening.existingFixId);
  const [savedAttachments, setSavedAttachments] = useState<Attachment[]>([]), [pendingAction, setPendingAction] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(isExisting), [privateDraft, setPrivateDraft] = useState(false);
  const [checked, setChecked] = useState<Checked>(), [done, setDone] = useState<'submitted' | 'posted'>();
  const known = useRef<{ id: string; updatedAt: string } | undefined>(isExisting ? { id: opening.existingFixId!, updatedAt: '' } : undefined), frozenNote = useRef<string | undefined>(undefined);
  const keys = useRef(new Map<File, string>()), attached = useRef(new Map<string, Attachment>());
  const busy = useRef(false), mounted = useRef(true), epoch = useRef(0), previouslyAllowed = useRef(true);
  const observed = useQuery({ queryKey: key, enabled: false, queryFn: () => api<Subject>(path) });
  const eligible = (actor?: SessionUser) => !!actor && actor.id === opening.actorId && actor.active && can(actor.role, 'snags.manage') && (actor.role !== 'supervisor' || actor.projectIds.includes(opening.projectId));
  const contextMatches = subject === opening.subject && subjectId === opening.subjectId && projectId === opening.projectId && existingFixId === opening.existingFixId;
  const allowed = contextMatches && eligible(session.data);
  if (previouslyAllowed.current !== allowed) { if (!allowed) epoch.current++; previouslyAllowed.current = allowed; }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (!allowed) { setPrivateDraft(true); setNeedsCheck(true); setChecked(undefined); } }, [allowed]);
  const concealed = privateDraft || !allowed;
  const photoKey = (file: File) => { let key = keys.current.get(file); if (!key) { key = crypto.randomUUID(); keys.current.set(file, key); } return key; };
  const unconfirmedPhotos = photos.filter(file => !attached.current.has(photoKey(file)));
  const hasLocalWork = done ? unconfirmedPhotos.length > 0 : photos.length > 0 || pendingAction || !isExisting && (!!note.trim() || started);
  useEffect(() => {
    if (!hasLocalWork) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [hasLocalWork]);
  const same = (version: number) => contextMatches && mounted.current && version === epoch.current && eligible(qc.getQueryData<SessionUser>(ME_KEY));
  const confirmActor = async (version: number) => {
    const before = qc.getQueryState<SessionUser>(ME_KEY), token = getTokens()?.accessToken;
    const actor = await api<SessionUser>('/api/me');
    const current = qc.getQueryState<SessionUser>(ME_KEY);
    // An older response must never replace a newer account, role or site assignment.
    if (!contextMatches || !mounted.current || version !== epoch.current || getTokens()?.accessToken !== token || current?.data !== before?.data || current?.dataUpdateCount !== before?.dataUpdateCount) {
      throw new ApiError(409, 'RECTIFICATION_OPERATOR_CHANGED', 'Return to the account that opened this repair and check the saved repair.');
    }
    qc.setQueryData(ME_KEY, actor);
    if (!same(version) || !eligible(actor)) throw new ApiError(409, 'RECTIFICATION_OPERATOR_CHANGED', 'Return to the account that opened this repair and check the saved repair.');
  };
  const verifySubject = (s: Subject): Subject => {
    if (!s || s.id !== opening.subjectId || s.projectId !== opening.projectId || !revision(s.updatedAt) || !Array.isArray(s.fixes)) throw wrongRepair();
    return s;
  };
  const verifyRepair = (r: Repair, id: string): Repair => {
    if (!r || r.id !== id || r.createdBy !== opening.actorId || r.projectId !== opening.projectId || r.subjectId !== opening.subjectId || r.subjectType !== opening.subject
      || typeof r.note !== 'string' || (frozenNote.current !== undefined && r.note !== frozenNote.current) || !revision(r.updatedAt) || !Array.isArray(r.attachments)) throw wrongRepair();
    verifySubject(r.subject);
    const inRegister = r.subject.fixes.find(f => f.id === id);
    if (r.status !== 'cancelled' && (!inRegister || inRegister.createdBy !== opening.actorId || inRegister.note !== r.note || inRegister.updatedAt !== r.updatedAt || inRegister.status !== r.status)) throw wrongRepair();
    return r;
  };

  const verifyAttachment = (a: Attachment, file: File) => {
    if (!a || !uuid(a.id) || a.uploadedBy !== opening.actorId || a.filename !== cleanFilename(file.name) || a.size !== file.size) throw wrongRepair();
    return a;
  };
  const failed = (error: unknown) => {
    if (!mounted.current) return;
    setNeedsCheck(true); setChecked(undefined);
    if (hard(error)) setPrivateDraft(true);
  };
  const check = useMutation({ retry: false, networkMode: 'always', mutationFn: async () => {
    const version = epoch.current; await confirmActor(version);
    const files = new Map<string, Attachment>();
    if (known.current) {
      const id = known.current.id;
      if (!uuid(id)) throw wrongRepair();
      for (const file of photos) {
        const nonce = photoKey(file);
        const reply = await api<{ attachment: Attachment | null }>('/api/files/requests/' + nonce + '?' + new URLSearchParams({ docType: 'rectification', docId: id, expectedOperatorId: opening.actorId }));
        if (reply.attachment) files.set(nonce, verifyAttachment(reply.attachment, file));
      }
      // Last read also verifies status after any in-flight attachment finished under its document lock.
      const repair = verifyRepair(await api<Repair>('/api/rectifications/' + id), id);
      if ([...files.values()].some(a => !repair.attachments.some(saved => saved.id === a.id))) throw wrongRepair();
      await confirmActor(version);
      return { version, result: { subject: repair.subject, repair, files } as Checked };
    }
    const current = verifySubject(await api<Subject>(path));
    await confirmActor(version);
    return { version, result: { subject: current, files } as Checked };
  }, onSuccess: ({ version, result }) => {
    if (!same(version)) return;
    setPrivateDraft(false); save.reset();
    const firstExistingRead = isExisting && frozenNote.current === undefined;
    if (result.repair) {
      if (firstExistingRead) { frozenNote.current = result.repair.note; setNote(result.repair.note); }
      setSavedAttachments(result.repair.attachments);
    }
    if (result.repair?.status === 'submitted' || result.repair?.status === 'posted') {
      // Only exact local request receipts can confirm selected photos. A status
      // change in another tab must not discard the remainder of this batch.
      attached.current = result.files; setPendingAction(false); setDone(result.repair.status); setChecked(undefined); refresh(result.subject);
    } else if (firstExistingRead && result.repair?.status === 'draft' && result.subject.status === 'open') {
      known.current = { id: result.repair.id, updatedAt: result.repair.updatedAt };
      setBasis(result.subject); attached.current = result.files; setNeedsCheck(false); setChecked(undefined); qc.setQueryData(key, result.subject);
    } else { setDone(undefined); setChecked(result); }
  }, onError: failed, onSettled: () => { busy.current = false; } });
  const refresh = (s: Subject) => {
    qc.setQueryData(key, s);
    void qc.invalidateQueries({ queryKey: ['docs', subject] });
    void qc.invalidateQueries({ queryKey: ['quality'] });
    void qc.invalidateQueries({ queryKey: ['approvals'] });
  };
  const save = useMutation({ retry: false, networkMode: 'always', mutationFn: async () => {
    const version = epoch.current;
    await confirmActor(version);
    const current = verifySubject(await api<Subject>(path));
    if (!same(version)) throw new ApiError(409, 'RECTIFICATION_OPERATOR_CHANGED', 'Check this repair from its opening account.');
    if (!basis || current.updatedAt !== basis.updatedAt || current.status !== 'open') throw new ApiError(409, 'RECTIFICATION_SUBJECT_CHANGED', 'The defect changed. Check the saved repair and review its current assignment before continuing.');
    if (!known.current) {
      if (started) throw wrongRepair();
      frozenNote.current = note.trim();
      // Set synchronously before sending so an interrupted reply never causes another creation.
      setStarted(true); setPendingAction(true);
      const created = await api<Subject & { createdFixId: string }>(path + '/fixes', { method: 'POST', body: { note: frozenNote.current, expectedOperatorId: opening.actorId, expectedSubjectUpdatedAt: basis.updatedAt } });
      if (!uuid(created.createdFixId)) throw wrongRepair();
      // Retain the exact returned ID even when the rest of the reply cannot yet be verified.
      known.current = { id: created.createdFixId, updatedAt: '' }; setKnownId(created.createdFixId);
      const saved = verifySubject(created), fix = saved.fixes.find(f => f.id === created.createdFixId);
      if (!fix || fix.createdBy !== opening.actorId || fix.note !== frozenNote.current || fix.status !== 'draft' || !revision(fix.updatedAt)) throw wrongRepair();
      known.current.updatedAt = fix.updatedAt;
    } else {
      const saved = verifyRepair(await api<Repair>('/api/rectifications/' + known.current.id), known.current.id);
      if (saved.status !== 'draft' || saved.updatedAt !== known.current.updatedAt) throw new ApiError(409, 'RECTIFICATION_CHANGED', 'This repair changed. Check its saved status before continuing.');
    }
    await confirmActor(version);
    const id = known.current.id;
    for (const file of photos) {
      const nonce = photoKey(file);
      if (attached.current.has(nonce)) continue;
      await confirmActor(version);
      setPendingAction(true);
      const result = await uploadAttachment('rectification', id, file, nonce, opening.actorId);
      attached.current.set(nonce, verifyAttachment(result, file));
    }
    await confirmActor(version);
    setPendingAction(true);
    const expectedAttachmentIds = [...new Set([...savedAttachments, ...attached.current.values()].map(file => file.id))];
    const result = verifySubject(await api<Subject>('/api/rectifications/' + id + '/submit', {
      method: 'POST', headers: { 'if-match': JSON.stringify(known.current.updatedAt) },
      body: { expectedOperatorId: opening.actorId, expectedSubjectUpdatedAt: basis.updatedAt, expectedAttachmentIds },
    }));
    const fixed = result.fixes.find(f => f.id === id);
    if (!fixed || fixed.createdBy !== opening.actorId || fixed.note !== frozenNote.current || fixed.status !== 'submitted') throw wrongRepair();
    await confirmActor(version);
    return { version, result };
  }, onSuccess: ({ version, result }) => {
    if (!same(version)) return;
    setPendingAction(false); setDone('submitted'); refresh(result);
  }, onError: failed, onSettled: () => { busy.current = false; } });
  const working = save.isPending || check.isPending;
  const backgroundChanged = !!basis && !!observed.data && (observed.data.id !== opening.subjectId || observed.data.projectId !== opening.projectId || observed.data.updatedAt !== basis.updatedAt);
  const blocked = concealed || needsCheck || !!checked || !basis || !revision(basis.updatedAt) || backgroundChanged || !!session.error || !!observed.error || observed.isFetching;
  const checkSaved = () => { if (!busy.current) { busy.current = true; check.mutate(); } };
  const initiallyChecked = useRef(false);
  useEffect(() => {
    if (isExisting && !initiallyChecked.current) { initiallyChecked.current = true; checkSaved(); }
  }, [opening.existingFixId]);
  const responseError = check.error || save.error;
  const visibleError = responseError instanceof TypeError ? new ApiError(0, 'REPAIR_RESPONSE_INTERRUPTED', 'The repair response was interrupted.') : responseError;
  const close = () => { if (!busy.current && (!hasLocalWork || window.confirm(EXIT_REPAIR))) onClose(); };
  return <>{router && <RepairNavigationGuard dirty={hasLocalWork} pending={() => busy.current} />}<Dialog title={concealed ? 'Repair account review' : 'Record the fix'} description={concealed ? undefined : 'Record the repair and after-photos. An owner or manager checks the submitted repair.'} icon={Wrench} onClose={close} size="md" footer={<>
    <Button variant="secondary" onClick={close} disabled={working}>Close</Button>
    {(!done || unconfirmedPhotos.length > 0 || concealed) && (blocked || save.error || check.error || !!done) && <Button variant="secondary" onClick={checkSaved} loading={check.isPending} disabled={save.isPending}>Check saved repair</Button>}
    {!done && !concealed && !checked && <Button loading={save.isPending} disabled={blocked || working || started && !knownId} onClick={() => {
      setTried(true); if (busy.current || blocked || !note.trim() || !photos.length && !savedAttachments.length) return;
      busy.current = true; save.mutate();
    }}>Mark fixed</Button>}
  </>}>
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <ErrorBanner error={visibleError} />
      {concealed ? <Callout title="Repair account needs review">Your entries and photos are kept privately. Return to the account that opened this repair and check the saved repair.</Callout> : <>
        {done ? <>
          <Callout tone="success">{done === 'submitted' ? 'Repair submitted for checking.' : 'Repair accepted.'}</Callout>
          {unconfirmedPhotos.length > 0 && <section aria-label="Unconfirmed local repair photos" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <p>These selected photos are not confirmed on this repair. Download them before closing this form.</p>
            {unconfirmedPhotos.map((file, index) => <LocalPhotoDownload key={index} file={file} />)}
            <Button variant="secondary" disabled={working} onClick={() => {
              if (!window.confirm('Discard unconfirmed local photos? Saved repair evidence will stay.')) return;
              setPhotos([]); keys.current.clear(); attached.current.clear();
            }}>Discard local photos</Button>
          </section>}
        </> : <>
          {(blocked || save.error) && !checked && <Callout tone="warning">Your entries and photos are kept in this open form. Check the saved repair before continuing.</Callout>}
          {checked && <Callout title="Saved repair checked">
            {!knownId && started ? <p>The creation response was not confirmed. Review the saved repair on the defect. This form will not attach photos to an unidentified repair.</p>
              : checked.repair && checked.repair.status !== 'draft' ? <p>This repair is no longer a draft. Your local photos are kept.</p>
              : checked.subject.status !== 'open' ? <p>The defect is no longer open. Your entries and photos are kept.</p>
              : <>
                <p>{basis?.updatedAt !== checked.subject.updatedAt ? 'The defect changed. Review its current assignment before continuing.' : checked.repair ? 'The same repair draft can be continued. No changes have been sent.' : 'The current defect is checked. No repair has been created.'}</p>
                {(checked.subject.assigneeName || checked.subject.contractorName) && <p>Current assignment: {checked.subject.assigneeName || checked.subject.contractorName}</p>}
                <Button variant="secondary" className="mt-3" onClick={() => {
                  if (!allowed || busy.current) return;
                  setBasis(checked.subject); attached.current = checked.files;
                  if (checked.repair) known.current = { id: checked.repair.id, updatedAt: checked.repair.updatedAt };
                  qc.setQueryData(key, checked.subject); setChecked(undefined); setNeedsCheck(false); check.reset(); save.reset();
                }}>Continue checked repair</Button>
              </>}
          </Callout>}
          {savedAttachments.length > 0 && <section aria-label="Saved repair photos"><AttachmentList files={savedAttachments} /></section>}
          <fieldset disabled={working || needsCheck || !!checked || started && !knownId} className="space-y-4">
            <Field label="What was done" hint={started ? 'Saved with this repair.' : undefined} error={tried && !note.trim() ? 'Describe the repair' : undefined}><Textarea readOnly={started} rows={3} maxLength={500} value={note} placeholder="e.g. Re-grouted joints, replaced 2 cracked tiles" onChange={e => setNote(e.target.value)} /></Field>
            <PhotoPicker files={photos} onChange={setPhotos} uploaded={photos.findIndex(file => !attached.current.has(photoKey(file))) < 0 ? photos.length : photos.findIndex(file => !attached.current.has(photoKey(file)))} required={!savedAttachments.length} invalid={tried && !photos.length && !savedAttachments.length} hint="After the repair" />
          </fieldset>
        </>}
      </>}
    </div>
  </Dialog></>;
}
