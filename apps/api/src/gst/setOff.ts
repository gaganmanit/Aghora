import { aliasedTable, and, eq, or, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, voucherCreateSchema } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { firstOpenDay } from '../accounting/periods.js';
import type { Actor } from '../accounting/posting.js';
import { dateText } from '../alerts/text.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { complianceFilings } from '../db/schema/compliance.js';
import { gstSetOffs } from '../db/schema/gst.js';
import { vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { gstSummary, monthRange, type GstHead, type GstUtilisation, type HeadAmounts } from '../reports/gst-summary.js';
import { createVoucher, registerVoucherGuard, type VoucherDetail } from '../vouchers/service.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

/** Output and input GST ledgers by head. */
const OUTPUT: Record<GstHead, string> = { cgst: '2130', sgst: '2131', igst: '2132' };
const INPUT: Record<GstHead, string> = { cgst: '1170', sgst: '1171', igst: '1172' };
const BANK_GROUP_CODE = '1120';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthText = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** What the set-off was worked out from, kept with it so the drafts can be checked as made. */
export interface SetOffComputed {
  utilisation: GstUtilisation[];
  openingCredit: HeadAmounts;
  netPayable: HeadAmounts;
  carryForward: HeadAmounts;
}

type Line = { accountId: string; debitPaise?: number; creditPaise?: number };

/** One line per ledger: Dr each output head with what credit cleared it, Cr each input head used. */
async function setOffLines(db: DbOrTx, steps: GstUtilisation[]): Promise<Line[]> {
  const dr = new Map<GstHead, number>();
  const cr = new Map<GstHead, number>();
  for (const s of steps) {
    dr.set(s.to, (dr.get(s.to) ?? 0) + s.paise);
    cr.set(s.from, (cr.get(s.from) ?? 0) + s.paise);
  }
  const out: Line[] = [];
  for (const h of ['cgst', 'sgst', 'igst'] as const) {
    if (dr.get(h)) out.push({ accountId: (await systemAccount(db, OUTPUT[h])).id, debitPaise: dr.get(h)! });
  }
  for (const h of ['cgst', 'sgst', 'igst'] as const) {
    if (cr.get(h)) out.push({ accountId: (await systemAccount(db, INPUT[h])).id, creditPaise: cr.get(h)! });
  }
  return out;
}

/** The cash paid by challan: the heads with something to pay (review M-2: a head at or below zero pays nothing). */
const cashToPay = (cash: HeadAmounts) => (['cgst', 'sgst', 'igst'] as const).reduce((s, h) => s + Math.max(0, cash[h]), 0);

/** Dr each output head with the cash paid on it, Cr the bank with the same total. */
async function paymentLines(db: DbOrTx, cash: HeadAmounts, bankAccountId: string): Promise<Line[]> {
  const out: Line[] = [];
  for (const h of ['cgst', 'sgst', 'igst'] as const) {
    if (cash[h] > 0) out.push({ accountId: (await systemAccount(db, OUTPUT[h])).id, debitPaise: cash[h] });
  }
  out.push({ accountId: bankAccountId, creditPaise: cashToPay(cash) });
  return out;
}

/**
 * Review I-1: the day the set-off journal posts on. The GST month stays the row's `period`; the
 * journal is dated the month's last day while that month is open, else the first open day after it,
 * as a late supplier bill posts on the first open day while its bill date stays in the locked month.
 */
export async function setOffPostingDate(db: DbOrTx, period: string): Promise<string> {
  return firstOpenDay(db, monthRange(period).to);
}

/**
 * Review N-2: the set-off journal is dated `setOffPostingDate` and no other day, checked when it
 * is made, submitted and approved (422 SET_OFF_DATE). A month locked or unlocked in between moves
 * the day, and the message names it.
 */
async function assertSetOffDate(db: DbOrTx, period: string, date: string) {
  const day = await setOffPostingDate(db, period);
  if (date === day) return;
  const locked = day !== monthRange(period).to;
  throw new DomainError('SET_OFF_DATE', 422, ERROR_MESSAGES.SET_OFF_DATE(monthText(period), dateText(day), locked));
}

const lock = (tx: Tx, period: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gst-set-off:${period}`}))`);

/**
 * Pass 10, 1.5 (research A3): after GSTR-3B is filed (its `gstr3b` filing record, else 409
 * GSTR3B_NOT_FILED), drafts the journal that copies the month's set-off into the books: Dr each
 * output ledger, Cr each input ledger, as the Rule 88A steps of `gstSummary` used the credit. It is
 * dated the month's last day, or the first open day after it when that month is locked (review I-1,
 * `setOffPostingDate`). One live set-off per month (409 SET_OFF_EXISTS until the earlier journal is
 * cancelled); 422 NOTHING_TO_SET_OFF when no credit was used. The owner approves it.
 *
 * Review I-2: the month's row is never deleted. Making the set-off again after its journal was
 * cancelled replaces the journal and the figures on the same row, with the earlier ones in the
 * audit. It is refused (409 SET_OFF_PAYMENT_LIVE) while the month's GST payment is live, so a month
 * already paid can never be given a second payment.
 */
export async function makeGstSetOff(tx: Tx, period: string, actor: Actor, audit: AuditInfo = {}): Promise<VoucherDetail> {
  await lock(tx, period);
  const [filed] = await tx
    .select({ period: complianceFilings.period })
    .from(complianceFilings)
    .where(and(eq(complianceFilings.kind, 'gstr3b'), eq(complianceFilings.period, period)));
  if (!filed) throw new DomainError('GSTR3B_NOT_FILED', 409, ERROR_MESSAGES.GSTR3B_NOT_FILED(monthText(period)));
  const journal = aliasedTable(vouchers, 'journal');
  const payment = aliasedTable(vouchers, 'payment');
  await tx.select({ period: gstSetOffs.period }).from(gstSetOffs).where(eq(gstSetOffs.period, period)).for('update');
  const found: Array<{ row: typeof gstSetOffs.$inferSelect; journalStatus: string; paymentStatus: string | null }> = await tx
    .select({ row: gstSetOffs, journalStatus: journal.status, paymentStatus: payment.status })
    .from(gstSetOffs)
    .innerJoin(journal, eq(journal.id, gstSetOffs.journalVoucherId))
    .leftJoin(payment, eq(payment.id, gstSetOffs.paymentVoucherId))
    .where(eq(gstSetOffs.period, period));
  const existing = found[0];
  if (existing && existing.journalStatus !== 'cancelled') throw new DomainError('SET_OFF_EXISTS', 409, ERROR_MESSAGES.SET_OFF_EXISTS(monthText(period)));
  if (existing?.paymentStatus && existing.paymentStatus !== 'cancelled') {
    throw new DomainError('SET_OFF_PAYMENT_LIVE', 409, ERROR_MESSAGES.SET_OFF_PAYMENT_LIVE(monthText(period), existing.paymentStatus === 'posted'));
  }

  const s = await gstSummary(tx, period);
  if (s.utilisation.length === 0) throw new DomainError('NOTHING_TO_SET_OFF', 422, ERROR_MESSAGES.NOTHING_TO_SET_OFF(monthText(period)));
  const computed: SetOffComputed = { utilisation: s.utilisation, openingCredit: s.openingCredit, netPayable: s.netPayable, carryForward: s.carryForward };
  const date = await setOffPostingDate(tx, period);
  await assertSetOffDate(tx, period, date);
  const voucher = await createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'journal',
      date,
      narration: `GST set-off for ${monthText(period)} as filed in GSTR-3B`,
      lines: await setOffLines(tx, s.utilisation),
    }),
    actor,
    audit,
  );
  if (existing) {
    const before = existing.row;
    await tx.update(gstSetOffs).set({ journalVoucherId: voucher.id, computed }).where(eq(gstSetOffs.period, period));
    await writeAudit(tx, {
      actor, ...audit, action: 'remake', entity: 'gst_set_offs', entityId: period,
      before: { journalVoucherId: before.journalVoucherId, computed: before.computed, paymentVoucherId: before.paymentVoucherId, cpin: before.cpin, cin: before.cin, challanDate: before.challanDate },
      after: { journalVoucherId: voucher.id, computed },
    });
  } else {
    await tx.insert(gstSetOffs).values({ period, journalVoucherId: voucher.id, computed, createdBy: actor.id });
    await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'gst_set_offs', entityId: period, after: { journalVoucherId: voucher.id, computed } });
  }
  return voucher;
}

