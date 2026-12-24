import { useRef } from 'react';

/**
 * Review I-4 (re-review): one request id for one thing the operator means to save. The id stays the
 * same across retries, errors and refusals (a 409 included), so a second tap on the same form can
 * never save twice: the server answers with the first record, or refuses again. A new id is made
 * only when the form changes (`form` is compared as JSON) or the dialog is closed and opened again.
 */
export function useRequestId(form: unknown): string {
  const key = JSON.stringify(form);
  const current = useRef<{ key: string; id: string } | null>(null);
  if (current.current === null || current.current.key !== key) current.current = { key, id: crypto.randomUUID() };
  return current.current.id;
}
