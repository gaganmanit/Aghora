import { formatINR } from '@aghora/shared';

/** ₹ amount for notification and escalation text: whole rupees drop the paise (₹1,00,000, ₹1,770.50). */
export const rupeesText = (paise: number): string => formatINR(paise).replace(/\.00$/, '');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-12-20 → 20 Dec 2026, as dates read everywhere else in the app. */
export const dateText = (iso: string | null): string => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : iso;
};

/** What one source contributes to the daily summary: a count, and site codes or an amount. */
export interface SummaryLine {
  source: string;
  count: number;
  codes?: string[];
  amountPaise?: number;
}

const SUMMARY_LABEL: Array<[source: string, label: string]> = [
  ['dpr_missing', 'Daily reports missing'],
  ['demand_overdue', 'Client demands overdue'],
  ['approval_pending', 'Approvals waiting'],
  ['snag_overdue', 'Snags past due'],
  ['qa_failure_open', 'Failed inspections not re-inspected'],
  ['document_expiry', 'Documents expiring or expired'],
  ['bank_unreconciled', 'Bank entries not matched'],
  ['gst_mismatch', 'GST differences to check'],
  // Pass 8 sources (4.9). Site ones reach supervisors; the money ones carry no project.
  ['indent_not_ordered', 'Indents not ordered'],
  ['stage_late', 'Stages late'],
  ['cube_test_due', 'Cube results due'],
  ['cube_below_grade', 'Cubes below grade'],
  ['itc_180_days', 'Bills near 180 days'],
  ['jv_tranche_due', 'Land payments due'],
  ['statutory_due', 'Returns or deposits due'],
  // Pass 9 sources (4.7). Stages ready to demand are money; client choices reach the site. A 26Q
  // statement is a statutory_due ticket counted on its own line (see TDS_STATEMENT_LINE).
  ['tds_statement_due', 'TDS statement due'],
  ['demand_not_raised', 'Stages ready to demand'],
  ['choice_due', 'Client choices due'],
  // Pass 10 sources (4.10). MSME bills and retention are money (office only); the rest reach the
  // site. TDS certificates are statutory_due tickets counted on their own line (TDS_CERTIFICATE_LINE).
  ['msme_year_end', 'MSME bills to pay before 31 March'],
  ['retention_due', 'Retention falling due'],
  ['tds_certificate_due', 'TDS certificates to give'],
  ['dlp_ticket_overdue', 'Defect tickets past due'],
  ['hire_overdue', 'Hires past return date'],
  ['wages_unpaid', 'Wages not paid on time'],
  ['completion_near', 'Completion date near'],
  // Pass 11, 4.14: sites whose headcount reached the watch (3.6); for the site too, and not money.
  ['headcount_reached', 'Workers to ask about registration'],
  // Pass 12, 4.10: the two works reminders (2.5). Office only: they name a client and a booking.
  ['works_measured_not_billed', 'Measured, not billed'],
  ['works_final_account_due', 'All measured, no final account'],
  // Pass 13, 1.5: curing days not ticked after a pour; site work, no money.
  ['curing_due', 'Curing not recorded'],
  // Pass 13, 2.4: promises to pay whose date passed short; money, office only.
  ['promise_to_pay_due', 'Promised payments not received'],
  // Pass 13, 2.5: client cheques in hand whose date has come; money, office only.
  ['cheque_to_deposit', 'Cheques to deposit'],
  // Pass 13, 2.6: clients to thank and ask for a referral a week after a job; office only.
  ['after_job_follow_up', 'Clients to ask for a referral'],
];
/** The summary line a statutory_due ticket for a quarterly TDS statement (entity "tds_return:2026-Q3") counts on. */
export const TDS_STATEMENT_LINE = 'tds_statement_due';
/** Pass 10, 4.10: the line a statutory_due ticket for a quarter's TDS certificates (entity "tds_certificate:2026-Q3") counts on. */
export const TDS_CERTIFICATE_LINE = 'tds_certificate_due';
export const summaryLineOf = (source: string, entityId: string): string =>
  source === 'statutory_due' && entityId.startsWith('tds_return:')
    ? TDS_STATEMENT_LINE
    : source === 'statutory_due' && entityId.startsWith('tds_certificate:')
      ? TDS_CERTIFICATE_LINE
      : source;
export const SUMMARY_LIMIT = 1000;
const MORE = '…and more in the app';

/**
 * Today's summary as plain text for a WhatsApp message: one line per non-empty count, at
 * most 1,000 characters. Sources not named above are counted together as other alerts.
 */
export function summaryText(lines: readonly SummaryLine[]): string {
  const known = new Map(SUMMARY_LABEL);
  const by = new Map(lines.filter((l) => l.count > 0).map((l) => [l.source, l]));
  const out: string[] = [];
  for (const [source, label] of SUMMARY_LABEL) {
    const l = by.get(source);
    if (!l) continue;
    const detail = l.codes?.length ? ` (${l.codes.join(', ')})` : l.amountPaise ? ` (${rupeesText(l.amountPaise)})` : '';
    out.push(`${label}: ${l.count}${detail}`);
  }
  const other = lines.filter((l) => !known.has(l.source)).reduce((n, l) => n + l.count, 0);
  if (other > 0) out.push(`Other alerts: ${other}`);
  const text = out.length ? out.join('\n') : 'Nothing needs attention today.';
  if (text.length <= SUMMARY_LIMIT) return text;
  const room = text.slice(0, SUMMARY_LIMIT - MORE.length);
  const cut = Math.max(room.lastIndexOf(', '), room.lastIndexOf('\n'));
  return `${room.slice(0, cut + (room[cut] === ',' ? 2 : 1))}${MORE}`;
}