/**
 * Pass 10, 1.5: drafts the GST paid by challan, dated the challan date: Dr each output ledger with
 * the month's cash as worked out at the set-off, Cr the chosen bank ledger (under 1120; a cash
 * ledger is 422 GST_PAID_FROM_BANK). The CIN is the instrument and the narration names the CPIN.
 * Needs the month's live set-off (409 SET_OFF_FIRST); one live payment (409 GST_PAYMENT_EXISTS);
 * 422 NOTHING_TO_PAY when the cash is zero.
 */
export async function makeGstPayment(
  tx: Tx,
  period: string,
  input: { bankAccountId: string; cpin: string; cin: string; challanDate: string },
  actor: Actor,
  audit: AuditInfo = {},
): Promise<VoucherDetail> {
  await lock(tx, period);
  const journal = aliasedTable(vouchers, 'journal');
  const payment = aliasedTable(vouchers, 'payment');
  const rows: Array<{ computed: unknown; journalStatus: string; paymentStatus: string | null }> = await tx
    .select({ computed: gstSetOffs.computed, journalStatus: journal.status, paymentStatus: payment.status })
    .from(gstSetOffs)
    .innerJoin(journal, eq(journal.id, gstSetOffs.journalVoucherId))
    .leftJoin(payment, eq(payment.id, gstSetOffs.paymentVoucherId))
    .where(eq(gstSetOffs.period, period));
  const row = rows[0];
  if (!row || row.journalStatus === 'cancelled') throw new DomainError('SET_OFF_FIRST', 409, ERROR_MESSAGES.SET_OFF_FIRST(monthText(period)));
  if (row.paymentStatus && row.paymentStatus !== 'cancelled') throw new DomainError('GST_PAYMENT_EXISTS', 409, ERROR_MESSAGES.GST_PAYMENT_EXISTS(monthText(period)));

  const parent = aliasedTable(accounts, 'parent');
  const [bank] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(parent, eq(parent.id, accounts.parentId))
    .where(and(eq(accounts.id, input.bankAccountId), eq(parent.systemKey, BANK_GROUP_CODE), eq(accounts.isGroup, false), eq(accounts.isCashBank, true), eq(accounts.active, true)));
  if (!bank) throw new DomainError('GST_PAID_FROM_BANK', 422, ERROR_MESSAGES.GST_PAID_FROM_BANK);
  const cash = (row.computed as SetOffComputed).netPayable;
  if (cashToPay(cash) <= 0) throw new DomainError('NOTHING_TO_PAY', 422, ERROR_MESSAGES.NOTHING_TO_PAY(monthText(period)));

  const voucher = await createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'payment',
      date: input.challanDate,
      narration: `GST paid for ${monthText(period)} by challan, CPIN ${input.cpin}`,
      instrumentRef: input.cin,
      lines: await paymentLines(tx, cash, bank.id),
    }),
    actor,
    audit,
  );
  await tx.update(gstSetOffs).set({ paymentVoucherId: voucher.id, cpin: input.cpin, cin: input.cin, challanDate: input.challanDate }).where(eq(gstSetOffs.period, period));
  await writeAudit(tx, { actor, ...audit, action: 'pay', entity: 'gst_set_offs', entityId: period, after: { paymentVoucherId: voucher.id, cpin: input.cpin, cin: input.cin, challanDate: input.challanDate } });
  return voucher;
}

