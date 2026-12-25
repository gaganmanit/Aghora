import { Link } from '@tanstack/react-router';
import { Callout } from '../../components/ui';
import { RATE_CARD_PATH, type RateTier } from './types';

/** Pass 11, 2.2: the tiers the owner has not yet checked (none once all three are). */
export const uncheckedTiers = (tiers: readonly RateTier[] | undefined) => (tiers ?? []).filter((t) => !t.checkedAt);

/**
 * Pass 11, 2.2: on a new quotation, until the owner has checked every tier of the rate card, say
 * that its wording is a first draft, with a link to the rate card.
 */
export function TierNotice({ tiers }: { tiers: readonly RateTier[] | undefined }) {
  if (!tiers || uncheckedTiers(tiers).length === 0) return null;
  return (
    <Callout
      tone="warning"
      action={
        <Link to={RATE_CARD_PATH} className="text-sm font-medium text-blue-700 underline-offset-2 hover:underline">
          Open the rate card
        </Link>
      }
    >
      <p>Specifications not yet checked by the owner. The wording on the rate card is a first draft.</p>
    </Callout>
  );
}
