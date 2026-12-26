import { LOST_REASON_LABEL, LOST_REASONS, type LostReason } from '@aghora/shared';
import { cn, Field, Textarea } from '../../components/ui';

/** What a lost or declined dialog sends: the reason from the list, and the note when there is one. */
export interface LostChoice {
  reasonCode: LostReason;
  reason: string | undefined;
}

/** The choice to send, or null while it is incomplete ("Other" needs the note). */
export function lostChoice(code: LostReason | '', note: string): LostChoice | null {
  if (!code) return null;
  const reason = note.trim() || undefined;
  if (code === 'other' && !reason) return null;
  return { reasonCode: code, reason };
}

/**
 * Pass 8, 2.2: one reason from the short list, and a note (needed only for "Other"). Used when a
 * lead is marked lost and when a quotation is declined.
 */
export function LostReasonPicker({
  code,
  onCode,
  note,
  onNote,
  legend,
  maxLength = 300,
}: {
  code: LostReason | '';
  onCode: (code: LostReason) => void;
  note: string;
  onNote: (note: string) => void;
  legend: string;
  maxLength?: number;
}) {
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-slate-800">{legend}</legend>
        <div className="flex flex-wrap gap-1.5">
          {LOST_REASONS.map((r) => (
            <label
              key={r}
              className={cn(
                'cursor-pointer rounded-full border px-2.5 py-1 text-label transition-colors focus-within:ring-2 focus-within:ring-blue-300',
                code === r ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              )}
            >
              <input type="radio" name="lost-reason" className="sr-only" value={r} checked={code === r} onChange={() => onCode(r)} />
              {LOST_REASON_LABEL[r]}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Note" hint={code === 'other' ? 'Say what happened' : 'Optional'}>
        <Textarea aria-label="Note" rows={2} maxLength={maxLength} value={note} onChange={(e) => onNote(e.target.value)} />
      </Field>
    </div>
  );
}

/** Pass 8, 2.2: leads lost and quotations declined in the last 90 days, by reason, most first. */
export function WhyWeLost({ counts }: { counts: Partial<Record<LostReason | 'not_given', number>> }) {
  const rows = (Object.entries(counts) as Array<[LostReason | 'not_given', number]>).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  return (
    <section aria-label="Why we lost, last 90 days" className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
      <h2 className="text-sm font-semibold text-slate-900">Why we lost, last 90 days</h2>
      {rows.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">No lead lost or quotation declined in the last 90 days.</p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2">
          {rows.map(([code, n]) => (
            <li key={code} className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1 text-sm ring-1 ring-slate-200 ring-inset">
              <span className="text-slate-700">{LOST_REASON_LABEL[code]}</span>
              <span className="font-semibold text-slate-900 tabular-nums">{n}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
