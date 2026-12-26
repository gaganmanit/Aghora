import type { DocType } from '@aghora/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, apiBlob } from '../api';
import type { Attachment } from '../workflow';
import { ErrorBanner } from './ErrorBanner';
import { FileText, ImageOff, Paperclip, Upload } from 'lucide-react';
import { Spinner } from './ui/Spinner';
import { shrinkPhoto } from './shrinkPhoto';

const TILE = 'flex size-24 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 shadow-xs transition-[border-color,box-shadow] hover:border-slate-300 hover:shadow-sm md:size-28';

/** An object URL for a blob, revoked when the blob changes or the component unmounts. */
function useObjectUrl(blob: Blob | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** Image thumbnail, fetched with the session token (files are not public). */
function ImageThumb({ file }: { file: Attachment }) {
  const blob = useQuery({ queryKey: ['file', file.id], queryFn: () => apiBlob(`/api/files/${file.id}`), staleTime: Infinity });
  const url = useObjectUrl(blob.data);
  const [broken, setBroken] = useState(false);
  if (blob.isError || broken)
    return (
      <span className={`${TILE} flex-col items-center justify-center gap-1 p-2 text-center text-xs text-red-700`}>
        <ImageOff className="size-5" aria-hidden="true" />
        Could not load {file.filename}
      </span>
    );
  return (
    <a href={url} target="_blank" rel="noreferrer" className={TILE} title={file.filename}>
      {url ? (
        <img src={url} alt={file.filename} className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-slate-400">
          <Spinner />
          <span className="sr-only">Loading {file.filename}</span>
        </span>
      )}
    </a>
  );
}

/** Opens a PDF in a new tab. The tab opens on the click itself so popup blockers allow it. */
function PdfLink({ file }: { file: Attachment }) {
  const [error, setError] = useState<unknown>(null);
  const open = async () => {
    setError(null);
    const tab = window.open('', '_blank');
    try {
      const url = URL.createObjectURL(await apiBlob(`/api/files/${file.id}`));
      if (tab) tab.location.href = url;
      else window.location.assign(url);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      tab?.close();
      setError(e);
    }
  };
  return (
    <div>
      <button type="button" className={`${TILE} flex-col items-center justify-center gap-1.5 bg-white p-2 text-center`} onClick={() => void open()}>
        <span className="flex size-9 items-center justify-center rounded-lg bg-red-50 text-red-600">
          <FileText className="size-5" aria-hidden="true" />
        </span>
        <span className="line-clamp-2 text-xs font-medium break-all text-slate-700">{file.filename}</span>
      </button>
      {error != null && <span className="mt-1 block text-xs text-red-700">Could not open the PDF</span>}
    </div>
  );
}

/** Thumbnails for images, a link for PDFs. */
export function AttachmentList({ files, empty = 'No files attached.' }: { files: Attachment[]; empty?: string }) {
  if (files.length === 0)
    return (
      <p className="flex items-start gap-2 text-sm text-slate-500">
        <Paperclip className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden="true" />
        {empty}
      </p>
    );
  return (
    <ul className="flex flex-wrap gap-3">
      {files.map((f) => (
        <li key={f.id}>{f.mime === 'application/pdf' ? <PdfLink file={f} /> : <ImageThumb file={f} />}</li>
      ))}
    </ul>
  );
}

/** POST /api/files: the docType and docId fields go before the file, so the server checks them first. */
export function uploadAttachment(docType: DocType, docId: string, file: File, requestId?: string, expectedOperatorId?: string): Promise<Attachment> {
  const form = new FormData();
  form.append('docType', docType);
  form.append('docId', docId);
  if (requestId) form.append('requestId', requestId);
  if (expectedOperatorId) form.append('expectedOperatorId', expectedOperatorId);
  form.append('file', file);
  return api<Attachment>('/api/files', { method: 'POST', body: form });
}

/** Camera / file picker that attaches photos or PDFs to a draft document. */
export function FileCapture({ docType, docId, inputId, onUploaded }: { docType: DocType; docId: string; inputId: string; onUploaded: () => void }) {
  const [preparing, setPreparing] = useState(false);
  const upload = useMutation({
    mutationFn: async (picked: File[]) => {
      setPreparing(true);
      let files: File[];
      try {
        files = await Promise.all(picked.map((f) => shrinkPhoto(f)));
      } finally {
        setPreparing(false);
      }
      for (const f of files) await uploadAttachment(docType, docId, f);
    },
    onSettled: onUploaded,
  });
  // The whole box is the label's click target (the label's ::after covers it); the input is
  // visually hidden but stays focusable, and the box shows its focus ring.
  return (
    <div className="space-y-2">
      <div className="relative flex items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3.5 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:border-blue-500 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
          {upload.isPending ? <Spinner /> : <Upload className="size-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0">
          <label htmlFor={inputId} className="block cursor-pointer text-sm font-medium text-slate-900 after:absolute after:inset-0">
            Add a photo or PDF
          </label>
          <p className="text-label text-slate-500">{preparing ? 'Preparing photo…' : upload.isPending ? 'Uploading…' : 'Take a photo on a phone, or choose a JPG, PNG or PDF'}</p>
        </div>
        <input
          id={inputId}
          type="file"
          accept="image/*,application/pdf"
          capture="environment"
          multiple
          disabled={upload.isPending}
          className="sr-only"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length > 0) upload.mutate(files);
          }}
        />
      </div>
      <ErrorBanner error={upload.error} />
    </div>
  );
}
