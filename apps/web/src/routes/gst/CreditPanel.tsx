import { formatINR, GST_PORTAL_NOTE } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Card, Field } from '../../components/ui';
import { GST_KEY, type GstMonth } from './types';

type Heads = { cgst: number; sgst: number; igst: number };
const HEADS = ['cgst', 'sgst', 'igst'] as const;
const total = (h: Heads) => h.cgst + h.sgst + h.igst;
const byHead = (h: Heads) =>
  HEADS.filter((k) => h[k] !== 0)
    .map((k) => `${k.toUpperCase()} ${formatINR(h[k])}`)
    .join(' · ') || formatINR(0);

/**
 * Pass 10, 1.3: the credit carried in from the month before (worked out from the books), the
 * closing credit carried to the next month, and the portal's electronic credit ledger as typed,
 * with the difference by head. The portal is the truth; the CA confirms.
 */
export function CreditPanel({ period, s, canManage }: { period: string; s: GstMonth; canManage: boolean }) {
  const qc = useQueryClient();
  const opening = s.books.openingCredit ?? { cgst: 0, sgst: 0, igst: 0 };
  const closing = s.books.carryForward;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<(typeof HEADS)[number], number | null>>({
    cgst: s.portalCredit?.cgst ?? closing.cgst,
    sgst: s.portalCredit?.sgst ?? closing.sgst,
    igst: s.portalCredit?.igst ?? closing.igst,
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/api/gst/portal-credit/${period}`, { method: 'PUT', body: { cgstPaise: form.cgst ?? 0, sgstPaise: form.sgst ?? 0, igstPaise: form.igst ?? 0 } }),
    onSuccess: async () => {
      setEditing(false);
      await qc.invalidateQueries({ queryKey: GST_KEY });
    },
  });
  const diff = s.portalDifference;
  return (
    <Card title="GST credit" aria-label="GST credit" description="Input tax credit carried from month to month, as the books work it out.">
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-slate-500">Credit carried in</dt>
          <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">{formatINR(total(opening))}</dd>
          <dd className="text-xs text-slate-500">{byHead(opening)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Closing credit</dt>
          <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">{formatINR(total(closing))}</dd>
          <dd className="text-xs text-slate-500">{byHead(closing)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Portal credit balance</dt>
          <dd className="mt-0.5 font-semibold text-slate-900 tabular-nums">{s.portalCredit ? formatINR(total(s.portalCredit)) : 'Not entered'}</dd>
          {diff && (
            <dd className={total(diff) === 0 && HEADS.every((h) => diff[h] === 0) ? 'text-xs text-emerald-700' : 'text-xs text-amber-800'}>
              {HEADS.every((h) => diff[h] === 0) ? 'Same as the books' : `Portal less books: ${HEADS.filter((h) => diff[h] !== 0).map((h) => `${h.toUpperCase()} ${formatINR(diff[h])}`).join(' · ')}`}
            </dd>
          )}
        </div>
      </dl>
      <p className="mt-3 text-xs text-amber-800">{GST_PORTAL_NOTE}</p>
      {canManage && !editing && (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => setEditing(true)}>
          Enter portal figure
        </Button>
      )}
      {canManage && editing && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <ErrorBanner error={save.error} />
          <div className="grid gap-3 sm:grid-cols-3">
            {HEADS.map((h) => (
              <Field key={h} label={`Portal ${h.toUpperCase()}`}>
                <MoneyInput aria-label={`Portal ${h.toUpperCase()}`} value={form[h]} onChange={(v) => setForm((f) => ({ ...f, [h]: v }))} />
              </Field>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={save.isPending}>
              Save portal figure
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
