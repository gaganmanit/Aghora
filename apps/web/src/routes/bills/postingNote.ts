import { formatDate } from '../../components/ui';

/** What GET /api/periods/first-open returns. `reason` is why the day moved (review C-1 adds 'opening'). */
export interface FirstOpen {
  date: string;
  reason?: 'opening' | 'locked' | null;
  openingAsOf?: string | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The start of the note under a late bill's posting date: why it does not post on its bill date.
 * Review C-1: before the opening's start day the bill posts on that day, or on the first open day
 * after it when the opening's own month is locked.
 */
export function latePostingReason(first: FirstOpen | undefined, billDate: string): string {
  if (!first || first.date === billDate) return '';
  if (first.reason === 'opening') {
    // Re-review nit: the opening's own month may be locked, so the first open day comes later.
    const start = first.openingAsOf ?? first.date;
    if (start !== first.date) return `The books start on ${formatDate(start)}, but that month is locked, so this bill posts on ${formatDate(first.date)}. `;
    return `The books start on ${formatDate(start)}, so this bill posts on that day. `;
  }
  return `${MONTHS[Number(billDate.slice(5, 7)) - 1]} ${billDate.slice(0, 4)} is locked. `;
}
