import { can, RECOVERY } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, MapPin, MapPinOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Button, Card, Spinner } from '../../components/ui';
import { currentPosition } from '../../geolocation';
import type { Attachment } from '../../workflow';
import type { AttendanceDayRecord } from './types';

const dayKey = (projectId: string, date: string, actorId?: string) => ['attendance-day', projectId, date, actorId] as const;
const accessKey = (projectId: string, date: string, actorId?: string) => ['group-photo-access', projectId, date, actorId] as const;
type Day = AttendanceDayRecord & { outsideGeofence?: boolean; distanceM?: number | null };
type Batch = {
  projectId: string; date: string; operatorId: string; files: File[]; next: number;
  dayId?: string; attempted?: number; skipSaved?: boolean; rejected?: boolean;
  phase: 'working' | 'check' | 'ready'; message?: string;
};
const eligible = (u: SessionUser | undefined, b: Pick<Batch, 'operatorId' | 'projectId'>) => !!u?.active && u.id === b.operatorId && can(u.role, 'attendance.mark') && (u.role !== 'supervisor' || u.projectIds.includes(b.projectId));
const denied = (e: unknown) => e instanceof ApiError && [401, 403, 404].includes(e.status);

/** Keep unsent camera files in the open form. Only an explicit check can resolve an interrupted upload. */
type GroupPhotoProps = { projectId: string; date: string; canMark: boolean };
export function GroupPhoto(props: GroupPhotoProps) { return useGroupPhotoWork(props).content; }

