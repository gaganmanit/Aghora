import { and, asc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { DEPRECIATION_NOTE, ERROR_MESSAGES, fyRange, voucherCreateSchema, type DepreciationInput, type VoucherLine } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { hasAttachment } from '../approvals/workflow.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { depreciationRuns, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import type { AuditInfo } from '../procurement/common.js';
import { createVoucher, registerVoucherGuard, type VoucherDetail } from '../vouchers/service.js';

/** Pass 10, 1.7: one asset ledger's year on the depreciation sheet. */
export interface DepreciationRow {
  accountId: string;
  code: string;
  name: string;
  /** Balance on 1 April (written-down value brought in). */
  openingPaise: number;
  /** The year's debits, each taken at the full rate or, when ticked, half of it. */
  additions: Array<{ lineId: string; date: string; amountPaise: number; halfRate: boolean }>;
  /** The year's credits (sales and write-offs), depreciation journals aside. */
  salesPaise: number;
  /** The rate from the CA; null when none is typed, and then there is no figure. */
  rateBps: number | null;
  depreciationPaise: number | null;
  /** Opening + additions − sales − depreciation. */
  closingPaise: number;
}

export interface DepreciationSheet {
  fy: string;
  from: string;
  to: string;
  rows: DepreciationRow[];
  totalPaise: number;
  note: string;
}

const shortFy = (fy: string) => (fy.length === 7 ? fy.slice(2) : fy);

/** Every non-group ledger under 1200 Fixed Assets, at any depth, by code. */
async function assetLedgers(db: DbOrTx) {
  const root = await systemAccount(db, '1200');
  const all = await db.select({ id: accounts.id, code: accounts.code, name: accounts.name, parentId: accounts.parentId, isGroup: accounts.isGroup }).from(accounts).orderBy(asc(accounts.code));
  const under = new Set([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of all) if (a.parentId && under.has(a.parentId) && !under.has(a.id)) under.add(a.id), (grew = true);
  }
  return all.filter((a) => a.id !== root.id && under.has(a.id) && !a.isGroup);
}

/**
 * The year-end depreciation sheet for `fy` ("26-27"), from the books and the CA's rates.
 * Depreciation = max(0, opening − sales) × rate + Σ addition × rate × (half ? ½ : 1), to the paisa.
 * Entries with a line on 5970 are depreciation journals (and their reversals) and count as neither
 * additions nor sales. The rates, blocks and half-rate rule are the CA's: the sheet applies them.
 */
export async function depreciationSheet(db: DbOrTx, fy: string, input: DepreciationInput): Promise<DepreciationSheet> {
  const year = shortFy(fy);
  const { from, to } = fyRange(year);
  const ledgers = await assetLedgers(db);
  const ids = ledgers.map((l) => l.id);
  const dep = await systemAccount(db, '5970');
  const depEntries = db.select({ id: journalLines.entryId }).from(journalLines).where(eq(journalLines.accountId, dep.id));

  const opening = ids.length
    ? await db
        .select({ accountId: journalLines.accountId, paise: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .where(and(inArray(journalLines.accountId, ids), lt(journalEntries.date, from)))
        .groupBy(journalLines.accountId)
    : [];
  const year_lines = ids.length
    ? await db
        .select({ id: journalLines.id, accountId: journalLines.accountId, date: journalEntries.date, debitPaise: journalLines.debitPaise, creditPaise: journalLines.creditPaise })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .where(and(inArray(journalLines.accountId, ids), gte(journalEntries.date, from), lte(journalEntries.date, to), sql`${journalLines.entryId} not in (${depEntries})`))
        .orderBy(asc(journalEntries.date), asc(journalLines.id))
    : [];

  const rateOf = new Map(input.rates.map((r) => [r.accountId, r.rateBps]));
  const half = new Set(input.halfRate);
  const rows = ledgers.map((l): DepreciationRow => {
    const openingPaise = opening.find((o) => o.accountId === l.id)?.paise ?? 0;
    const mine = year_lines.filter((y) => y.accountId === l.id);
    const additions = mine.filter((y) => y.debitPaise > 0).map((y) => ({ lineId: y.id, date: y.date, amountPaise: y.debitPaise, halfRate: half.has(y.id) }));
    const salesPaise = mine.reduce((s, y) => s + y.creditPaise, 0);
    const rateBps = rateOf.get(l.id) ?? null;
    let depreciationPaise: number | null = null;
    if (rateBps !== null) {
      // In twentieths of a thousandth: base × rate × 2 + each addition × rate × (half ? 1 : 2), over 20,000.
      let num = BigInt(Math.max(0, openingPaise - salesPaise)) * BigInt(rateBps) * 2n;
      for (const a of additions) num += BigInt(a.amountPaise) * BigInt(rateBps) * (a.halfRate ? 1n : 2n);
      depreciationPaise = Number((num + 10_000n) / 20_000n);
    }
    const added = additions.reduce((s, a) => s + a.amountPaise, 0);
    return { accountId: l.id, code: l.code, name: l.name, openingPaise, additions, salesPaise, rateBps, depreciationPaise, closingPaise: openingPaise + added - salesPaise - (depreciationPaise ?? 0) };
  });
  return { fy: year, from, to, rows, totalPaise: rows.reduce((s, r) => s + (r.depreciationPaise ?? 0), 0), note: DEPRECIATION_NOTE };
}

/** The journal's lines for a sheet: Dr 5970 the total, Cr each asset ledger with its figure. */
async function depreciationLines(db: DbOrTx, sheet: DepreciationSheet): Promise<VoucherLine[]> {
  const dep = await systemAccount(db, '5970');
  const rows = sheet.rows.filter((r) => (r.depreciationPaise ?? 0) > 0);
  return [
    { accountId: dep.id, debitPaise: sheet.totalPaise, narration: 'Depreciation for the year' },
    ...rows.map((r) => ({ accountId: r.accountId, creditPaise: r.depreciationPaise!, narration: `${r.name} at ${r.rateBps! / 100}%` })),
  ];
}

/** The year's journal, if one is made and not cancelled. */
export async function depreciationJournalOf(db: DbOrTx, fy: string) {
  const [made] = await db
    .select({ voucherId: vouchers.id, status: vouchers.status, docNo: vouchers.docNo, createdAt: depreciationRuns.createdAt })
    .from(depreciationRuns)
    .innerJoin(vouchers, eq(vouchers.id, depreciationRuns.voucherId))
    .where(eq(depreciationRuns.fy, shortFy(fy)));
  return made && made.status !== 'cancelled' ? made : null;
}

/**
 * Drafts the year's depreciation journal, dated 31 March: Dr 5970 the total, Cr each asset ledger.
 * One per year: 409 DEPRECIATION_EXISTS while the earlier one is not cancelled. 422
 * NOTHING_TO_DEPRECIATE when no rate gives a figure.
 */
export async function makeDepreciationJournal(tx: Tx, fy: string, input: DepreciationInput, actor: Actor, audit: AuditInfo = {}): Promise<VoucherDetail> {
  const year = shortFy(fy);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`depreciation:${year}`}))`);
  const [existing] = await tx
    .select({ status: vouchers.status })
    .from(depreciationRuns)
    .innerJoin(vouchers, eq(vouchers.id, depreciationRuns.voucherId))
    .where(eq(depreciationRuns.fy, year));
  if (existing && existing.status !== 'cancelled') throw new DomainError('DEPRECIATION_EXISTS', 409, ERROR_MESSAGES.DEPRECIATION_EXISTS);
  if (existing) await tx.delete(depreciationRuns).where(eq(depreciationRuns.fy, year));

  const sheet = await depreciationSheet(tx, year, input);
  if (sheet.totalPaise <= 0) throw new DomainError('NOTHING_TO_DEPRECIATE', 422, ERROR_MESSAGES.NOTHING_TO_DEPRECIATE);
  const voucher = await createVoucher(
    tx,
    voucherCreateSchema.parse({ type: 'journal', date: sheet.to, narration: `Depreciation ${sheet.from.slice(0, 4)}-${sheet.to.slice(2, 4)} at the CA's rates`, lines: await depreciationLines(tx, sheet) }),
    actor,
    audit,
  );
  await tx.insert(depreciationRuns).values({ fy: year, voucherId: voucher.id, computed: sheet, createdBy: actor.id });
  return voucher;
}

