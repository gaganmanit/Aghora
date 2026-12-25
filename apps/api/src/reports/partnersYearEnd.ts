import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  fyRange,
  PARTNERS_CA_NOTE,
  PARTNERS_MAX_INTEREST_BPS,
  PARTNERS_NO_INTEREST_NOTE,
  voucherCreateSchema,
  type VoucherLine,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { hasAttachment } from '../approvals/workflow.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { partnerYearEnds, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import type { AuditInfo } from '../procurement/common.js';
import { createVoucher, registerVoucherGuard, type VoucherDetail } from '../vouchers/service.js';
import { profitAndLoss } from './financialStatements.js';

/** Pass 8, 1.4: interest, remuneration and profit shares of the partners for a financial year. */
export interface PartnerYearEndRow {
  partyId: string;
  name: string;
  shareBps: number;
  /** Average capital over the year: the sum of each day's closing capital balance over the days. */
  weightedCapitalPaise: number;
  interestPaise: number;
  /** What the deed allows, as asked for. */
  deedRemunerationPaise: number;
  /** What is booked: the deed amount, cut in proportion when the total is above the 40(b) limit. */
  remunerationPaise: number;
  sharePaise: number;
}

export interface PartnersYearEnd {
  fy: string;
  from: string;
  to: string;
  profitBeforePartnersPaise: number;
  interestBps: number | null;
  partners: PartnerYearEndRow[];
  bookProfitPaise: number;
  remunerationLimitPaise: number;
  remunerationDeedPaise: number;
  remunerationBookedPaise: number;
  remainderPaise: number;
  notes: string[];
}

const THREE_LAKH = 300_000_00;
const SIX_LAKH = 600_000_00;

/** The 40(b) remuneration limit on a book profit (paise). CA to confirm under the 2025 Act. */
export function remunerationLimit(bookProfitPaise: number): number {
  if (bookProfitPaise <= 0) return THREE_LAKH;
  return Math.max(THREE_LAKH, Math.round(0.9 * Math.min(bookProfitPaise, SIX_LAKH))) + Math.round(0.6 * Math.max(bookProfitPaise - SIX_LAKH, 0));
}

/**
 * Splits `total` over `weights` in proportion, in whole paise, so the parts add up exactly:
 * each takes the floor of its exact part and the paise left go to the largest remainders.
 */
function prorate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((s, x) => s + BigInt(x), 0n);
  if (sum === 0n) return weights.map(() => 0);
  const T = BigInt(total);
  const parts = weights.map((x) => ({ q: (T * BigInt(x)) / sum, r: (T * BigInt(x)) % sum }));
  let left = T - parts.reduce((s, p) => s + p.q, 0n);
  const order = parts.map((_, i) => i).sort((a, b) => (parts[b]!.r > parts[a]!.r ? 1 : parts[b]!.r < parts[a]!.r ? -1 : a - b));
  for (const i of order) {
    if (left <= 0n) break;
    parts[i]!.q += 1n;
    left -= 1n;
  }
  return parts.map((p) => Number(p.q));
}

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** Partners with their capital and current ledgers (3100 and 3200 children), by name. Pass 11, 1.1: exported for the opening. */
export async function partnerLedgers(db: DbOrTx) {
  const capitalGroup = await systemAccount(db, '3100');
  const currentGroup = await systemAccount(db, '3200');
  const rows = await db
    .select({ partyId: parties.id, name: parties.name, shareBps: parties.profitShareBps, accountId: accounts.id, parentId: accounts.parentId })
    .from(parties)
    .innerJoin(accounts, eq(accounts.partyId, parties.id))
    .where(and(eq(parties.type, 'partner'), inArray(accounts.parentId, [capitalGroup.id, currentGroup.id])))
    .orderBy(parties.name, accounts.code);
  const byParty = new Map<string, { partyId: string; name: string; shareBps: number; capitalId?: string; currentId?: string }>();
  for (const r of rows) {
    const p = byParty.get(r.partyId) ?? { partyId: r.partyId, name: r.name, shareBps: r.shareBps ?? 0 };
    if (r.parentId === capitalGroup.id) p.capitalId ??= r.accountId;
    else p.currentId ??= r.accountId;
    byParty.set(r.partyId, p);
  }
  return [...byParty.values()];
}

