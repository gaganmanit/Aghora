import { tdsSectionLabel } from '@aghora/shared';
import { Callout } from '../../components/ui';

/**
 * Pass 12, 4.5: the 194C limits in Settings against an RA bill. A warning only: the bill still
 * deducts at the section's rate, and the CA says whether to change it by hand.
 */
export function TdsLimitNote({ note, section, className }: { note?: string | null; section?: string | null; className?: string }) {
  if (!note || !section) return null;
  return (
    <Callout tone="info" title="TDS limits in Settings" className={className}>
      <p>{note}</p>
      <p>{`This bill still deducts at the rate under ${tdsSectionLabel(section)}. CA to confirm.`}</p>
    </Callout>
  );
}
