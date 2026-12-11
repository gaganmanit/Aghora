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

/** Shows an API error's message; when given react-hook-form's setError, also marks the fields it names. */
export function ErrorBanner({ error, setError }: { error: unknown; setError?: SetError }) {
  useEffect(() => {
    if (!(error instanceof ApiError) || !setError) return;
    for (const [name, msgs] of Object.entries(error.fields ?? {})) {
      if (msgs[0]) setError(name as never, { type: 'server', message: msgs[0] });
    }
    const field = CODE_FIELDS[error.code];
    if (field) setError(field as never, { type: 'server', message: error.message });
  }, [error, setError]);

  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Something went wrong. Check your connection and try again.';
  return (
    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-900">
      {message}
    </div>
  );
}
