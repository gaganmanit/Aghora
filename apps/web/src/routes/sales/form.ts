import type { ZodError } from 'zod';

/** The first message per field path ("floors.0.areaSqft") of a failed parse. */
export function fieldErrors(error: ZodError | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error?.issues ?? []) {
    const key = issue.path.join('.') || '_';
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

/** Trimmed text, or null when blank (optional API fields). */
export const orNull = (s: string) => (s.trim() === '' ? null : s.trim());

/** An area typed by a person ("1,200.5") as the API's decimal string, or the text unchanged when it is not a number. */
export const areaText = (s: string) => s.replace(/,/g, '').trim();

/** Paise from a money box for live totals: 0 while the box is empty or holds text that is not yet an amount (NaN). */
export const livePaise = (v: number | null | undefined) => (v != null && Number.isSafeInteger(v) ? v : 0);
