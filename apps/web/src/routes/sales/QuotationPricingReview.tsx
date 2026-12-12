import { bpsPct, formatINR, TIER_LABEL, type QuotationPricing, type QuoteTier } from '@aghora/shared';
import { ArrowRight } from 'lucide-react';
import { Button } from '../../components/ui';

type Change = { label: string; before: string; after: string };
const price = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const rate = (paise: number) => price(paise) + '/sq ft';

/** Review the card separately from the negotiable rates in the form. */
export function QuotationPricingReview({ previous, current, preview, oldTotal, newTotal, onApply }: {
  previous: QuotationPricing;
  current: QuotationPricing;
  preview: QuoteTier;
  oldTotal: number;
  newTotal: number;
  onApply: () => void;
}) {
  const changes: Change[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) changes.push({ label, before, after });
  };
  add('GST', bpsPct(previous.gstBps), bpsPct(current.gstBps));
  for (const old of previous.tiers) {
    const next = current.tiers.find((t) => t.tier === old.tier)!;
    const name = TIER_LABEL[old.tier];
    add(name + ' list rate', rate(old.listRatePaise), rate(next.listRatePaise));
    add(name + ' label', old.label, next.label);
    add(name + ' description', old.tagline || 'None', next.tagline || 'None');
    for (let i = 0; i < Math.max(old.specs.length, next.specs.length); ++i) {
      const a = old.specs[i], b = next.specs[i];
      if (a && b && a.label === b.label) {
        add(name + ' · ' + a.label, a.value, b.value);
      } else {
        add(name + ' specification ' + (i + 1), a ? a.label + ' · ' + a.value : 'None', b ? b.label + ' · ' + b.value : 'Removed');
      }
    }
  }
  add(TIER_LABEL[preview] + ' total', price(oldTotal), price(newTotal));
  return (
    <section aria-label="Review pricing changes" className="overflow-hidden rounded-xl border border-amber-300 bg-white shadow-card">
      <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-amber-950">
        <h2 className="font-semibold">Review pricing changes</h2>
        <p className="mt-1 text-sm">Your quoted rates and other entries stay as entered. Apply these changes to preview the updated quotation, then save the draft.</p>
      </div>
      <dl className="divide-y divide-slate-100 px-4 text-sm">
        {changes.map(({ label, before, after }, i) => (
          <div key={i} className="grid items-center gap-x-3 gap-y-1 py-3 break-words md:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <dt className="font-medium text-slate-900">{label}</dt>
            <dd className="grid min-w-0 grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)] items-start gap-2 tabular-nums">
              <span className="text-slate-500"><span className="sr-only">Previous </span>{before}</span>
              <ArrowRight aria-hidden="true" className="mt-0.5 size-4 text-slate-400" />
              <span className="font-medium text-slate-900"><span className="sr-only">Current </span>{after}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-slate-100 px-4 py-3">
        <Button type="button" onClick={onApply}>Apply to preview</Button>
      </div>
    </section>
  );
}
