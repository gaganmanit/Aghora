import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Camera, Trash2 } from 'lucide-react';
import { api } from '../../api';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, buttonClass, Card } from '../../components/ui';
import type { Attachment } from '../../workflow';
import { leadKey, type LeadDetail } from './types';

/** The file picker's id on the lead page; "Add photos" after a site visit opens it. */
export const LEAD_PHOTO_INPUT = 'lead-photos';

/**
 * Pass 9, 2.2: photos and files of the plot (the road, the levels, the neighbours) on the lead,
 * shrunk on the phone before upload. The office adds and removes them while the lead is open
 * or won; a lost lead keeps what it has.
 */
export function LeadPhotos({ lead, canWrite }: { lead: LeadDetail; canWrite: boolean }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: leadKey(lead.id) });
  const writable = canWrite && lead.stage !== 'lost';
  const files = lead.attachments ?? [];
  const remove = useMutation({
    mutationFn: (file: Attachment) => api(`/api/files/${file.id}`, { method: 'DELETE' }),
    onSettled: refresh,
  });
  return (
    <Card title="Photos and files" description="The plot, the road, the levels and the neighbours, from the site visit.">
      <div className="space-y-3">
        <AttachmentList files={files} empty="No photos yet." />
        {writable && files.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-slate-600">Remove a file</summary>
            <ul className="mt-2 space-y-1">
              {files.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3">
                  <span className="truncate text-slate-700">{f.filename}</span>
                  <Button size="sm" variant="danger-soft" icon={Trash2} loading={remove.isPending && remove.variables?.id === f.id} onClick={() => remove.mutate(f)}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <ErrorBanner error={remove.error} />
        {writable && <FileCapture docType="lead" docId={lead.id} inputId={LEAD_PHOTO_INPUT} onUploaded={() => void refresh()} />}
      </div>
    </Card>
  );
}

/** After a site visit is logged: one tap to the camera. */
export function AddPhotosAfterVisit() {
  return (
    <label htmlFor={LEAD_PHOTO_INPUT} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
      <Camera className="size-3.5" aria-hidden="true" />
      Add photos
    </label>
  );
}

/** Pass 9, 2.2: on the booking, the photos of the lead it came from (read, not copied). */
export function SiteVisitPhotos({ files }: { files: Attachment[] }) {
  if (files.length === 0) return null;
  return (
    <Card title={`From the site visit: ${files.length} ${files.length === 1 ? 'photo' : 'photos'}`}>
      <AttachmentList files={files} />
    </Card>
  );
}
