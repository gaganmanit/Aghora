import type { Role } from '@aghora/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { api, apiBlob } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shareFile } from '../../components/share';
import { Button, Dialog, Field, Select, toast } from '../../components/ui';
import { useContractors } from '../site/parts';
import { DMS_KEY, type DmsVersion } from './types';

/** Pass 9, 4.6: the office shares any version it can open; the site only documents sent to its site. */
export function canShareVersion(role: Role | undefined, doc: { sendToSite?: boolean; projectId: string | null }): boolean {
  if (!role) return false;
  return role !== 'supervisor' || (!!doc.sendToSite && !!doc.projectId);
}

/** The text that goes with the file: "{document name}, version {n}". */
export const shareVersionText = (title: string, n: number) => `${title}, version ${n}`;

/** One version's "Share on WhatsApp" button and its dialog. */
export function ShareVersionButton({ documentId, title, version }: { documentId: string; title: string; version: DmsVersion }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className="shrink-0" icon={Send} aria-label={`Share version ${version.version} on WhatsApp`} title="Share on WhatsApp" onClick={() => setOpen(true)} />
      {open && <ShareVersionDialog documentId={documentId} title={title} version={version} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Pass 9, 4.6 (research D2): sends a drawing's version to a contractor through WhatsApp. On a phone
 * the file goes through the share sheet; on a computer it downloads and WhatsApp opens with the
 * text. "Shared with" is optional and only recorded: who shared which version with whom.
 */
function ShareVersionDialog({ documentId, title, version, onClose }: { documentId: string; title: string; version: DmsVersion; onClose: () => void }) {
  const contractors = useContractors();
  const [contractorId, setContractorId] = useState('');
  // Fetched as the dialog opens, so the share sheet opens straight from the press.
  const file = useQuery({ queryKey: [...DMS_KEY, 'file', version.id], queryFn: () => apiBlob(`/api/dms/versions/${version.id}/file`), staleTime: Infinity });
  const share = useMutation({
    mutationFn: async () => {
      const blob = file.data ?? (await file.refetch({ throwOnError: true })).data!;
      const how = await shareFile(new File([blob], version.filename, { type: version.mime }), shareVersionText(title, version.version));
      await api(`/api/dms/documents/${documentId}/versions/${version.version}/shared`, { method: 'POST', body: contractorId ? { contractorId } : {} });
      return how;
    },
    onSuccess: (how) => {
      toast.success(how === 'shared' ? `Version ${version.version} shared` : 'File downloaded. Attach it in WhatsApp.');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Share version ${version.version}`}
      icon={Send}
      size="sm"
      description={`${shareVersionText(title, version.version)} (${version.filename}) goes through WhatsApp.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Send} loading={share.isPending} onClick={() => share.mutate()}>
            Share on WhatsApp
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={share.error ?? file.error} />
        <Field label="Shared with (optional)" hint="Kept in the audit log. You pick the WhatsApp chat on the next screen.">
          <Select value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
            <option value="">Not recorded</option>
            {(contractors.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}
