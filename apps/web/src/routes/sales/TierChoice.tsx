import { QUOTE_TIERS, TIER_LABEL, type QuoteTier } from '@aghora/shared';
import { TierChip } from './parts';

// A comparison is local to this tab and version. Only the explicit acceptance action
// records a client's decision, and an accepted quotation always uses its stored tier.
const previewKey = (id: string) => `aghora.quote.preview.${id}`;
export function readPreview(id: string): QuoteTier | undefined {
  try {
    const value = sessionStorage.getItem(previewKey(id));
    return QUOTE_TIERS.find(t => t === value);
  } catch {
    return undefined;
  }
}

export function rememberPreview(id: string, tier: QuoteTier) {
  try {
    sessionStorage.setItem(previewKey(id), tier);
  } catch {
    // The in-memory selection still works with browser storage disabled.
  }
}

/** The enclosing card is positioned. Keep rate fields above the label's click target. */
export function TierChoice({ tier, selected, onChange, group = 'preview' }: {
  tier: QuoteTier;
  selected: QuoteTier;
  onChange: (tier: QuoteTier) => void;
  group?: 'preview' | 'accept';
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 after:absolute after:inset-0">
      <input type="radio" name={group} aria-label={TIER_LABEL[tier]} value={tier}
        checked={selected === tier} onChange={() => onChange(tier)}
        className="relative z-10 size-4 shrink-0 cursor-pointer accent-blue-600" />
      <TierChip tier={tier} className="relative z-10" />
    </label>
  );
}
