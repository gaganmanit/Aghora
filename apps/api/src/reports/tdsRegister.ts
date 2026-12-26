import { and, asc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { fyOf, fyRange, TDS_PAYABLE_ACCOUNT, TDS_SECTIONS } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { todayIst } from '../approvals/workflow.js';
import type { DbOrTx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { parties } from '../db/schema/masters.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { commissions } from '../db/schema/sales.js';
import { findSetting } from '../masters/settings.js';

/** Pass 11, 1.3: the firm's TAN, quoted on every TDS statement; null until it is entered. */
export async function firmTan(db: DbOrTx): Promise<string | null> {
  const row = await findSetting(db, 'company.tan');
  return typeof row?.value === 'string' ? row.value : null;
}

export const PAN_MISSING = 'PAN missing (higher TDS may apply)';
/** TDS on channel partner commission. */
const COMMISSION_SECTION = '194H';
/** A deduction posted by hand (a journal voucher crediting TDS payable). */
const OTHER_SECTION = 'Other';
/** Documents whose TDS credits are deductions; any other debit to TDS payable is a deposit. */
const DEDUCTING_SOURCES = ['purchase_bill', 'ra_bill', 'commission'];

export type TdsStatus = 'paid' | 'due' | 'overdue';

export interface TdsMonth {
  month: string;
  section: string;
  deductedPaise: number;
  depositedPaise: number;
  shortPaise: number;
  dueOn: string;
  status: TdsStatus;
}

export interface TdsParty {
  partyId: string;
  name: string;
  pan: string | null;
  section: string;
  deductedPaise: number;
  note: string | null;
}

export interface TdsRegister {
  fy: string;
  /** Pass 11, 1.3: the firm's TAN (company.tan), or null until it is entered. */
  tan: string | null;
  today: string;
  months: TdsMonth[];
  parties: TdsParty[];
}

/** TDS deducted in a month is due on the 7th of the next month; March's on 30 April. */
export function tdsDueOn(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  if (m === 3) return `${y}-04-30`;
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return `${next}-07`;
}

const sectionOrder = (s: string) => {
  const i = (TDS_SECTIONS as readonly string[]).indexOf(s);
  return i >= 0 ? i : s === COMMISSION_SECTION ? TDS_SECTIONS.length : TDS_SECTIONS.length + 1;
};

/**
 * TDS deducted against TDS deposited, by month and section, for one financial year.
 * Deducted: credits to 2140 TDS Payable from posted purchase bills and RA bills (their
 * section) and commissions (194H), less the reversal of a cancelled one, in the month of the
 * original posting. Deposited: every other debit to 2140 (the challan payments), less the
 * reversals of cancelled ones, applied to the oldest unpaid month first, across years, so March's TDS paid in April counts.
 * A month is overdue when something is short and `today` is after its due date.
 */
export async function tdsRegister(db: DbOrTx, fy: string, today = todayIst()): Promise<TdsRegister> {
  const tds = await systemAccount(db, TDS_PAYABLE_ACCOUNT);
  const original = alias(journalEntries, 'original');
  const lines = await db
    .select({
      date: sql<string>`coalesce(${original.date}, ${journalEntries.date})::text`,
      sourceType: journalEntries.sourceType,
      partyId: journalLines.partyId,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      reversal: sql<boolean>`${journalEntries.reversalOf} is not null`,
      billSection: purchaseBills.tdsSection,
      raSection: raBills.tdsSection,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(original, eq(original.id, journalEntries.reversalOf))
    .leftJoin(purchaseBills, sql`${journalEntries.sourceType} = 'purchase_bill' and ${purchaseBills.id} = ${journalEntries.sourceId}`)
    .leftJoin(raBills, sql`${journalEntries.sourceType} = 'ra_bill' and ${raBills.id} = ${journalEntries.sourceId}`)
    .where(eq(journalLines.accountId, tds.id))
    .orderBy(asc(journalEntries.date));

  const deducted = new Map<string, number>();
  const byParty = new Map<string, number>();
  let deposits = 0;
  for (const l of lines) {
    const document = DEDUCTING_SOURCES.includes(l.sourceType);
    // A challan payment (a debit), or the reversal of one (a credit undoing it): deposits, debit
    // minus credit. A hand-posted credit is a deduction under "Other", and its reversal undoes it.
    if (!document && (l.reversal ? l.credit > 0 : l.debit > 0)) {
      deposits += l.debit - l.credit;
      continue;
    }
    const section = l.sourceType === 'commission' ? COMMISSION_SECTION : (l.billSection ?? l.raSection ?? OTHER_SECTION);
    const amount = l.credit - l.debit;
    const key = `${l.date.slice(0, 7)}|${section}`;
    deducted.set(key, (deducted.get(key) ?? 0) + amount);
    if (l.partyId && fyOf(l.date) === fy) {
      const pk = `${l.partyId}|${section}`;
      byParty.set(pk, (byParty.get(pk) ?? 0) + amount);
    }
  }

  const all = [...deducted.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([key, amount]) => {
      const [month, section] = key.split('|') as [string, string];
      return { month, section, amount };
    })
    .sort((a, b) => a.month.localeCompare(b.month) || sectionOrder(a.section) - sectionOrder(b.section));
  let left = deposits;
  const range = fyRange(fy);
  const months: TdsMonth[] = [];
  for (const r of all) {
    const depositedPaise = Math.max(0, Math.min(left, r.amount));
    left -= depositedPaise;
    if (`${r.month}-01` < range.from || `${r.month}-01` > range.to) continue;
    const shortPaise = r.amount - depositedPaise;
    const dueOn = tdsDueOn(r.month);
    const status: TdsStatus = shortPaise <= 0 ? 'paid' : today > dueOn ? 'overdue' : 'due';
    months.push({ month: r.month, section: r.section, deductedPaise: r.amount, depositedPaise, shortPaise, dueOn, status });
  }

  const ids = [...new Set([...byParty.keys()].map((k) => k.split('|')[0]!))];
  const info = new Map(
    ids.length === 0
      ? []
      : (await db.select({ id: parties.id, name: parties.name, pan: parties.pan }).from(parties).where(inArray(parties.id, ids))).map((p) => [p.id, p]),
  );
  const partyRows: TdsParty[] = [...byParty.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([key, deductedPaise]) => {
      const [partyId, section] = key.split('|') as [string, string];
      const p = info.get(partyId);
      const pan = p?.pan ?? null;
      return { partyId, name: p?.name ?? '', pan, section, deductedPaise, note: pan ? null : PAN_MISSING };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || sectionOrder(a.section) - sectionOrder(b.section));

  return { fy, tan: await firmTan(db), today, months, parties: partyRows };
}

// --- Pass 9, 1.4: quarterly statement working -------------------------------------------------

/** The note on a correction row: the quarter whose filed statement needs correcting. */
export function tdsCorrectionNote(date: string, cancelledOn: string): string {
  const m = Number(date.slice(5, 7));
  const y = Number(date.slice(0, 4));
  const fyStart = m >= 4 ? y : y - 1;
  const quarter = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
  return `Cancelled on ${cancelledOn}: correction statement needed for ${String(fyStart).slice(2)}-${String(fyStart + 1).slice(2)} Q${quarter}`;
}

export const TDS_QUARTER_NOTE = 'Form 26Q under the 1961 Act (may now be Form 140 under the Income-tax Act 2025). CA to confirm.';

export interface TdsDeduction {
  section: string;
  partyId: string | null;
  deductee: string;
  pan: string | null;
  /** "PAN missing (higher TDS may apply)" when the deductee has no PAN. */
  note: string | null;
  /** The date credited: the document's date. */
  date: string;
  /** The amount credited: the document's taxable value (null for a deduction posted by hand). */
  amountCreditedPaise: number | null;
  tdsPaise: number;
  rateBps: number | null;
  document: string;
  /**
   * Set on a correction row: a deduction of an earlier quarter cancelled in this one. Its TDS is
   * negative and the statement already filed for that quarter needs a correction statement.
   */
  correction: string | null;
}

export interface TdsQuarterMonth {
  month: string;
  /** TDS deposited against the month, the oldest month first, as the register applies it. */
  depositedPaise: number;
  /** The `tds_deposit` filing record of the month, or null ("Challan not recorded"). */
  challan: { date: string; reference: string } | null;
}

export interface TdsQuarter {
  fy: string;
  /** Pass 11, 1.3: the firm's TAN (company.tan), or null until it is entered. */
  tan: string | null;
  quarter: 1 | 2 | 3 | 4;
  from: string;
  to: string;
  dueOn: string;
  note: string;
  deductions: TdsDeduction[];
  challans: TdsQuarterMonth[];
}

/** The three months (YYYY-MM) of a quarter of FY "26-27": Q1 April to June ... Q4 January to March. */
export function quarterMonths(fy: string, quarter: 1 | 2 | 3 | 4): string[] {
  const start = 2000 + Number(fy.slice(0, 2));
  return [0, 1, 2].map((i) => {
    const m = 4 + (quarter - 1) * 3 + i; // 4..15
    const y = m > 12 ? start + 1 : start;
    return `${y}-${String(((m - 1) % 12) + 1).padStart(2, '0')}`;
  });
}

/** Form 26Q due dates: 31 July, 31 October, 31 January, 31 May. */
export function tdsQuarterDueOn(fy: string, quarter: 1 | 2 | 3 | 4): string {
  const start = 2000 + Number(fy.slice(0, 2));
  return ({ 1: `${start}-07-31`, 2: `${start}-10-31`, 3: `${start + 1}-01-31`, 4: `${start + 1}-05-31` } as const)[quarter];
}

function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * The working for a quarter's TDS statement: one row per posted deduction in the quarter (purchase
 * bill, RA bill, commission, or a hand-posted journal crediting 2140; a cancelled one is left out),
 * and for each month the challan from the filing record with the deposit the register applies.
 */
export async function tdsQuarter(db: DbOrTx, fy: string, quarter: 1 | 2 | 3 | 4): Promise<TdsQuarter> {
  const months = quarterMonths(fy, quarter);
  const from = `${months[0]}-01`;
  const to = monthEnd(months[2]!);
  const tds = await systemAccount(db, TDS_PAYABLE_ACCOUNT);
  const reversal = alias(journalEntries, 'reversal');
  /**
   * The deductions of a quarter stay as filed: one cancelled in the same quarter is left out, one
   * cancelled later stays in its own quarter and comes back as a negative "correction" row in the
   * quarter of the cancellation (review M-3).
   */
  const select = (where: SQL) =>
    db
      .select({
        date: sql<string>`${journalEntries.date}::text`,
        entryNo: journalEntries.entryNo,
        sourceType: journalEntries.sourceType,
        partyId: journalLines.partyId,
        credit: journalLines.creditPaise,
        reversalDate: sql<string | null>`${reversal.date}::text`,
        billSection: purchaseBills.tdsSection,
        billTaxable: purchaseBills.taxablePaise,
        billBps: purchaseBills.tdsBps,
        raSection: raBills.tdsSection,
        raGross: raBills.grossPaise,
        raBps: raBills.tdsBps,
        commissionBase: commissions.amountPaise,
        commissionBps: commissions.tdsBps,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .leftJoin(reversal, eq(reversal.reversalOf, journalEntries.id))
      .leftJoin(purchaseBills, sql`${journalEntries.sourceType} = 'purchase_bill' and ${purchaseBills.id} = ${journalEntries.sourceId}`)
      .leftJoin(raBills, sql`${journalEntries.sourceType} = 'ra_bill' and ${raBills.id} = ${journalEntries.sourceId}`)
      .leftJoin(commissions, sql`${journalEntries.sourceType} = 'commission' and ${commissions.id} = ${journalEntries.sourceId}`)
      .where(and(eq(journalLines.accountId, tds.id), sql`${journalLines.creditPaise} > 0`, sql`${journalEntries.reversalOf} is null`, where))
      .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo));
  const kept = await select(
    and(gte(journalEntries.date, from), lte(journalEntries.date, to), sql`(${reversal.id} is null or ${reversal.date} > ${to})`)!,
  );
  const cancelledLater = await select(
    and(sql`${journalEntries.date} < ${from}`, sql`${reversal.date} >= ${from}`, sql`${reversal.date} <= ${to}`)!,
  );
  const rows = [...kept.map((r) => ({ ...r, correction: false })), ...cancelledLater.map((r) => ({ ...r, correction: true }))];

  const ids = [...new Set(rows.map((r) => r.partyId).filter((p): p is string => !!p))];
  const info = new Map(
    ids.length === 0
      ? []
      : (await db.select({ id: parties.id, name: parties.name, pan: parties.pan }).from(parties).where(inArray(parties.id, ids))).map((p) => [p.id, p]),
  );
  const deductions: TdsDeduction[] = rows.map((r) => {
    const section = r.sourceType === 'commission' ? COMMISSION_SECTION : (r.billSection ?? r.raSection ?? OTHER_SECTION);
    const amountCreditedPaise = r.billTaxable ?? r.raGross ?? r.commissionBase ?? null;
    const rateBps = r.sourceType === 'purchase_bill' ? r.billBps : r.sourceType === 'ra_bill' ? r.raBps : r.sourceType === 'commission' ? r.commissionBps : null;
    const p = r.partyId ? info.get(r.partyId) : undefined;
    const pan = p?.pan ?? null;
    return {
      section,
      partyId: r.partyId,
      deductee: p?.name ?? '',
      pan,
      note: pan ? null : PAN_MISSING,
      date: r.date,
      amountCreditedPaise,
      tdsPaise: r.correction ? -r.credit : r.credit,
      rateBps: rateBps ?? null,
      document: r.entryNo,
      correction: r.correction ? tdsCorrectionNote(r.date, r.reversalDate!) : null,
    };
  });

  const register = await tdsRegister(db, fy);
  const filings = await db
    .select({ period: complianceFilings.period, filedOn: complianceFilings.filedOn, reference: complianceFilings.reference })
    .from(complianceFilings)
    .where(and(eq(complianceFilings.kind, 'tds_deposit'), inArray(complianceFilings.period, months)));
  const filed = new Map(filings.map((f) => [f.period, f]));
  const challans = months.map((month) => {
    const f = filed.get(month);
    return {
      month,
      depositedPaise: register.months.filter((m) => m.month === month).reduce((s, m) => s + m.depositedPaise, 0),
      challan: f ? { date: String(f.filedOn), reference: f.reference } : null,
    };
  });

  return { fy, tan: await firmTan(db), quarter, from, to, dueOn: tdsQuarterDueOn(fy, quarter), note: TDS_QUARTER_NOTE, deductions, challans };
}
