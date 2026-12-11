import { useId, useState, type ReactNode } from 'react';
import { btnPrimary, btnSecondary, inputClass } from './ui';

/**
 * Small modal that asks for a comment (reject, cancel) or just a confirmation (discard).
 * With `required`, confirming an empty comment shows an error instead of calling `onConfirm`.
 */
export function CommentDialog({
  title,
  label,
  confirmLabel,
  required = false,
  askComment = true,
  pending = false,
  children,
  onConfirm,
  onClose,
}: {
  title: string;
  label?: string;
  confirmLabel: string;
  required?: boolean;
  askComment?: boolean;
  pending?: boolean;
  children?: ReactNode;
  onConfirm: (comment: string) => void;
  onClose: () => void;
}) {
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(false);
  const textId = useId();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = comment.trim();
    if (askComment && required && !text) return setMissing(true);
    onConfirm(text);
  };
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-slate-900/50 md:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <form onSubmit={submit} noValidate className="w-full space-y-4 rounded-t-xl bg-white p-4 shadow-xl md:max-w-md md:rounded-xl md:p-6">
        <h2 className="text-xl font-bold">{title}</h2>
        {children}
        {askComment && (
          <div>
            <label htmlFor={textId} className="mb-1 block text-sm font-medium text-slate-800">
              {label ?? 'Comment'}
            </label>
            <textarea
              id={textId}
              className={inputClass}
              rows={3}
              maxLength={500}
              autoFocus
              value={comment}
              aria-invalid={missing || undefined}
              onChange={(e) => {
                setComment(e.target.value);
                if (e.target.value.trim()) setMissing(false);
              }}
            />
            {missing && (
              <span role="alert" className="mt-1 block text-sm text-red-700">
                Enter a reason
              </span>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Back
          </button>
          <button type="submit" className={btnPrimary} disabled={pending}>
            {pending ? 'Working…' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
