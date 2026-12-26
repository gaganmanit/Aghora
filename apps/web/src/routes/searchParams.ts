import { RERA_QUARTER_RE, reraQuarterOf } from '@aghora/shared';
import { todayIst } from '../workflow';

/**
 * Search-param validators the router needs before a page loads. They live apart from their pages
 * so that the pages can be split out of the entry script (route-level code splitting).
 */

/** Pass 8, 1.6: `/indents/new?projectId=…&itemId=…` starts the form with that site and item. */
export interface NewIndentSearch {
  projectId?: string;
  itemId?: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validateNewIndentSearch(raw: Record<string, unknown>): NewIndentSearch {
  const id = (k: string) => (typeof raw[k] === 'string' && UUID.test(raw[k] as string) ? (raw[k] as string) : undefined);
  return { projectId: id('projectId'), itemId: id('itemId') };
}

/** The quarter before the one a date falls in: the last one to report. */
export function previousQuarter(today: string): string {
  const [y, q] = reraQuarterOf(today).split('-Q').map(Number) as [number, number];
  return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
}

/** The RERA print route's search: a quarter like 2026-Q3, else the last one to report. */
export const validateQuarterSearch = (s: Record<string, unknown>): { quarter: string } => ({
  quarter: typeof s.quarter === 'string' && RERA_QUARTER_RE.test(s.quarter) ? s.quarter : previousQuarter(todayIst()),
});
