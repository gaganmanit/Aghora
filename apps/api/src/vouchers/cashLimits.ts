import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import {
  CASH_PAYMENT_DAY_LIMIT_PAISE,
  CASH_RECEIPT_LIMIT_PAISE,
  ERROR_MESSAGES,
  cashPaymentOverLimit,
  cashReceiptOverLimit,
  type CashLimitKind,
  type CashWarning,
  type DocStatus,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { registerVoucherGuard } from './service.js';

/**
 * Pass 9, 1.2 (research A1): cash paid to one person in a day above ₹10,000 warns (section 40A(3),
 * 1961 Act); cash received from one person in a day of ₹2 lakh or more is refused at approval unless
 * the owner gives a reason (section 269ST). CA to confirm the 2025 Act sections.
 *
 * "Cash" is a cash or bank ledger that is not under 1120 Bank Accounts: 1110 Cash in Hand and
 * 1160 Site Imprest, and any cash ledger the firm adds outside the banks.
 */

/** Statuses counted on the payment side: posted and still waiting. */
const PAYMENT_STATUSES: DocStatus[] = ['draft', 'submitted', 'verified', 'posted'];

/** Ids of the cash ledgers (cash or bank, not under 1120 Bank Accounts at any depth). */
export async function cashAccountIds(db: DbOrTx): Promise<string[]> {
  const rows = await db
    .select({ id: accounts.id, parentId: accounts.parentId, isCashBank: accounts.isCashBank, systemKey: accounts.systemKey })
    .from(accounts);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const bankGroup = rows.find((r) => r.systemKey === '1120')?.id;
  const underBank = (id: string | null): boolean => {
    for (let at = id, depth = 0; at && depth < 20; at = byId.get(at)?.parentId ?? null, depth++) if (at === bankGroup) return true;
    return false;
  };
  return rows.filter((r) => r.isCashBank && !underBank(r.parentId)).map((r) => r.id);
}

export async function cashLimits(db: DbOrTx): Promise<{ paymentPaise: number; receiptPaise: number }> {
  const [p, r] = await Promise.all([
    getSetting<number | null>(db, 'cash.payment_day_limit_paise').catch(() => null),
    getSetting<number | null>(db, 'cash.receipt_limit_paise').catch(() => null),
  ]);
  return { paymentPaise: p ?? CASH_PAYMENT_DAY_LIMIT_PAISE, receiptPaise: r ?? CASH_RECEIPT_LIMIT_PAISE };
}

export interface CashDayRow {
  partyId: string;
  date: string;
  totalPaise: number;
  voucherIds: string[];
  docNos: string[];
}

/**
 * Cash by party and day on vouchers of `kind`: a payment counts the party's debit lines on a payment
 * whose credit is a cash ledger; a receipt counts the cash actually received, shared over its credit
 * lines pro rata (review M-5: a client's receipt net of TDS is counted net, not gross).
 */
export async function cashByPartyDay(
  db: DbOrTx,
  q: { kind: CashLimitKind; statuses: DocStatus[]; partyId?: string; date?: string; from?: string; to?: string; excludeVoucherId?: string },
): Promise<CashDayRow[]> {
  const cash = await cashAccountIds(db);
  if (cash.length === 0) return [];
  const cashSide = q.kind === 'payment' ? sql`cl.credit_paise > 0` : sql`cl.debit_paise > 0`;
  const cashIn = sql.join(
    cash.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const amount = q.kind === 'payment' ? voucherLines.debitPaise : voucherLines.creditPaise;
  // The cash itself, shared over the party side pro rata (review M-5): a receipt net of TDS counts
  // the cash received; a wage payment with an advance set off counts the cash paid.
  const counted =
    q.kind === 'payment'
      ? sql`round(${amount}::numeric * (select coalesce(sum(cc.credit_paise), 0) from voucher_lines cc where cc.voucher_id = ${vouchers.id} and cc.account_id in (${cashIn}))
          / nullif((select sum(ad.debit_paise) from voucher_lines ad where ad.voucher_id = ${vouchers.id}), 0))`
      : sql`round(${amount}::numeric * (select coalesce(sum(cd.debit_paise), 0) from voucher_lines cd where cd.voucher_id = ${vouchers.id} and cd.account_id in (${cashIn}))
          / nullif((select sum(ac.credit_paise) from voucher_lines ac where ac.voucher_id = ${vouchers.id}), 0))`;
  const rows = await db
    .select({
      partyId: voucherLines.partyId,
      date: vouchers.date,
      totalPaise: sql<number>`coalesce(sum(${counted}), 0)::bigint`.mapWith(Number),
      voucherIds: sql<string[]>`array_agg(distinct ${vouchers.id}::text)`,
      docNos: sql<string[]>`array_remove(array_agg(distinct ${vouchers.docNo}), null)`,
    })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .where(
      and(
        eq(vouchers.type, q.kind),
        inArray(vouchers.status, q.statuses),
        sql`${voucherLines.partyId} is not null`,
        sql`${amount} > 0`,
        q.partyId ? eq(voucherLines.partyId, q.partyId) : undefined,
        q.date ? eq(vouchers.date, q.date) : undefined,
        q.from ? gte(vouchers.date, q.from) : undefined,
        q.to ? lte(vouchers.date, q.to) : undefined,
        q.excludeVoucherId ? sql`${vouchers.id} <> ${q.excludeVoucherId}` : undefined,
        sql`exists (select 1 from voucher_lines cl where cl.voucher_id = ${vouchers.id} and ${cashSide} and cl.account_id in (${cashIn}))`,
      ),
    )
    .groupBy(voucherLines.partyId, vouchers.date);
  return rows.map((r) => ({ ...r, partyId: r.partyId!, docNos: [...r.docNos].sort() }));
}

/** Cash paid to the party on the date, on posted and waiting payment vouchers (less `excludeVoucherId`'s). */
export async function cashPaidTo(db: DbOrTx, q: { partyId: string; date: string; excludeVoucherId?: string }): Promise<number> {
  const [row] = await cashByPartyDay(db, { kind: 'payment', statuses: PAYMENT_STATUSES, ...q });
  return row?.totalPaise ?? 0;
}

/** Cash received from the party on the date, on posted receipt vouchers (less `excludeVoucherId`'s). */
export async function cashReceivedFrom(db: DbOrTx, q: { partyId: string; date: string; excludeVoucherId?: string }): Promise<number> {
  const [row] = await cashByPartyDay(db, { kind: 'receipt', statuses: ['posted'], ...q });
  return row?.totalPaise ?? 0;
}

interface VoucherForLimits {
  id: string;
  type: string;
  date: string;
  status: string;
}

/** Pro rata share of `cash` for a line of `part` out of `whole`, in paise (rounded half up). */
function share(cash: number, part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Number((2n * BigInt(cash) * BigInt(part) + BigInt(whole)) / (2n * BigInt(whole)));
}

/**
 * This voucher's own cash per party, when it is a cash payment or a cash receipt. The cash is shared
 * over the other side's lines pro rata; on a receipt, the share of credit lines with no party is
 * `noPartyPaise` (review M-5).
 */
async function ownCashByParty(db: DbOrTx, v: VoucherForLimits): Promise<{ own: Map<string, number>; noPartyPaise: number } | null> {
  if (v.type !== 'payment' && v.type !== 'receipt') return null;
  const cash = new Set(await cashAccountIds(db));
  const lines = await db.select().from(voucherLines).where(eq(voucherLines.voucherId, v.id));
  const isCash = lines.some((l) => cash.has(l.accountId) && (v.type === 'payment' ? l.creditPaise > 0 : l.debitPaise > 0));
  if (!isCash) return null;
  const own = new Map<string, number>();
  let noPartyPaise = 0;
  const pay = v.type === 'payment';
  const cashMoved = lines.filter((l) => cash.has(l.accountId)).reduce((s, l) => s + (pay ? l.creditPaise : l.debitPaise), 0);
  const side = (l: (typeof lines)[number]) => (pay ? l.debitPaise : l.creditPaise);
  const whole = lines.reduce((s, l) => s + side(l), 0);
  for (const l of lines) {
    if (side(l) <= 0) continue;
    const part = share(cashMoved, side(l), whole);
    if (l.partyId) own.set(l.partyId, (own.get(l.partyId) ?? 0) + part);
    else noPartyPaise += part;
  }
  return { own, noPartyPaise };
}

/**
 * The cash warnings of a voucher: a payment whose day's cash to a party, with this one, is above the
 * payment limit; a receipt whose day's cash from a party, posted plus this one, is at or above the
 * receipt limit. A cancelled voucher has none.
 */
export async function cashWarningsFor(db: DbOrTx, v: VoucherForLimits): Promise<CashWarning[]> {
  if (v.status === 'cancelled') return [];
  const mineByParty = await ownCashByParty(db, v);
  if (!mineByParty) return [];
  const { own, noPartyPaise } = mineByParty;
  const limits = await cashLimits(db);
  const out: CashWarning[] = [];
  // Review M-5: cash received with no party named is never refused (there is no one to add up), but it warns.
  if (v.type === 'receipt' && cashReceiptOverLimit(noPartyPaise, limits.receiptPaise)) {
    out.push({ kind: 'receipt', partyId: null, partyName: null, noParty: true, date: v.date, totalPaise: noPartyPaise, limitPaise: limits.receiptPaise });
  }
  for (const [partyId, mine] of own) {
    const q = { partyId, date: v.date, excludeVoucherId: v.id };
    if (v.type === 'payment') {
      const total = mine + (await cashPaidTo(db, q));
      if (cashPaymentOverLimit(total, limits.paymentPaise)) out.push({ kind: 'payment', partyId, partyName: null, date: v.date, totalPaise: total, limitPaise: limits.paymentPaise });
    } else {
      const total = mine + (await cashReceivedFrom(db, q));
      if (cashReceiptOverLimit(total, limits.receiptPaise)) out.push({ kind: 'receipt', partyId, partyName: null, date: v.date, totalPaise: total, limitPaise: limits.receiptPaise });
    }
  }
  const named = out.filter((w) => w.partyId);
  if (named.length === 0) return out;
  const names = await db
    .select({ id: parties.id, name: parties.name })
    .from(parties)
    .where(inArray(parties.id, named.map((w) => w.partyId!)));
  const byId = new Map(names.map((n) => [n.id, n.name]));
  return out.map((w) => (w.partyId ? { ...w, partyName: byId.get(w.partyId) ?? null } : w));
}

/**
 * The owner's reason for approving a receipt over the limit travels with the approval's transaction
 * (the workflow's guard has no request body). Set by the voucher route before `transition`.
 */
const approvals = new WeakMap<object, { actor: Actor; reason?: string }>();
export function withCashLimitReason(tx: Tx, actor: Actor, reason: string | undefined): void {
  approvals.set(tx, { actor, ...(reason ? { reason } : {}) });
}

registerVoucherGuard({
  async beforeApprove(tx, doc) {
    if (doc.type !== 'receipt') return;
    // Review M-5: two receipts from one party approved at once each wait for the other's lock.
    const partyIds = [...new Set((await tx.select({ partyId: voucherLines.partyId }).from(voucherLines).where(eq(voucherLines.voucherId, doc.id))).map((l) => l.partyId).filter((p): p is string => !!p))].sort();
    if (partyIds.length > 0) await tx.select({ id: parties.id }).from(parties).where(inArray(parties.id, partyIds)).orderBy(parties.id).for('no key update');
    const over = (await cashWarningsFor(tx, { id: doc.id, type: doc.type, date: doc.date, status: doc.status })).filter((w) => w.kind === 'receipt' && !w.noParty);
    if (over.length === 0) return;
    const { actor, reason } = approvals.get(tx) ?? {};
    if (!actor || !reason || actor.role !== 'owner') {
      throw new DomainError('CASH_RECEIPT_LIMIT', 422, ERROR_MESSAGES.CASH_RECEIPT_LIMIT);
    }
    for (const w of over) {
      await writeAudit(tx, {
        actor: { id: actor.id, role: actor.role },
        action: 'cash_limit_override',
        entity: 'vouchers',
        entityId: doc.id,
        after: { reason, partyId: w.partyId, partyName: w.partyName, date: w.date, totalPaise: w.totalPaise, limitPaise: w.limitPaise },
      });
    }
  },
});
