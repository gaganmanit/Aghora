import type { FastifyInstance } from 'fastify';
import { and, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sitesNotCounted } from '../site/cashCount.js';
import { can, COMPLIANCE_KIND_SHORT, DOC_TYPES, dueDates, fyOf, fyQuarterOf, periodLabel, monthSchema, RETENTION_PAYABLE_ACCOUNT, TDS_SECTION_393_NOTE, TDS_STATEMENT_FORM_NOTE, type ComplianceKind, type DocStatus, type DocType } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { untaggedRetention } from '../accounting/retention.js';
import { getDocType, isRegisteredDocType, mayRead, todayIst } from '../approvals/workflow.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import { bankAccounts, reconciliationStatement } from '../bank/reco.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, fiscalPeriods, journalEntries, journalLines } from '../db/schema/accounting.js';
import { bankStatementLines, bankStatements } from '../db/schema/bank.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { users } from '../db/schema/identity.js';
import { attendance } from '../db/schema/labour.js';
import { gstMonthSummary } from '../gst/routes.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { dueOptions } from '../alerts/statutoryDue.js';
import { docLabel } from '../alerts/notifications.js';
import { msmeDues } from '../reports/msmeDues.js';
import { tdsRegister } from '../reports/tdsRegister.js';
import { plusDays } from './outstanding.js';

/**
 * Pass 8, 4.8: design 8 "Month close" (docs/research/dashboards/pass-08.md). The checks advise and
 * come from the books; nobody ticks a box. The existing lock (`POST /api/periods/:month/lock`)
 * stays the only way to lock; with open documents in the month only the owner may lock.
 */

/**
 * Document types whose approval posts to the ledger: a draft of one dated in a locked month can no
 * longer post. Review I-3: read from the registry (each type says whether it posts), so a new
 * posting type is counted without anyone adding it here.
 */
export function postingDocTypes(): DocType[] {
  return DOC_TYPES.filter((t) => isRegisteredDocType(t) && getDocType(t).postsToLedger);
}
const OPEN: DocStatus[] = ['draft', 'submitted', 'verified'];
/** Where each posting document opens; `monthLockCoverage.test.ts` fails if a posting type has none. */
export const POSTING_DOC_PATHS: Partial<Record<DocType, string>> = {
  voucher: '/vouchers/',
  purchase_bill: '/bills/',
  sales_invoice: '/invoices/',
  wage_sheet: '/labour/wage-sheets/',
  grn: '/deliveries/',
  ra_bill: '/ra-bills/',
  debit_note: '/debit-notes/',
  sales_credit_note: '/credit-notes/',
  wastage: '/stock-control/wastage/',
  stock_audit: '/stock-control/audits/',
  stock_transfer: '/stock-control/transfers/',
  asset_writeoff: '/assets/write-offs/',
  site_cash: '/site-cash/',
  // Pass 11, 1.1: the one opening document.
  opening_balance: '/opening-balances/',
};

export interface OpenDocument {
  docType: DocType;
  label: string;
  id: string;
  date: string;
  status: DocStatus;
  amountPaise: number;
  narration: string;
  link: string;
}

