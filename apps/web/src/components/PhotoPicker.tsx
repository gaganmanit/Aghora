import { Camera, Trash2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { cn } from './ui/cn';
import { IconButton } from './ui/IconButton';
import { Spinner } from './ui/Spinner';
import { shrinkPhoto } from './shrinkPhoto';

/** Object URLs for picked files, revoked when the list changes or the component unmounts. */
export function usePreviews(files: File[]): string[] {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const made = files.map((f) => URL.createObjectURL(f));
    setUrls(made);
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);
  return urls;
}

/**
 * Photos taken on a phone before the document exists: thumbnails of the picked files (those
 * not yet uploaded can be removed) and a big "Take a photo" tile that opens the camera.
 * The caller uploads them once the draft is saved.
 */
export function PhotoPicker({
  photos,
  onChange,
  uploaded = 0,
  hint = 'Opens the camera on a phone',
  invalid,
  single,
}: {
  photos: File[];
  onChange: (files: File[]) => void;
  /** How many of `photos` are already uploaded (they can no longer be removed). */
  uploaded?: number;
  hint?: string;
  invalid?: boolean;
  /** One photo only: a new pick replaces it. */
  single?: boolean;
}) {
  const id = useId();
  const previews = usePreviews(photos);
  const [preparing, setPreparing] = useState(false);
  const pick = async (picked: File[]) => {
    setPreparing(true);
    try {
      const files = await Promise.all(picked.map((f) => shrinkPhoto(f)));
      onChange(single ? files.slice(0, 1) : [...photos, ...files]);
    } finally {
      setPreparing(false);
    }
  };
  return (
    <div className="space-y-3">
      {previews.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {previews.map((p, i) => (
            <li key={p} className="relative">
              <img src={p} alt={`Photo ${i + 1}`} className="size-24 rounded-lg object-cover ring-1 ring-slate-200" />
              {i >= uploaded && (
                <IconButton
                  icon={Trash2}
                  size="sm"
                  label={`Remove photo ${i + 1}`}
                  className="absolute top-1 right-1 bg-white/90 shadow-sm ring-1 ring-slate-200 backdrop-blur-sm"
                  onClick={() => onChange(photos.filter((_, j) => j !== i))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <label
        htmlFor={id}
        className={cn(
          'flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed bg-slate-50/60 px-4 py-3 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15',
          invalid ? 'border-red-400' : 'border-slate-300',
        )}
      >
        <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
          {preparing ? <Spinner /> : <Camera className="size-4" aria-hidden="true" />}
        </span>
        <span className="text-sm">
          <span className="block font-medium text-slate-900">{photos.length ? (single ? 'Retake the photo' : 'Take another photo') : 'Take a photo'}</span>
          <span className="block text-label text-slate-500" role={preparing ? 'status' : undefined}>
            {preparing ? 'Preparing photo…' : hint}
          </span>
        </span>
        <input
          id={id}
          type="file"
          accept="image/*"
          capture="environment"
          multiple={!single}
          disabled={preparing}
          className="sr-only"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) void pick(files);
          }}
        />
      </label>
    </div>
  );
}
