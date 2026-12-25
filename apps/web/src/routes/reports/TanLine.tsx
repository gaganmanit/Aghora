import { TAN_MISSING } from '@aghora/shared';

/** Pass 11, 1.3: the firm's TAN on a TDS screen, or a single line asking for it. */
export function TanLine({ tan }: { tan: string | null | undefined }) {
  return tan ? (
    <p className="px-4 pt-3 text-sm font-medium text-slate-700 tabular-nums sm:px-5">TAN {tan}</p>
  ) : (
    <p className="px-4 pt-3 text-sm font-medium text-amber-800 sm:px-5">{TAN_MISSING}</p>
  );
}
