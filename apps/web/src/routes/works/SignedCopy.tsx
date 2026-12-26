import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileCheck2, Share2 } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shareFile } from '../../components/share';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Button, Checkbox, Dialog, Field, Input, toast } from '../../components/ui';
import { SignedBadge } from './parts';
import { scopeKey, sheetKey, sheetsKey, type JobSheet } from './types';

/**
 * Pass 12, 1.5: on a verified sheet, the measurement sheet PDF to share with the client, and the
 * client's signed copy, photographed back and filed in the site's documents. The office may tick
 * Show rates; a supervisor is never offered it (and the sheet's body has no rate).
 */
export function SignedCopy({ sheet: s, office }: { sheet: JobSheet; office: boolean }) {
  const qc = useQueryClient();
  const [withRates, setWithRates] = useState(false);
  const [filing, setFiling] = useState(false);
  const share = useMutation({
    mutationFn: async () => {
      const renderer = await import('../sales/pdf/measurementSheetPdf').catch(() => {
        throw new ApiError(0, 'PDF_MODULE', 'PDF tools could not load. Reload this page, then try again.');
      });
      const fresh = await api<JobSheet>(`/api/job-measurements/${s.id}`);
      const rates =
        office && withRates ? new Map((await api<Array<{ id: string; ratePaise: number }>>(`/api/bookings/${s.bookingId}/job-lines`)).map((l) => [l.id, l.ratePaise])) : undefined;
      const company = fresh.company ?? { companyName: 'Aghora Buildcon', companyAddress: '', companyGstin: null };
      let file: File;
      try {
        const pdf = renderer.buildMeasurementSheetPdf(fresh, company, rates);
        file = new File([pdf.output('blob')], renderer.measurementSheetFilename(fresh), { type: 'application/pdf' });
      } catch {
        throw new ApiError(0, 'PDF_EXPORT', 'Could not create the PDF. Check the sheet and try again.');
      }
      return shareFile(file, renderer.measurementShareText(fresh));
    },
    onSuccess: (how) => toast.success(how === 'shared' ? 'Measurement sheet shared' : 'Measurement sheet saved; send it on WhatsApp'),
  });
  const signed = !!s.signedDocumentId;
  return (
    <div className="space-y-3">
      <SignedBadge signed={signed} />
      {signed && s.signedDocumentTitle && <p className="text-label text-slate-600">Filed in Documents: {s.signedDocumentTitle}</p>}
      {office && <Checkbox label="Show rates" checked={withRates} onChange={(e) => setWithRates(e.target.checked)} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={Share2} loading={share.isPending} onClick={() => share.mutate()}>
          Measurement sheet (PDF)
        </Button>
        <Button variant={signed ? 'ghost' : 'primary'} icon={FileCheck2} onClick={() => setFiling(true)}>
          {signed ? 'Replace the signed copy' : 'File the signed copy'}
        </Button>
      </div>
      <ErrorBanner error={share.error} />
      {filing && (
        <FileSignedDialog
          sheet={s}
          onClose={() => setFiling(false)}
          onDone={async (saved) => {
            qc.setQueryData(sheetKey(s.id), saved);
            await Promise.all([qc.invalidateQueries({ queryKey: sheetsKey(s.bookingId) }), qc.invalidateQueries({ queryKey: scopeKey(s.bookingId) })]);
            setFiling(false);
            toast.success('Signed copy filed');
          }}
        />
      )}
    </div>
  );
}

function FileSignedDialog({ sheet: s, onClose, onDone }: { sheet: JobSheet; onClose: () => void; onDone: (saved: JobSheet) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  // A photo already filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      let documentId = filed?.file === file ? filed!.id : null;
      if (!documentId) {
        const form = new FormData();
        form.append('meta', JSON.stringify({ title: `Signed measurement ${s.docNo ?? ''}`.trim(), category: 'project', projectId: s.projectId, folder: 'Measurements' }));
        form.append('file', file!.type.startsWith('image/') ? await shrinkPhoto(file!) : file!);
        documentId = (await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form })).id;
        setFiled({ file: file!, id: documentId });
      }
      return api<JobSheet>(`/api/job-measurements/${s.id}/signed-copy`, { method: 'POST', body: { documentId } });
    },
    onSuccess: onDone,
  });
  return (
    <Dialog
      title="File the client's signed copy"
      description={`Take a photo of ${s.docNo ?? 'the sheet'} signed by ${s.clientName}. It is filed in the site's documents.`}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={FileCheck2} loading={save.isPending} disabled={!file} onClick={() => save.mutate()}>
            File signed copy
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Photo of the signed sheet" hint="A photo or a PDF scan">
          <Input aria-label="Photo of the signed sheet" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </div>
    </Dialog>
  );
}