/** The month's set-off and payment with their voucher states, for the GST page; null when none. */
export async function setOffOf(db: DbOrTx, period: string) {
  const journal = aliasedTable(vouchers, 'journal');
  const payment = aliasedTable(vouchers, 'payment');
  const [row] = await db
    .select({
      journalVoucherId: gstSetOffs.journalVoucherId,
      journalStatus: journal.status,
      journalNo: journal.docNo,
      journalDate: journal.date,
      paymentVoucherId: gstSetOffs.paymentVoucherId,
      paymentStatus: payment.status,
      paymentNo: payment.docNo,
      cpin: gstSetOffs.cpin,
      cin: gstSetOffs.cin,
      challanDate: gstSetOffs.challanDate,
      computed: gstSetOffs.computed,
    })
    .from(gstSetOffs)
    .innerJoin(journal, eq(journal.id, gstSetOffs.journalVoucherId))
    .leftJoin(payment, eq(payment.id, gstSetOffs.paymentVoucherId))
    .where(eq(gstSetOffs.period, period));
  if (!row) return null;
  // Review N-2: the day the journal must be dated now, and whether the month is locked, so the
  // dialog words the date from the lock state.
  const postingDate = await setOffPostingDate(db, period);
  return Object.assign(row, { postingDate, monthLocked: postingDate !== monthRange(period).to });
}

