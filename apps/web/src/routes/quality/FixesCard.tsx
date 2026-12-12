import { can, type RectificationSubject } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { Hammer, Wrench } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture, uploadAttachment } from '../../components/Attachments';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Dialog, Field, LoadingState, StatusBadge, Textarea, toast } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { formatIstDateTime } from '../../workflow';
import { PhotoPicker } from '../site/parts';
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
  const me = useMe().data!;
  const [starting, setStarting] = useState(false);
  const mayFix = can(me.role, 'snags.manage') && (me.role !== 'supervisor' || me.projectIds.includes(projectId));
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
          <Button size="sm" icon={Hammer} onClick={() => setStarting(true)}>
            Record fix
          </Button>
        )
      }
      bodyClassName="space-y-4 p-4 md:p-5"
    >
      {live ? <FixItem fix={live} subject={subject} subjectId={subjectId} /> : <p className="text-sm text-slate-500">No repair recorded yet.</p>}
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
      {starting && <StartFixDialog subject={subject} subjectId={subjectId} onClose={() => setStarting(false)} />}
    </Card>
  );
}

function FixItem({ fix, subject, subjectId }: { fix: Fix; subject: RectificationSubject; subjectId: string }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const key = docKey(SUBJECT[subject].doc, subjectId);
  const lastBack = [...fix.history].reverse().find((h) => h.action === 'reject');
  const { buttons, feedback } = useWorkflowActions({
    docType: 'rectification',
    doc: fix,
    awaitingMe: fix.status === 'submitted',
    size: 'sm',
    labels: { submit: 'Mark fixed', approve: 'Accept fix', reject: 'Not fixed' },
    attachmentInputId: `fix-${fix.id}`,
    attachmentHint: { title: 'Add a photo of the finished repair', body: 'An after-photo is needed before it can be marked fixed.' },
    dialogs: {
      approve: { title: 'Accept this fix?', description: `The ${SUBJECT[subject].word} is closed.`, label: 'Comment (optional)', confirm: 'Accept', comment: true, required: false },
      reject: { title: 'Not fixed?', description: 'It goes back to the person who recorded it to redo.', label: 'What is still wrong', confirm: 'Send back', comment: true },
    },
    onDone: () => {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['docs', SUBJECT[subject].doc] });
      void qc.invalidateQueries({ queryKey: ['quality'] });
    },
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{fix.note}</p>
          <p className="text-label text-slate-500">
            {fix.byName} · {formatIstDateTime(fix.updatedAt)}
          </p>
        </div>
        <StatusBadge status={fix.status === 'submitted' ? 'fixed' : fix.status === 'posted' ? 'closed' : fix.status} size="sm" />
      </div>
      {fix.status === 'draft' && lastBack?.comment && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Sent back: {lastBack.comment}
        </p>
      )}
      {fix.status === 'draft' && fix.createdBy === me.id ? (
        <PhotosCardInline fix={fix} queryKey={key} />
      ) : (
        <AttachmentList files={fix.attachments} empty="No after-photo." />
      )}
      {buttons && <div className="flex flex-wrap justify-end gap-2">{buttons}</div>}
      {feedback}
    </div>
  );
}

function PhotosCardInline({ fix, queryKey }: { fix: Fix; queryKey: readonly unknown[] }) {
  const qc = useQueryClient();
  return (
    <div className="space-y-3">
      <AttachmentList files={fix.attachments} empty="No after-photo yet." />
      <FileCapture docType="rectification" docId={fix.id} inputId={`fix-${fix.id}`} onUploaded={() => void qc.invalidateQueries({ queryKey })} />
    </div>
  );
}

function StartFixDialog({ subject, subjectId, onClose }: { subject: RectificationSubject; subjectId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const key = docKey(SUBJECT[subject].doc, subjectId);
  const save = useMutation({
    mutationFn: async () => {
      const s = await api<{ fixes: Fix[] }>(`${SUBJECT[subject].api}/${subjectId}/fixes`, { method: 'POST', body: { note: note.trim() } });
      const fix = s.fixes.find((f) => f.status === 'draft')!;
      for (const p of photos) await uploadAttachment('rectification', fix.id, p);
      await api(`/api/rectifications/${fix.id}/submit`, { method: 'POST', body: {} });
    },
    onSuccess: () => {
      toast.success('Marked fixed: sent for checking');
      onClose();
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['docs', SUBJECT[subject].doc] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    },
  });
  return (
    <Dialog
      title="Record the fix"
      description="Say what was done and add a photo of the finished repair. An owner or manager checks it."
      icon={Wrench}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (note.trim() && photos.length) save.mutate();
            }}
          >
            Mark fixed
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="What was done" error={tried && !note.trim() ? 'Describe the repair' : undefined}>
          <Textarea rows={3} maxLength={500} value={note} placeholder="e.g. Re-grouted joints, replaced 2 cracked tiles" onChange={(e) => setNote(e.target.value)} />
        </Field>
        <PhotoPicker files={photos} onChange={setPhotos} required invalid={tried && photos.length === 0} hint="After the repair" />
        <ErrorBanner error={save.error} />
      </div>
    </Dialog>
  );
}

/** /snags/fixes/$id (from the approvals inbox): opens the snag or ticket the fix belongs to. */
export function FixRedirectPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['doc', 'rectification', id], queryFn: () => api<{ subjectType: RectificationSubject; subjectId: string }>(`/api/rectifications/${id}`) });
  if (q.error) return <DocLoadError error={q.error} backTo={SNAGS_PATH} backLabel="Snags" />;
  if (!q.data) return <LoadingState />;
  return q.data.subjectType === 'snag' ? <Navigate to="/snags/$id" params={{ id: q.data.subjectId }} replace /> : <Navigate to="/handover/tickets/$id" params={{ id: q.data.subjectId }} replace />;
}
