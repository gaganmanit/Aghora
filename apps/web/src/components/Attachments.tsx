import type { DocType } from '@aghora/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, apiBlob } from '../api';
import type { Attachment } from '../workflow';
import { ErrorBanner } from './ErrorBanner';
import { btnSmall } from './ui';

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
  if (blob.isError) return <span className="text-sm text-red-700">Could not load {file.filename}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block h-24 w-24 overflow-hidden rounded-lg border border-slate-300 bg-slate-100">
      {url ? <img src={url} alt={file.filename} className="h-full w-full object-cover" /> : <span className="sr-only">Loading {file.filename}</span>}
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
      <button type="button" className={`${btnSmall} flex h-24 w-24 flex-col items-center justify-center text-center`} onClick={() => void open()}>
        <span className="font-bold">PDF</span>
        <span className="line-clamp-2 break-all text-xs">{file.filename}</span>
      </button>
      {error != null && <span className="text-sm text-red-700">Could not open the PDF</span>}
    </div>
  );
}

/** Thumbnails for images, a link for PDFs. */
export function AttachmentList({ files, empty = 'No files attached.' }: { files: Attachment[]; empty?: string }) {
  if (files.length === 0) return <p className="text-slate-700">{empty}</p>;
  return (
    <ul className="flex flex-wrap gap-3">
      {files.map((f) => (
        <li key={f.id}>{f.mime === 'application/pdf' ? <PdfLink file={f} /> : <ImageThumb file={f} />}</li>
      ))}
    </ul>
  );
}

/** POST /api/files: the docType and docId fields go before the file, so the server checks them first. */
export function uploadAttachment(docType: DocType, docId: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append('docType', docType);
  form.append('docId', docId);
  form.append('file', file);
  return api<Attachment>('/api/files', { method: 'POST', body: form });
}

/** Camera / file picker that attaches photos or PDFs to a draft document. */
export function FileCapture({ docType, docId, inputId, onUploaded }: { docType: DocType; docId: string; inputId: string; onUploaded: () => void }) {
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      for (const f of files) await uploadAttachment(docType, docId, f);
    },
    onSettled: onUploaded,
  });
  return (
    <div className="space-y-2">
      <label htmlFor={inputId} className="block text-sm font-medium text-slate-800">
        Add a photo or PDF
      </label>
      <input
        id={inputId}
        type="file"
        accept="image/*,application/pdf"
        capture="environment"
        multiple
        disabled={upload.isPending}
        className="block min-h-11 w-full text-base file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-slate-900 file:px-4 file:font-medium file:text-white"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length > 0) upload.mutate(files);
        }}
      />
      {upload.isPending && <p className="text-sm text-slate-700">Uploading…</p>}
      <ErrorBanner error={upload.error} />
    </div>
  );
}
