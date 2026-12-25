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
 * Review C-1: before the opening's start day the bill posts on that day, and no month is locked.
 */
export function latePostingReason(first: FirstOpen | undefined, billDate: string): string {
  if (!first || first.date === billDate) return '';
  if (first.reason === 'opening') return `The books start on ${formatDate(first.date)}, so this bill posts on that day. `;
  return `${MONTHS[Number(billDate.slice(5, 7)) - 1]} ${billDate.slice(0, 4)} is locked. `;
}