/**
 * The set-off journal and the GST payment keep the lines, date and header they were made with
 * (no header project): editing them away from the portal is 422 SET_OFF_CHANGED at submit and approval;
 * the journal's date is checked by `assertSetOffDate` (422 SET_OFF_DATE).
 */
async function assertAsMade(tx: Tx, doc: { id: string; type: string; date: string; projectId: string | null }, lines: ReadonlyArray<{ accountId: string; partyId: string | null; projectId: string | null; debitPaise: number; creditPaise: number }>) {
  if (doc.type !== 'journal' && doc.type !== 'payment') return;
  const [row] = await tx.select().from(gstSetOffs).where(or(eq(gstSetOffs.journalVoucherId, doc.id), eq(gstSetOffs.paymentVoucherId, doc.id)));
  if (!row) return;
  const computed = row.computed as SetOffComputed;
  const isJournal = row.journalVoucherId === doc.id;
  let made: Line[];
  let date: string;
  if (isJournal) {
    made = await setOffLines(tx, computed.utilisation);
    // Review N-2: the month's last day, or the first open day after it when the month is locked.
    await assertSetOffDate(tx, row.period, doc.date);
    date = doc.date;
  } else {
    const bank = lines.find((l) => l.creditPaise > 0);
    made = await paymentLines(tx, computed.netPayable, bank?.accountId ?? '');
    date = row.challanDate!;
  }
  const key = (l: { accountId: string; partyId?: string | null; projectId?: string | null; debitPaise?: number; creditPaise?: number }) =>
    [l.accountId, l.partyId ?? '', l.projectId ?? '', l.debitPaise ?? 0, l.creditPaise ?? 0].join('|');
  const want = made.map(key).sort();
  const have = lines.map(key).sort();
  if (doc.date !== date || doc.projectId != null || want.length !== have.length || want.some((k, i) => k !== have[i])) {
    throw new DomainError('SET_OFF_CHANGED', 422, ERROR_MESSAGES.SET_OFF_CHANGED);
  }
}

registerVoucherGuard({
  async beforeSubmit(tx, doc, lines) {
    await assertAsMade(tx, doc, lines);
  },
  async beforeApprove(tx, doc, lines) {
    await assertAsMade(tx, doc, lines);
  },
});
