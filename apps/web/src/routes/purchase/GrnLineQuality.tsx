import { ERROR_MESSAGES } from '@aghora/shared';
import { ShieldCheck } from 'lucide-react';
import { useId } from 'react';
import { api } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field } from '../../components/ui/Field';
import { Input } from '../../components/ui/Input';

/** Pass 13, 1.6: what a delivery line of an item that needs a certificate says about itself. */
export interface LineQuality {
  brand: string;
  grade: string;
  batch: string;
  certificate: File | null;
  notGiven: boolean;
  noReason: string;
}
export const EMPTY_QUALITY: LineQuality = { brand: '', grade: '', batch: '', certificate: null, notGiven: false, noReason: '' };

/** The problem with the line when it is recorded (not when only a draft is saved), or undefined. */
export function qualityProblem(q: LineQuality, item: string): string | undefined {
  if (q.notGiven) return q.noReason.trim() ? undefined : 'Say why there is no certificate';
  return q.certificate ? undefined : ERROR_MESSAGES.CERTIFICATE_OR_REASON(item);
}

/**
 * Saves a line's brand, grade, batch and certificate on a draft delivery: the certificate photo
 * goes up as a file on the delivery once (`uploaded` keeps its id for a retry), then the line
 * points at it, or at the reason when there is none.
 */
export async function saveLineQuality(grnId: string, lineNo: number, q: LineQuality, uploaded: Map<File, string>) {
  let certificateFileId: string | null = null;
  if (!q.notGiven && q.certificate) {
    certificateFileId = uploaded.get(q.certificate) ?? null;
    if (!certificateFileId) {
      const file = await uploadAttachment('grn', grnId, await shrinkPhoto(q.certificate));
      certificateFileId = file.id;
      uploaded.set(q.certificate, file.id);
    }
  }
  await api(`/api/grns/${grnId}/lines/${lineNo}/quality`, {
    method: 'PUT',
    body: {
      brand: q.brand.trim() || null,
      grade: q.grade.trim() || null,
      batch: q.batch.trim() || null,
      certificateFileId,
      noCertificateReason: q.notGiven ? q.noReason.trim() || null : null,
    },
  });
}

export function LineQualityFields({ item, value, problem, onChange }: { item: string; value: LineQuality; problem?: string; onChange: (q: LineQuality) => void }) {
  const fileId = useId();
  const set = (patch: Partial<LineQuality>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="mt-4 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <legend className="flex items-center gap-1.5 px-1 text-sm font-semibold text-slate-900">
        <ShieldCheck className="size-4 text-blue-600" aria-hidden="true" />
        Brand and test certificate
      </legend>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Brand">
          <Input value={value.brand} maxLength={80} onChange={(e) => set({ brand: e.target.value })} />
        </Field>
        <Field label="Grade">
          <Input value={value.grade} maxLength={40} placeholder="e.g. Fe 500D" onChange={(e) => set({ grade: e.target.value })} />
        </Field>
        <Field label="Batch or week" className="col-span-2">
          <Input value={value.batch} maxLength={80} onChange={(e) => set({ batch: e.target.value })} />
        </Field>
      </div>
      {!value.notGiven && (
        <div className="mt-3">
          <label htmlFor={fileId} className="block text-sm font-medium text-slate-700">
            Certificate photo
          </label>
          <input
            id={fileId}
            type="file"
            accept="image/*,application/pdf"
            capture="environment"
            aria-label={`Certificate photo: ${item}`}
            className="mt-1 block w-full text-sm text-slate-700 file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-white file:px-3 file:font-medium file:text-blue-700 file:ring-1 file:ring-slate-300"
            onChange={(e) => set({ certificate: e.target.files?.[0] ?? null })}
          />
          {value.certificate && <p className="mt-1 text-label text-slate-600">{value.certificate.name}</p>}
        </div>
      )}
      <div className="mt-3">
        <Checkbox label="Not given" description="The dealer did not give a certificate." checked={value.notGiven} onChange={(e) => set({ notGiven: e.target.checked })} />
      </div>
      {value.notGiven && (
        <Field label="Why not" className="mt-2">
          <Input value={value.noReason} maxLength={300} placeholder="e.g. Dealer will send it next week" onChange={(e) => set({ noReason: e.target.value })} />
        </Field>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-label font-medium text-red-700">
          {problem}
        </p>
      )}
    </fieldset>
  );
}