/** The attendance parent owns this hook so changing its keyed mark editor cannot lose camera files. */
export function useGroupPhotoWork({ projectId, date, canMark }: GroupPhotoProps) {
  const qc = useQueryClient(), me = useMe(), inputId = useId();
  const batch = useRef<Batch | null>(null), busy = useRef(false), fileKeys = useRef(new WeakMap<File, string>());
  const [, render] = useState(0), [working, setWorking] = useState(false), [replacing, setReplacing] = useState(false);
  const alive = useRef(true), version = useRef(0), accountCleared = useRef(false);
  if (batch.current && me.data?.id && me.data.id !== batch.current.operatorId) {
    batch.current = null; version.current++; accountCleared.current = true; fileKeys.current = new WeakMap();
  }
  const signature = JSON.stringify([projectId, date, canMark, me.data?.id, me.data?.active, me.data?.role, me.data?.projectIds]);
  const last = useRef(signature);
  if (last.current !== signature) { last.current = signature; version.current++; if (batch.current) { batch.current.phase = 'check'; batch.current.skipSaved = false; } }
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const redraw = () => { if (alive.current) render(n => n + 1); };
  const concealSaved = (error: unknown, site: string, dayDate: string, actorId?: string) => {
    if (!denied(error)) return;
    qc.setQueryData(accessKey(site,dayDate,actorId),true);
    qc.getQueryCache().find({queryKey:dayKey(site,dayDate,actorId),exact:true})?.setState({data:undefined,dataUpdatedAt:0});
  };
  const q = useQuery({ queryKey: dayKey(projectId, date, me.data?.id), enabled: !!projectId && !!me.data, refetchOnWindowFocus: 'always', queryFn: async () => {
    try {
      const result = await api<{ day: Day | null }>(`/api/projects/${projectId}/attendance/${date}/day`);
      if (result.day && (result.day.projectId !== projectId || result.day.date !== date)) throw new Error('The saved attendance day does not match this site and date.');
      qc.removeQueries({queryKey:accessKey(projectId,date,me.data?.id),exact:true});
      return result;
    } catch(error) { concealSaved(error,projectId,date,me.data?.id); throw error; }
  } });
  const b = batch.current;
  const sameContext = (candidate: Batch) => candidate.projectId === projectId && candidate.date === date && canMark && eligible(qc.getQueryData<SessionUser>(ME_KEY), candidate);
  const allowed = b ? sameContext(b) : !!me.data && canMark && eligible(me.data, { operatorId: me.data.id, projectId });
  const mayRead = !!me.data?.active && (me.data.role !== 'supervisor' || me.data.projectIds.includes(projectId));
  const accessDenied = denied(q.error) || qc.getQueryData<boolean>(accessKey(projectId,date,me.data?.id)) === true;
  const day = accessDenied || !mayRead || (b && !allowed) ? null : q.data?.day ?? null;
  const photos = day?.attachments ?? [];
  const open = day?.open ?? true;
  useEffect(() => {
    concealSaved(q.error,projectId,date,me.data?.id);
    if (q.error && batch.current) { batch.current.phase = 'check'; batch.current.skipSaved = false; redraw(); }
  }, [q.error,projectId,date,me.data?.id,qc]);
  const ensure = async (candidate: Batch, epoch: number) => {
    if (!alive.current || batch.current !== candidate || version.current !== epoch || !sameContext(candidate)) throw new Error('Go back to the same site and day, signed in as the person who took these photos. Then check the group photos again.');
    const previous = qc.getQueryData<SessionUser>(ME_KEY);
    const fresh = await api<SessionUser>('/api/me');
    if (qc.getQueryData(ME_KEY) === previous) qc.setQueryData(ME_KEY, fresh);
    if (!alive.current || batch.current !== candidate || version.current !== epoch || !sameContext(candidate) || !eligible(fresh, candidate)) throw new Error(RECOVERY.loginOrAccessChanged('group photo'));
  };
  const readDay = async (candidate: Batch, epoch: number) => {
    await ensure(candidate, epoch);
    let result: {day: Day | null};
    try { result = await api<{day: Day | null}>(`/api/projects/${candidate.projectId}/attendance/${candidate.date}/day`); }
    catch(error) { concealSaved(error,candidate.projectId,candidate.date,candidate.operatorId); throw error; }
    await ensure(candidate, epoch);
    if (result.day && (result.day.projectId !== candidate.projectId || result.day.date !== candidate.date || (candidate.dayId && result.day.id !== candidate.dayId))) throw new Error('The saved attendance day has changed. Keep these photos for review.');
    if (!result.day && candidate.dayId) throw new Error(RECOVERY.notChecked('attendance day'));
    qc.removeQueries({queryKey:accessKey(candidate.projectId,candidate.date,candidate.operatorId),exact:true});
    qc.setQueryData(dayKey(candidate.projectId, candidate.date,candidate.operatorId), result);
    return result.day;
  };
  const key = (file: File) => { let id = fileKeys.current.get(file); if (!id) { id = crypto.randomUUID(); fileKeys.current.set(file, id); } return id; };
  const run = async (candidate: Batch) => {
    if (busy.current) return;
    busy.current = true; setWorking(true); candidate.phase = 'working'; candidate.message = undefined; redraw();
    const epoch = version.current;
    try {
      const saved = await readDay(candidate, epoch);
      if (saved && !saved.open) throw new Error('This attendance day is no longer open for photos.');
      if (!candidate.dayId) {
        if (saved) candidate.dayId = saved.id;
        else {
          const pos = await currentPosition();
          await ensure(candidate, epoch);
          const result = await api<{day: Day}>(`/api/projects/${candidate.projectId}/attendance/${candidate.date}/day`, {method: 'POST', body: {...(pos ?? {}), expectedOperatorId: candidate.operatorId}});
          if (result.day.projectId !== candidate.projectId || result.day.date !== candidate.date) throw new Error('The opened attendance day does not match these photos.');
          candidate.dayId = result.day.id;
          await ensure(candidate, epoch);
        }
      }
      if (candidate.skipSaved) { candidate.next++; candidate.attempted = undefined; candidate.skipSaved = false; }
      while (candidate.next < candidate.files.length) {
        await ensure(candidate, epoch);
        const f = candidate.files[candidate.next]!;
        candidate.attempted = candidate.next;
        // The upload key stays the picked file's, so a retry of a shrunk copy is the same upload.
        const attachment = await uploadAttachment('attendance_day', candidate.dayId!, await shrinkPhoto(f), key(f), candidate.operatorId);
        // A late result must not publish saved evidence into a changed operator's view.
        await ensure(candidate, epoch);
        if (attachment.uploadedBy !== candidate.operatorId) throw new Error(RECOVERY.unexpectedReply('group photo'));
        candidate.next++; candidate.attempted = undefined; candidate.rejected = false;
      }
      batch.current = null;
    } catch (error) {
      candidate.phase = 'check'; candidate.skipSaved = false;
      candidate.rejected = error instanceof ApiError && [413, 415, 422].includes(error.status) && candidate.attempted !== undefined;
      candidate.message = error instanceof Error ? error.message : RECOVERY.notChecked('group photos');
    } finally {
      busy.current = false; if (alive.current) { setWorking(false); redraw(); }
      void qc.invalidateQueries({queryKey: dayKey(candidate.projectId, candidate.date,candidate.operatorId)});
    }
  };
  const check = async () => {
    const candidate = batch.current; if (!candidate || busy.current) return;
    busy.current = true; setWorking(true); candidate.phase = 'check'; candidate.skipSaved = false; candidate.message = undefined; redraw();
    const epoch = version.current;
    try {
      const saved = await readDay(candidate, epoch);
      if (saved && !saved.open) throw new Error('This attendance day is no longer open for photos.');
      if (saved) candidate.dayId = saved.id;
      if (candidate.attempted !== undefined && candidate.dayId) {
        const file = candidate.files[candidate.attempted]!;
        const query = new URLSearchParams({docType: 'attendance_day', docId: candidate.dayId, expectedOperatorId: candidate.operatorId});
        const found = await api<{attachment: Attachment | null}>(`/api/files/requests/${key(file)}?${query}`);
        await ensure(candidate, epoch);
        if (found.attachment) {
          if (found.attachment.uploadedBy !== candidate.operatorId || !saved?.attachments.some(a => a.id === found.attachment!.id)) throw new Error('The saved photo is not yet confirmed on this attendance day. Check again.');
          candidate.skipSaved = true; candidate.rejected = false;
        }
      }
      candidate.phase = 'ready'; candidate.message = candidate.skipSaved ? 'The interrupted photo is saved. Continue to finish the remaining photos.' : candidate.rejected ? 'This photo was rejected. Replace it before continuing.' : 'The original attendance day has been checked. Continue to upload the remaining photos.';
    } catch (error) { candidate.phase = 'check'; candidate.skipSaved = false; candidate.message = error instanceof Error ? error.message : 'The attendance day could not be checked.'; }
    finally { busy.current = false; if (alive.current) {setWorking(false); redraw();} }
  };
  const select = (files: File[]) => {
    if (!files.length || busy.current || !me.data || !allowed || q.error || !open) return;
    if (batch.current) {
      const candidate = batch.current;
      if (!replacing || candidate.phase !== 'ready' || !candidate.rejected) return;
      candidate.files.splice(candidate.next, 1, ...files);
      candidate.attempted = undefined; candidate.rejected = false; setReplacing(false);
      void run(candidate); return;
    }
    accountCleared.current = false;
    const candidate: Batch = {projectId,date,operatorId:me.data.id,files,next:0,dayId:day?.id,phase:'working'};
    batch.current = candidate; redraw(); void run(candidate);
  };
  const discard = (ask = true) => {
    if (!batch.current) return true;
    if (busy.current) return false;
    if (ask && !window.confirm('Discard the remaining selected group photos? Photos already saved will stay.')) return false;
    batch.current = null; version.current++; setReplacing(false); redraw(); return true;
  };
  const confirmLeave = () => !batch.current || !busy.current && window.confirm('You have unconfirmed or unsent group photos. Leave and discard the remaining selected files? Photos already saved will stay.');
  const content = q.isPending && !b && !accountCleared.current || !canMark && !photos.length && !b && !accountCleared.current ? null : <Card title="Group photo" description={photos.length ? undefined : 'Optional: one photo of the day’s labour at the site.'}
    actions={day?.outsideGeofence ? <span className="inline-flex items-center gap-1 text-label text-amber-900"><MapPinOff className="size-3" aria-hidden="true"/> Taken outside the site{day.distanceM != null ? ` (${day.distanceM} m)` : ''}</span> : day?.lat != null ? <span className="inline-flex items-center gap-1 text-label text-slate-500"><MapPin className="size-3.5" aria-hidden="true"/> At the site</span> : undefined}
    bodyClassName="space-y-3 p-4 md:p-5">
    <ErrorBanner error={q.error}/>
    {accountCleared.current && <p role="status" className="text-sm text-slate-600">Unsent group photos were removed because someone else signed in. Photos that were already saved are still on their day.</p>}
    {(q.isError || accessDenied) && <Button variant="secondary" disabled={q.isFetching || working} onClick={()=>void q.refetch()}>Retry group photo access</Button>}
    {!!photos.length && <AttachmentList files={photos}/>}
    {b && <section aria-label="Group photo recovery" aria-live="polite" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm break-words">
      <p className="font-medium">{working ? 'Checking or uploading group photos…' : 'Group photos need checking'}</p>
      <p>{b.message ?? (!allowed ? 'Go back to the same site and day, signed in as the person who took these photos. Then check the group photos again.' : 'Your selected photos are kept while this page stays open.')}</p>
      <ul className="space-y-1">{b.files.slice(b.next).map((file,index)=><li key={index} className="break-all">{file.name}</li>)}</ul>
      <p className="text-label">Keep this page open until the photos are confirmed. Reloading or leaving loses unsent photos.</p>
      <Button variant="secondary" disabled={working || !allowed} onClick={()=>void check()}>Check group photos</Button>
      {b.phase==='ready' && allowed && !b.rejected && <Button disabled={working} onClick={()=>void run(b)}>Continue group photos</Button>}
      {b.phase==='ready' && allowed && b.rejected && <Button variant="secondary" disabled={working} onClick={()=>setReplacing(true)}>Replace rejected photo</Button>}
      <Button variant="secondary" disabled={working} onClick={()=>discard()}>Discard remaining group photos</Button>
    </section>}
    {(!b || replacing) && allowed && open && <label htmlFor={inputId} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3">
      <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600"><Camera className="size-4" aria-hidden="true"/></span>
      <span className="text-sm"><span className="block font-medium">{photos.length?'Add another photo':'Take the group photo'}</span><span className="block text-label text-slate-500">Your position is recorded with it</span></span>
      <input id={inputId} type="file" aria-label="Group photos" accept="image/*" capture="environment" multiple className="sr-only" disabled={working || !!q.error} onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';select(files);}}/>
    </label>}
    {working && <Spinner/>}
    {!open && !photos.length && <p className="text-sm text-slate-500">No photo was taken this day.</p>}
  </Card>;
  return {content,pending:!!b,working:!!b && working,confirmLeave,discard};
}