/** Draft, submitted and verified posting documents dated from `from` to `to`, oldest first; with `user`, only those they may read. */
export async function openDocuments(db: DbOrTx, from: string, to: string, user?: AuthUser): Promise<OpenDocument[]> {
  const out: OpenDocument[] = [];
  for (const docType of postingDocTypes()) {
    const def = getDocType(docType);
    for (const d of await def.listByStatus(db, OPEN)) {
      if (d.date < from || d.date > to) continue;
      if (user && !mayRead(def, user, d)) continue;
      out.push({ docType, label: docLabel(docType), id: d.id, date: d.date, status: d.status, amountPaise: d.amountPaise, narration: d.narration, link: POSTING_DOC_PATHS[docType] ? `${POSTING_DOC_PATHS[docType]}${d.id}` : '/approvals' });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

export type CheckState = 'open' | 'clear' | 'info' | 'error';
export interface CloseCheck {
  id: 'open_documents' | 'attendance' | 'bank_lines' | 'bank_balance' | 'goods_not_billed' | 'gstr2b' | 'retention' | 'site_cash_counted';
  area: string;
  title: string;
  state: CheckState;
  count?: number;
  detail: string;
  link: string;
}
/** Review M-4: the Month close GSTR-3B amount does not include Rule 37 (180-day) reversals. */
export const GSTR3B_ESTIMATE_NOTE = 'Estimate before Rule 37 reversals. CA to confirm.';
export interface TaxDate {
  kind: ComplianceKind;
  label: string;
  period: string;
  /** Null for a quarterly GST return whose day is not entered in Settings yet (Pass 9, 4.5). */
  dueOn: string | null;
  /** TDS short or the GSTR-3B estimate; null when there is nothing to show. */
  amountPaise: number | null;
  state: 'filed' | 'paid' | 'due' | 'overdue' | 'date_passed' | 'none';
  text: string;
  note: string | null;
  filed: { filedOn: string; reference: string } | null;
}

const monthStart = (m: string) => `${m}-01`;
const monthEnd = (m: string) => plusDays(monthStart(nextMonthOf(m)), -1);
function nextMonthOf(m: string) {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
}
function prevMonthOf(m: string) {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}

/** One check; a failure reads "Could not check", never "Clear". */
async function guarded(base: Pick<CloseCheck, 'id' | 'area' | 'title' | 'link'>, run: () => Promise<Omit<CloseCheck, 'id' | 'area' | 'title' | 'link'>>): Promise<CloseCheck> {
  try {
    return { ...base, ...(await run()) };
  } catch {
    return { ...base, state: 'error', detail: 'Could not check' };
  }
}

export async function monthClose(db: DbOrTx, user: AuthUser, q: { month?: string; today: string }) {
  const thisMonth = q.today.slice(0, 7);
  const [first] = await db.select({ id: journalEntries.id }).from(journalEntries).limit(1);
  const months = (
    await db
      .select({ month: sql<string>`to_char(${journalEntries.date}, 'YYYY-MM')` })
      .from(journalEntries)
      .where(sql`${journalEntries.date} < ${monthStart(thisMonth)}::date`)
      .groupBy(sql`1`)
      .orderBy(sql`1`)
  ).map((r) => r.month);
  const locks = await db
    .select({ month: sql<string>`to_char(${fiscalPeriods.month}, 'YYYY-MM')`, lockedAt: fiscalPeriods.lockedAt, lockedByName: users.name })
    .from(fiscalPeriods)
    .leftJoin(users, eq(users.id, fiscalPeriods.lockedBy))
    .where(isNotNull(fiscalPeriods.lockedAt));
  const lockedBy = new Map(locks.map((l) => [l.month, l]));
  const unlocked = months.filter((m) => !lockedBy.has(m));
  const month = q.month ?? unlocked[0] ?? prevMonthOf(thisMonth);
  const from = monthStart(month);
  const to = monthEnd(month);

  // Open documents of every unlocked month in one pass, then this month's.
  const lastClosable = monthEnd(prevMonthOf(thisMonth));
  const earliest = unlocked[0] && monthStart(unlocked[0]) < from ? monthStart(unlocked[0]) : from;
  const allOpen = await openDocuments(db, earliest, lastClosable > to ? lastClosable : to, user);
  const docs = allOpen.filter((d) => d.date >= from && d.date <= to);
  const banks = await bankAccounts(db).catch(() => [] as Awaited<ReturnType<typeof bankAccounts>>);
  const bankRows = await Promise.all(
    banks.map(async (b) => {
      const [lines] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(bankStatementLines)
        .where(and(eq(bankStatementLines.accountId, b.id), lte(bankStatementLines.date, to), inArray(bankStatementLines.status, ['unmatched', 'voucher_pending'])));
      const [stmt] = await db.select({ ends: sql<string | null>`max(${bankStatements.toDate})::text` }).from(bankStatements).where(eq(bankStatements.accountId, b.id));
      const reco = await reconciliationStatement(db, b.id, to);
      return { accountId: b.id, name: b.name, unmatched: lines?.n ?? 0, statementEnds: stmt?.ends ?? null, differencePaise: reco.differencePaise };
    }),
  );
  const gst = await gstMonthSummary(db, month).catch(() => null);

  const checks: CloseCheck[] = [
    await guarded({ id: 'open_documents', area: 'Entries', title: 'Documents not posted', link: '/approvals' }, async () => ({
      state: docs.length ? 'open' : 'clear',
      count: docs.length,
      detail: docs.length ? `${docs.length} document${docs.length === 1 ? '' : 's'} dated in ${monthText(month)} not posted` : 'Every document dated in the month is posted',
    })),
    await guarded({ id: 'attendance', area: 'Entries', title: 'Attendance not on a wage sheet', link: '/labour/wage-sheets' }, async () => {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(attendance)
        .where(and(gte(attendance.date, from), lte(attendance.date, to), sql`${attendance.status} <> 'A'`, isNull(attendance.wageSheetId)));
      const n = r?.n ?? 0;
      return { state: n ? 'open' : 'clear', count: n, detail: n ? `Attendance not on a wage sheet: ${n}` : 'All attendance is on a wage sheet' };
    }),
    await guarded({ id: 'bank_lines', area: 'Bank', title: 'Statement lines matched', link: '/bank-reco' }, async () => {
      if (!bankRows.length) return { state: 'info', detail: 'No bank accounts set up' };
      const n = bankRows.reduce((s, b) => s + b.unmatched, 0);
      const parts = bankRows.map((b) => `${b.name}: ${b.statementEnds ? `${b.unmatched} line${b.unmatched === 1 ? '' : 's'} unmatched, statement ends ${dateText(b.statementEnds)}` : 'statement not imported'}`);
      const missing = bankRows.some((b) => !b.statementEnds);
      return { state: n || missing ? 'open' : 'clear', count: n, detail: parts.join('; ') };
    }),
    await guarded({ id: 'bank_balance', area: 'Bank', title: 'Books agree with the statement', link: '/bank-reco' }, async () => {
      if (!bankRows.length) return { state: 'info', detail: 'No bank accounts set up' };
      const off = bankRows.filter((b) => b.differencePaise !== 0);
      const parts = off.map((b) => (b.differencePaise === null ? `${b.name}: no statement balance` : `${b.name}: books and statement differ by ${rupeesText(Math.abs(b.differencePaise))}`));
      return { state: off.length ? 'open' : 'clear', count: off.length, detail: off.length ? parts.join('; ') : `Books agree with the statement on ${dateText(to)}` };
    }),
    await guarded({ id: 'goods_not_billed', area: 'Purchases', title: 'Goods received, not billed', link: `/reports?tab=goods-not-billed&asOf=${to}` }, async () => {
      const [r] = await db
        .select({ paise: sql<string>`coalesce(sum(${journalLines.creditPaise} - ${journalLines.debitPaise}), 0)::text` })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
        .where(and(eq(accounts.systemKey, '2170'), lte(journalEntries.date, to)));
      const paise = Number(r?.paise ?? 0);
      // Information, not a failed check: a late delivery is often billed the next month.
      return { state: 'info', detail: paise > 0 ? `Goods received, not billed: ${rupeesText(paise)}` : paise < 0 ? `Billed ahead of delivery: ${rupeesText(-paise)}` : 'Every delivery is billed' };
    }),
    await guarded({ id: 'gstr2b', area: 'GST', title: 'GSTR-2B matched', link: `/gst?period=${month}` }, async () => {
      if (!gst) throw new Error('gst');
      const r = gst.reconciliation;
      if (!r.import) return { state: 'open', detail: 'GSTR-2B not imported' };
      if (r.staleCount > 0) return { state: 'open', count: r.staleCount, detail: `GSTR-2B re-imported: ${r.staleCount} rows to reconcile again` };
      if (r.openIssues > 0) return { state: 'open', count: r.openIssues, detail: `${r.openIssues} open issue${r.openIssues === 1 ? '' : 's'}, ITC at risk ${rupeesText(r.itcAtRiskPaise)}` };
      return { state: 'clear', count: 0, detail: 'GSTR-2B imported; no open issues' };
    }),
    await guarded({ id: 'retention', area: 'GST/TDS', title: 'Retention tagged to project and contractor', link: '/reports?tab=retention' }, async () => {
      const account = await systemAccount(db, RETENTION_PAYABLE_ACCOUNT);
      const rows = await untaggedRetention(db, account.id);
      return { state: rows.length ? 'open' : 'clear', count: rows.length, detail: rows.length ? `Retention without a project or contractor: ${rows.length}` : 'Retention without a contractor: none' };
    }),
    // Pass 10, 3.5 (Group 3): an active site with cash in the books at the month end and no count in the month.
    await guarded({ id: 'site_cash_counted', area: 'Site', title: 'Site cash counted', link: '/site-cash' }, async () => {
      const rows = await sitesNotCounted(db, from, to);
      return { state: rows.length ? 'open' : 'clear', count: rows.length, detail: rows.length ? `Site cash not counted in ${monthText(month)}: ${rows.map((r) => r.code).join(', ')}` : 'Every site with cash was counted in the month' };
    }),
  ];

  // Pass 9, 4.5: the month's own items, and the quarter's when the month ends one.
  const filings = await db.select().from(complianceFilings).where(inArray(complianceFilings.period, [month, fyQuarterOf(month)]));
  const filingOf = (kind: ComplianceKind, period: string) => filings.find((f) => f.kind === kind && f.period === period) ?? null;
  const tds = await tdsRegister(db, fyOf(from), q.today).catch(() => null);
  const tdsMonth = (tds?.months ?? []).filter((m) => m.month === month);
  const taxDates: TaxDate[] = dueDates(month, await dueOptions(db)).map((d) => {
    const f = filingOf(d.kind, d.period);
    const filed = f ? { filedOn: f.filedOn, reference: f.reference } : null;
    const base = { kind: d.kind, label: `${COMPLIANCE_KIND_SHORT[d.kind]} for ${periodLabel(d.period)}`, period: d.period, dueOn: d.dueOn, filed };
    if (d.dueOn === null) return { ...base, amountPaise: null, state: 'none', text: d.note ?? 'Date not set', note: 'CA to confirm the quarterly days.' };
    if (d.kind === 'tds_return') {
      const note = TDS_STATEMENT_FORM_NOTE;
      if (filed) return { ...base, amountPaise: null, state: 'filed', text: `Filed ${dateText(filed.filedOn)}, token ${filed.reference}`, note };
      if (q.today > d.dueOn) return { ...base, amountPaise: null, state: 'date_passed', text: 'Date passed, check the portal', note };
      return { ...base, amountPaise: null, state: 'due', text: `Due ${dateText(d.dueOn)}`, note };
    }
    if (d.kind === 'tds_deposit') {
      const deducted = tdsMonth.reduce((s, m) => s + m.deductedPaise, 0);
      const short = tdsMonth.reduce((s, m) => s + m.shortPaise, 0);
      const note = TDS_SECTION_393_NOTE;
      if (!tds) return { ...base, amountPaise: null, state: 'none', text: 'Could not check', note };
      if (deducted === 0 && !filed) return { ...base, amountPaise: null, state: 'none', text: 'No TDS recorded for this month', note };
      if (short === 0) return { ...base, amountPaise: deducted, state: 'paid', text: filed ? `Deposited ${dateText(filed.filedOn)}, challan ${filed.reference}` : 'Paid', note };
      const late = q.today > d.dueOn!;
      return { ...base, amountPaise: short, state: late ? 'overdue' : 'due', text: late ? `${rupeesText(short)} overdue since ${dateText(d.dueOn)}` : `${rupeesText(short)} due ${dateText(d.dueOn)}`, note };
    }
    // A return is "Filed" only from its filing record; otherwise the portal is the place to check.
    const estimate = d.kind === 'gstr3b' && gst ? Math.max(0, gst.netPayablePaise) : null;
    const note = estimate === null ? null : GSTR3B_ESTIMATE_NOTE;
    if (filed) return { ...base, amountPaise: estimate, state: 'filed', text: `Filed ${dateText(filed.filedOn)}, ARN ${filed.reference}`, note };
    if (q.today > d.dueOn) return { ...base, amountPaise: estimate, state: 'date_passed', text: 'Date passed, check the portal', note };
    return { ...base, amountPaise: estimate, state: 'due', text: `Due ${dateText(d.dueOn)}`, note };
  });

  const msme = await msmeDues(db, q.today).catch(() => null);
  const soon = plusDays(q.today, 7);
  const lock = lockedBy.get(month) ?? null;
  return {
    month,
    today: q.today,
    hasPostings: !!first,
    locked: lock ? { lockedAt: lock.lockedAt, lockedByName: lock.lockedByName } : null,
    canLock: can(user.role, 'periods.lock'),
    checks,
    checksClear: checks.filter((c) => c.state === 'clear').length,
    checksTotal: checks.filter((c) => c.state !== 'info').length,
    openDocuments: { count: docs.length, rows: docs.slice(0, 20) },
    bank: bankRows,
    taxDates,
    msme: msme
      ? {
          late: msme.bills.filter((b) => b.status === 'Late').length,
          latePaise: msme.bills.filter((b) => b.status === 'Late').reduce((s, b) => s + b.outstandingPaise, 0),
          dueSoon: msme.bills.filter((b) => b.status === 'Due' && b.dueDate <= soon).length,
        }
      : null,
    otherUnlocked: unlocked.filter((m) => m !== month).map((m) => ({ month: m, openDocuments: allOpen.filter((d) => d.date.startsWith(m)).length })),
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-11 → Nov 2026. */
export const monthText = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

const query = z.object({ month: monthSchema.optional() }).strict();

export async function monthCloseRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/dashboard/month-close', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req, reply) => {
    const q = query.parse(req.query);
    reply.header('cache-control', 'no-store');
    return app.db.transaction((tx) => monthClose(tx, req.user, { month: q.month, today: todayIst() }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });
}

/** Open posting documents dated in a month, whoever may read them (for the lock rule). */
export async function openDocumentCount(db: DbOrTx, month: string): Promise<number> {
  return (await openDocuments(db, monthStart(month), monthEnd(month))).length;
}