/** The depreciation journal still has its date, no header project, and the lines made from its sheet. */
async function assertAsMade(
  tx: Tx,
  doc: { id: string; date: string; projectId: string | null },
  lines: ReadonlyArray<{ accountId: string; partyId: string | null; projectId: string | null; debitPaise: number; creditPaise: number }>,
) {
  const [row] = await tx.select({ computed: depreciationRuns.computed }).from(depreciationRuns).where(eq(depreciationRuns.voucherId, doc.id));
  if (!row) return false;
  const sheet = row.computed as DepreciationSheet;
  const changed = () => new DomainError('DEPRECIATION_CHANGED', 422, ERROR_MESSAGES.DEPRECIATION_CHANGED);
  if (doc.date !== sheet.to || doc.projectId != null) throw changed();
  const key = (l: { accountId: string; partyId?: string | null; projectId?: string | null; debitPaise?: number; creditPaise?: number }) =>
    [l.accountId, l.partyId ?? '', l.projectId ?? '', l.debitPaise ?? 0, l.creditPaise ?? 0].join('|');
  const made = (await depreciationLines(tx, sheet)).map(key).sort();
  const now = lines.map(key).sort();
  if (made.length !== now.length || made.some((k, i) => k !== now[i])) throw changed();
  return true;
}

registerVoucherGuard({
  async beforeSubmit(tx, doc, lines) {
    if (doc.type !== 'journal') return;
    if ((await assertAsMade(tx, doc, lines)) && !(await hasAttachment(tx, 'voucher', doc.id))) {
      throw new DomainError('DEPRECIATION_WORKING_REQUIRED', 422, ERROR_MESSAGES.DEPRECIATION_WORKING_REQUIRED);
    }
  },
  async beforeApprove(tx, doc, lines) {
    if (doc.type === 'journal') await assertAsMade(tx, doc, lines);
  },
});
