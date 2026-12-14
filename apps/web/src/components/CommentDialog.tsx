import { useId, useState, type ReactNode } from 'react';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Textarea } from './ui/Input';

/**
 * Small modal that asks for a comment (reject, cancel) or just a confirmation (discard).
 * With `required`, confirming an empty comment shows an error instead of calling `onConfirm`.
 */
export function CommentDialog({
  title,
  description,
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
  description?: ReactNode;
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
  const formId = useId();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = comment.trim();
    if (askComment && required && !text) return setMissing(true);
    onConfirm(text);
  };
  const danger = /reject|cancel|discard/i.test(confirmLabel);
  return (
    <Dialog
      title={title}
      description={description}
      tone={danger ? 'danger' : 'default'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Back
          </Button>
          <Button type="submit" form={formId} variant={danger ? 'danger' : 'primary'} loading={pending}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={askComment || children ? 'space-y-4' : 'hidden'}>
        {children}
        {askComment && (
          <div>
            <label htmlFor={textId} className="mb-1.5 block text-sm font-medium text-slate-700">
              {label ?? 'Comment'}
            </label>
            <Textarea
              id={textId}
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
              <span role="alert" className="mt-1.5 block text-label font-medium text-red-700">
                Enter a reason
              </span>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