/**
 * The partners' year-end working for `fy` ("26-27"):
 * - profit before partners: the year's profit plus what is already charged to 5950 and 5960;
 * - interest on the daily capital balance at the deed's rate (setting `partners.interest_bps`);
 * - remuneration as the deed gives it, capped at the 40(b) limit on book profit;
 * - the rest shared by profit share, the rounding paise to the largest share.
 * 422 INTEREST_ABOVE_12 above 12%; 422 NO_PARTNERS without partners or shares; 422 NOT_A_PARTNER.
 */
export async function partnersYearEnd(db: DbOrTx, fy: string, remuneration: ReadonlyArray<{ partyId: string; deedPaise: number }>): Promise<PartnersYearEnd> {
  const year = fy.length === 7 ? fy.slice(2) : fy;
  const { from, to } = fyRange(year);
  const interestBps = await getSetting<number | null>(db, 'partners.interest_bps').catch(() => null);
  if (interestBps !== null && interestBps > PARTNERS_MAX_INTEREST_BPS) throw new DomainError('INTEREST_ABOVE_12', 422, ERROR_MESSAGES.INTEREST_ABOVE_12);

  const ledgers = await partnerLedgers(db);
  const totalBps = ledgers.reduce((s, p) => s + p.shareBps, 0);
  if (ledgers.length === 0 || totalBps === 0) throw new DomainError('NO_PARTNERS', 422, ERROR_MESSAGES.NO_PARTNERS);
  const deedOf = new Map(remuneration.map((r) => [r.partyId, r.deedPaise]));
  for (const id of deedOf.keys()) {
    if (!ledgers.some((p) => p.partyId === id)) throw new DomainError('NOT_A_PARTNER', 422, ERROR_MESSAGES.NOT_A_PARTNER);
  }

  // Profit before anything charged for the partners.
  const pl = await profitAndLoss(db, from, to);
  const partnerCharges = await Promise.all(['5950', '5960'].map((k) => systemAccount(db, k)));
  const [charged] = await db
    .select({ paise: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(inArray(journalLines.accountId, partnerCharges.map((a) => a.id)), gte(journalEntries.date, from), lte(journalEntries.date, to)));
  const profitBeforePartnersPaise = pl.profitPaise + (charged?.paise ?? 0);

  // Sum over the year's days of each capital ledger's closing balance (credit minus debit).
  const n = days(from, to);
  const capitalIds = ledgers.map((p) => p.capitalId).filter((id): id is string => !!id);
  const dayBalances = new Map<string, bigint>();
  if (capitalIds.length > 0) {
    const rows = await db
      .select({
        accountId: journalLines.accountId,
        total: sql<string>`coalesce(sum((${journalLines.creditPaise} - ${journalLines.debitPaise})::numeric * (${to}::date - greatest(${journalEntries.date}, ${from}::date) + 1)), 0)::text`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(inArray(journalLines.accountId, capitalIds), lte(journalEntries.date, to)))
      .groupBy(journalLines.accountId);
    for (const r of rows) dayBalances.set(r.accountId, BigInt(r.total));
  }
  const divRound = (num: bigint, den: bigint) => {
    const neg = num < 0n;
    const a = neg ? -num : num;
    const q = (2n * a + den) / (2n * den);
    return Number(neg ? -q : q);
  };

  const rows: PartnerYearEndRow[] = ledgers.map((p) => {
    const sum = p.capitalId ? (dayBalances.get(p.capitalId) ?? 0n) : 0n;
    const interest = interestBps ? Math.max(0, divRound(sum * BigInt(interestBps), 10_000n * BigInt(n))) : 0;
    return {
      partyId: p.partyId,
      name: p.name,
      shareBps: p.shareBps,
      weightedCapitalPaise: divRound(sum, BigInt(n)),
      interestPaise: interest,
      deedRemunerationPaise: deedOf.get(p.partyId) ?? 0,
      remunerationPaise: 0,
      sharePaise: 0,
    };
  });

  const interestTotal = rows.reduce((s, r) => s + r.interestPaise, 0);
  const bookProfitPaise = profitBeforePartnersPaise - interestTotal;
  const remunerationLimitPaise = remunerationLimit(bookProfitPaise);
  const remunerationDeedPaise = rows.reduce((s, r) => s + r.deedRemunerationPaise, 0);
  const remunerationBookedPaise = Math.min(remunerationDeedPaise, remunerationLimitPaise);
  const booked =
    remunerationBookedPaise === remunerationDeedPaise ? rows.map((r) => r.deedRemunerationPaise) : prorate(remunerationBookedPaise, rows.map((r) => r.deedRemunerationPaise));
  rows.forEach((r, i) => (r.remunerationPaise = booked[i]!));

  const remainderPaise = profitBeforePartnersPaise - interestTotal - remunerationBookedPaise;
  // Each share rounded on its own; the paise left over go to the largest share.
  const sign = remainderPaise < 0 ? -1 : 1;
  rows.forEach((r) => (r.sharePaise = sign * divRound(BigInt(Math.abs(remainderPaise)) * BigInt(r.shareBps), BigInt(totalBps))));
  const largest = rows.reduce((best, r) => (r.shareBps > best.shareBps ? r : best), rows[0]!);
  largest.sharePaise += remainderPaise - rows.reduce((s, r) => s + r.sharePaise, 0);

  const notes = [PARTNERS_CA_NOTE];
  if (interestBps === null) notes.push(PARTNERS_NO_INTEREST_NOTE);
  if (remunerationBookedPaise < remunerationDeedPaise) notes.push('The deed remuneration is above the 40(b) limit, so each partner is booked a cut amount in proportion.');
  if (totalBps !== 10_000) notes.push(`The profit shares add up to ${(totalBps / 100).toFixed(2)}%, not 100%. The rest is shared in the same proportion.`);
  if (rows.some((r) => !ledgers.find((p) => p.partyId === r.partyId)!.currentId)) notes.push('A partner has no current account ledger.');

  return {
    fy: year,
    from,
    to,
    profitBeforePartnersPaise,
    interestBps,
    partners: rows,
    bookProfitPaise,
    remunerationLimitPaise,
    remunerationDeedPaise,
    remunerationBookedPaise,
    remainderPaise,
    notes,
  };
}

/** The year-end journal's lines for a working `r` (the same each time it is read). */
async function yearEndLines(tx: DbOrTx, r: PartnersYearEnd): Promise<VoucherLine[]> {
  const ledgers = new Map((await partnerLedgers(tx)).map((p) => [p.partyId, p]));
  const [interest, remunerationAcc, transferred] = await Promise.all(['5950', '5960', '3300'].map((k) => systemAccount(tx, k)));
  const side = (paise: number) => (paise >= 0 ? { debitPaise: paise } : { creditPaise: -paise });
  const credit = (paise: number) => (paise >= 0 ? { creditPaise: paise } : { debitPaise: -paise });
  const lines: VoucherLine[] = [];
  const interestTotal = r.partners.reduce((s, p) => s + p.interestPaise, 0);
  if (interestTotal > 0) lines.push({ accountId: interest!.id, debitPaise: interestTotal, narration: "Interest on partners' capital" });
  if (r.remunerationBookedPaise > 0) lines.push({ accountId: remunerationAcc!.id, debitPaise: r.remunerationBookedPaise, narration: "Partners' remuneration (40(b) limit)" });
  if (r.remainderPaise !== 0) lines.push({ accountId: transferred!.id, ...side(r.remainderPaise), narration: 'Profit after interest and remuneration, shared' });
  for (const p of r.partners) {
    const total = p.interestPaise + p.remunerationPaise + p.sharePaise;
    const currentId = ledgers.get(p.partyId)?.currentId;
    if (total === 0) continue;
    if (!currentId) throw new DomainError('NO_PARTNERS', 422, ERROR_MESSAGES.NO_PARTNERS);
    lines.push({ accountId: currentId, partyId: p.partyId, ...credit(total), narration: `${p.name}: interest, remuneration and share` });
  }
  return lines;
}

/**
 * Makes the year's draft journal, dated 31 March: Dr 5950 interest, Dr 5960 remuneration,
 * Dr 3300 the remainder (Cr when it is a loss), and each partner's current account with
 * their interest, remuneration and share (credited, or debited when the total is a loss).
 * One per year: 409 YEAR_END_EXISTS while the earlier journal is not cancelled.
 */
export async function makePartnersJournal(
  tx: Tx,
  fy: string,
  remuneration: ReadonlyArray<{ partyId: string; deedPaise: number }>,
  actor: Actor,
  audit: AuditInfo = {},
): Promise<VoucherDetail> {
  const year = fy.length === 7 ? fy.slice(2) : fy;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`partners-year-end:${year}`}))`);
  const [existing] = await tx
    .select({ voucherId: partnerYearEnds.voucherId, status: vouchers.status })
    .from(partnerYearEnds)
    .innerJoin(vouchers, eq(vouchers.id, partnerYearEnds.voucherId))
    .where(eq(partnerYearEnds.fy, year));
  if (existing && existing.status !== 'cancelled') throw new DomainError('YEAR_END_EXISTS', 409, ERROR_MESSAGES.YEAR_END_EXISTS);
  if (existing) await tx.delete(partnerYearEnds).where(eq(partnerYearEnds.fy, year));

  const r = await partnersYearEnd(tx, year, remuneration);
  const lines = await yearEndLines(tx, r);
  const input = voucherCreateSchema.parse({
    type: 'journal',
    date: r.to,
    narration: `Partners' year-end ${r.from.slice(0, 4)}-${r.to.slice(2, 4)}: interest, remuneration and profit shares`,
    lines,
  });
  const voucher = await createVoucher(tx, input, actor, audit);
  await tx.insert(partnerYearEnds).values({ fy: year, voucherId: voucher.id, computed: r, createdBy: actor.id });
  return voucher;
}

