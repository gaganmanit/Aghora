import { CircleAlert } from 'lucide-react';
import { useEffect } from 'react';
import { ApiError } from '../api';

type SetError = (name: never, error: { type: string; message: string }) => void;

/** Fields an API error code points at (a unique value that is already taken). */
const CODE_FIELDS: Record<string, string> = {
  PROJECT_CODE_TAKEN: 'code',
  ACCOUNT_CODE_TAKEN: 'code',
  PHONE_TAKEN: 'phone',
  EMAIL_TAKEN: 'email',
};

/**
 * Shows an API error's message; when given react-hook-form's setError, also marks the fields it names.
 * `shownBelow` lists error codes the screen body already explains with its own recovery text:
 * for those the banner shows nothing, so each thing is said once.
 */
export function ErrorBanner({ error, setError, shownBelow }: { error: unknown; setError?: SetError; shownBelow?: readonly string[] }) {
  useEffect(() => {
    if (!(error instanceof ApiError) || !setError) return;
    for (const [name, msgs] of Object.entries(error.fields ?? {})) {
      if (msgs[0]) setError(name as never, { type: 'server', message: msgs[0] });
    }
    const field = CODE_FIELDS[error.code];
    if (field) setError(field as never, { type: 'server', message: error.message });
  }, [error, setError]);

  if (!error) return null;
  if (error instanceof ApiError && shownBelow?.includes(error.code)) return null;
  const message = error instanceof ApiError ? error.message : 'Something went wrong. Check your connection and try again.';
  return (
    <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800">
      <CircleAlert className="mt-px size-4 shrink-0 text-red-500" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
