import { qtyToMilli, TRADE_UNIT_LABEL, type TradeUnit } from '@aghora/shared';
import { Badge } from '../../components/ui';

/** Pass 12, Group 1: small pieces the works screens share. No money is shown on any of them. */

/** "1,450" or "12.5": a quantity as people read it. */
export const qtyText = (qty: string) => Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** "900 of 1,450 sq ft". */
export const doneOf = (done: string, agreed: string, unit: TradeUnit) => `${qtyText(done)} of ${qtyText(agreed)} ${TRADE_UNIT_LABEL[unit]}`;

/** "1,450 sq ft". */
export const qtyUnitText = (qty: string, unit: TradeUnit) => `${qtyText(qty)} ${TRADE_UNIT_LABEL[unit]}`;

export const isOver = (done: string, agreed: string) => qtyToMilli(done) > qtyToMilli(agreed);

/** Until 3.1 adds the button beside it, this is what an over line says. */
export const OVER_NOTE = 'Over quoted: ask the office to add an extra';

/** 1.5: whether the client's signed copy is filed against a verified sheet. */
export function SignedBadge({ signed }: { signed: boolean }) {
  return signed ? (
    <Badge tone="green" size="sm">
      Signed by client
    </Badge>
  ) : (
    <Badge tone="slate" size="sm">
      Not signed by client
    </Badge>
  );
}