/**
 * Review M-5: the year-end journal still has the lines made from its working (narrations aside).
 * Re-review N-3: and its date (31 March of the year) and no header project, which would move the
 * entry into the next year or tag every line to a site.
 */
async function assertJournalAsMade(
  tx: Tx,
  doc: { id: string; date: string; projectId: string | null },
  lines: ReadonlyArray<{ accountId: string; partyId: string | null; projectId: string | null; debitPaise: number; creditPaise: number }>,
) {
  const [row] = await tx.select({ computed: partnerYearEnds.computed }).from(partnerYearEnds).where(eq(partnerYearEnds.voucherId, doc.id));
  if (!row) return false;
  const computed = row.computed as PartnersYearEnd;
  if (doc.date !== computed.to || doc.projectId != null) {
    throw new DomainError('PARTNERS_JOURNAL_CHANGED', 422, ERROR_MESSAGES.PARTNERS_JOURNAL_CHANGED);
  }
  const key = (l: { accountId: string; partyId?: string | null; projectId?: string | null; debitPaise?: number; creditPaise?: number }) =>
    [l.accountId, l.partyId ?? '', l.projectId ?? '', l.debitPaise ?? 0, l.creditPaise ?? 0].join('|');
  const made = (await yearEndLines(tx, computed)).map(key).sort();
  const now = lines.map(key).sort();
  if (made.length !== now.length || made.some((k, i) => k !== now[i])) throw new DomainError('PARTNERS_JOURNAL_CHANGED', 422, ERROR_MESSAGES.PARTNERS_JOURNAL_CHANGED);
  return true;
}

/** The CA's working is attached before the year-end journal goes for approval, and its lines are as made. */
registerVoucherGuard({
  async beforeSubmit(tx, doc, lines) {
    if (doc.type !== 'journal') return;
    if ((await assertJournalAsMade(tx, doc, lines)) && !(await hasAttachment(tx, 'voucher', doc.id))) {
      throw new DomainError('PARTNERS_WORKING_REQUIRED', 422, ERROR_MESSAGES.PARTNERS_WORKING_REQUIRED);
    }
  },
  async beforeApprove(tx, doc, lines) {
    if (doc.type === 'journal') await assertJournalAsMade(tx, doc, lines);
  },
});
