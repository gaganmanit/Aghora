import { and, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, voucherCreateSchema, type Payable, type PayableKind, type PayablePay, type PayStatus } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { rupeesText } from '../alerts/text.js';
import { allocateOpen, plusDays, type OpenDocument } from '../analytics/outstanding.js';
import { docNotFound } from '../approvals/workflow.js';
import type { AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { parties, projects } from '../db/schema/masters.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { createVoucher, type VoucherDetail } from '../vouchers/service.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

/** An open purchase bill or RA bill: what is still unpaid on it after first-in-first-out allocation. */
export type OpenPayable = OpenDocument & { kind: PayableKind };

/**
 * Open payables (Pass 8, 1.2; Group 3 reuses it for RA bills): the party's credit balance on
 * Sundry Creditors (2110) is allocated over its posted purchase bills (amount payable after TDS)
 * **and** posted RA bills (net payable) together, newest first, so payments settle the oldest
 * bills. `asOf` reads the ledger and documents up to that date; a document cancelled with its
 * reversal dated after `asOf` still counts then.
 */
export async function openPayables(db: DbOrTx, f: { partyId?: string; asOf?: string } = {}): Promise<OpenPayable[]> {
  const pbEligible = f.asOf
    ? or(eq(purchaseBills.status, 'posted'), and(eq(purchaseBills.status, 'cancelled'), gt(journalEntries.date, f.asOf)))
    : eq(purchaseBills.status, 'posted');
  const pbs = await db
    .select({ id: purchaseBills.id, docNo: purchaseBills.billNo, partyId: purchaseBills.partyId, projectId: purchaseBills.projectId, projectName: projects.name, date: purchaseBills.billDate, createdAt: purchaseBills.createdAt, amountPaise: purchaseBills.payablePaise })
    .from(purchaseBills)
    .leftJoin(journalEntries, eq(journalEntries.reversalOf, purchaseBills.journalEntryId))
    .leftJoin(projects, eq(projects.id, purchaseBills.projectId))
    .where(and(pbEligible, f.partyId ? eq(purchaseBills.partyId, f.partyId) : undefined, f.asOf ? lte(purchaseBills.billDate, f.asOf) : undefined));
  const raEligible = f.asOf
    ? or(eq(raBills.status, 'posted'), and(eq(raBills.status, 'cancelled'), gt(journalEntries.date, f.asOf)))
    : eq(raBills.status, 'posted');
  const ras = await db
    .select({ id: raBills.id, docNo: raBills.docNo, partyId: raBills.contractorId, projectId: raBills.projectId, projectName: projects.name, date: raBills.billDate, createdAt: raBills.createdAt, amountPaise: raBills.netPayablePaise })
    .from(raBills)
    .leftJoin(journalEntries, eq(journalEntries.reversalOf, raBills.journalEntryId))
    .leftJoin(projects, eq(projects.id, raBills.projectId))
    .where(and(raEligible, f.partyId ? eq(raBills.contractorId, f.partyId) : undefined, f.asOf ? lte(raBills.billDate, f.asOf) : undefined));
  const kind = new Map<string, PayableKind>([...pbs.map((d) => [d.id, 'purchase_bill'] as const), ...ras.map((d) => [d.id, 'ra_bill'] as const)]);
  const open = await allocateOpen(db, 'payable', [...pbs, ...ras.filter((r) => r.amountPaise > 0)], f.asOf);
  return open.map((o) => ({ ...o, kind: kind.get(o.id)! }));
}

/** Dr on 2110 for the party on payment vouchers not yet approved (draft, submitted or verified). */
async function waitingPayments(db: DbOrTx, partyId: string): Promise<number> {
  const creditors = (await systemAccount(db, '2110')).id;
  const [row] = await db
    .select({ paise: sql<number>`coalesce(sum(${voucherLines.debitPaise} - ${voucherLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .where(and(eq(vouchers.type, 'payment'), inArray(vouchers.status, ['draft', 'submitted', 'verified']), eq(voucherLines.accountId, creditors), eq(voucherLines.partyId, partyId)));
  return Math.max(0, row?.paise ?? 0);
}

interface PayableDoc {
  id: string;
  partyId: string;
  projectId: string | null;
  /** The supplier's bill number, or the RA bill's number. */
  docNo: string | null;
  status: string;
  docPaise: number;
}

async function loadPayable(db: DbOrTx, kind: PayableKind, id: string): Promise<PayableDoc> {
  const [doc] =
    kind === 'purchase_bill'
      ? await db.select({ id: purchaseBills.id, partyId: purchaseBills.partyId, projectId: purchaseBills.projectId, docNo: purchaseBills.billNo, status: purchaseBills.status, docPaise: purchaseBills.payablePaise }).from(purchaseBills).where(eq(purchaseBills.id, id))
      : await db.select({ id: raBills.id, partyId: raBills.contractorId, projectId: raBills.projectId, docNo: raBills.docNo, status: raBills.status, docPaise: raBills.netPayablePaise }).from(raBills).where(eq(raBills.id, id));
  if (!doc) throw docNotFound();
  return doc;
}

export function payStatusOf(docPaise: number, openPaise: number): PayStatus {
  return openPaise === 0 ? 'paid' : openPaise === docPaise ? 'unpaid' : 'part_paid';
}

async function payableOf(db: DbOrTx, doc: PayableDoc): Promise<Payable> {
  if (doc.status !== 'posted') return { docPaise: doc.docPaise, openPaise: doc.docPaise, waitingPaise: 0, payNowPaise: 0, status: 'unpaid' };
  const open = await openPayables(db, { partyId: doc.partyId });
  const openPaise = open.find((o) => o.id === doc.id)?.outstandingPaise ?? 0;
  const partyOpen = open.reduce((s, o) => s + o.outstandingPaise, 0);
  const waitingPaise = await waitingPayments(db, doc.partyId);
  return {
    docPaise: doc.docPaise,
    openPaise,
    waitingPaise,
    payNowPaise: Math.max(0, Math.min(openPaise, partyOpen - waitingPaise)),
    status: payStatusOf(doc.docPaise, openPaise),
  };
}

/** What is paid and still open on one bill, and what Pay would pay now. A bill not yet posted shows nothing to pay. */
export async function payableFor(db: DbOrTx, kind: PayableKind, id: string): Promise<Payable> {
  return payableOf(db, await loadPayable(db, kind, id));
}

/**
 * Drafts a payment voucher against a posted bill (Pass 8, 1.2): Dr 2110 the party with the
 * bill's project, Cr the cash or bank account, narration "Payment against {doc no}". The party
 * row is locked first so two Pay presses for one party queue up; the second sees the first's
 * voucher waiting. 409 NOTHING_LEFT_TO_PAY when nothing can be paid now; 422 PAY_MORE_THAN_DUE
 * above what can.
 */
export async function draftPayablePayment(tx: Tx, kind: PayableKind, id: string, input: PayablePay, actor: Actor, audit: AuditInfo = {}): Promise<VoucherDetail> {
  const doc = await loadPayable(tx, kind, id);
  await tx.select({ id: parties.id }).from(parties).where(eq(parties.id, doc.partyId)).for('update');
  const [cash] = await tx.select({ isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.cashBankAccountId));
  if (!cash?.isCashBank) throw new DomainError('PAYMENT_ACCOUNT', 422, ERROR_MESSAGES.WAGE_PAYMENT_ACCOUNT);
  const due = await payableOf(tx, doc);
  if (due.payNowPaise === 0) throw new DomainError('NOTHING_LEFT_TO_PAY', 409, ERROR_MESSAGES.NOTHING_LEFT_TO_PAY);
  const amount = input.amountPaise ?? due.payNowPaise;
  if (amount > due.payNowPaise) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.PAY_MORE_THAN_DUE(rupeesText(due.payNowPaise)));
  const creditors = (await systemAccount(tx, '2110')).id;
  return createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'payment',
      date: input.date,
      narration: `Payment against ${doc.docNo ?? 'bill'}`,
      projectId: doc.projectId,
      instrumentRef: input.instrumentRef ?? null,
      lines: [
        { accountId: creditors, partyId: doc.partyId, projectId: doc.projectId, debitPaise: amount },
        { accountId: input.cashBankAccountId, creditPaise: amount },
      ],
    }),
    actor,
    audit,
  );
}

/** Pay status of each posted purchase bill in `rows` (bills list badges); others are left out. */
export async function payStatuses(db: DbOrTx, rows: ReadonlyArray<{ id: string; status: string; payablePaise: number; partyId: string }>) {
  const posted = rows.filter((r) => r.status === 'posted');
  const out = new Map<string, { status: PayStatus; openPaise: number }>();
  if (posted.length === 0) return out;
  const partyIds = new Set(posted.map((r) => r.partyId));
  const all = partyIds.size === 1 ? await openPayables(db, { partyId: posted[0]!.partyId }) : await openPayables(db);
  const open = new Map(all.map((o) => [o.id, o.outstandingPaise]));
  for (const r of posted) {
    const openPaise = open.get(r.id) ?? 0;
    out.set(r.id, { status: payStatusOf(r.payablePaise, openPaise), openPaise });
  }
  return out;
}

/**
 * Open bills of both kinds due on or before today + `days` (Pass 8, 1.2: "Bills to pay"):
 * MSME micro and small suppliers first, then by due date.
 */
export async function payablesDue(db: DbOrTx, days: number, today: string) {
  const until = plusDays(today, days);
  const open = (await openPayables(db)).filter((o) => o.dueDate <= until);
  if (open.length === 0) return [];
  const msme = new Map(
    (await db.select({ id: parties.id, msmeType: parties.msmeType }).from(parties).where(inArray(parties.id, [...new Set(open.map((o) => o.partyId))]))).map((p) => [p.id, p.msmeType]),
  );
  const first = (t: string | null | undefined) => (t === 'micro' || t === 'small' ? 0 : 1);
  return open
    .map((o) => ({ ...o, msmeType: msme.get(o.partyId) ?? null }))
    .sort((a, b) => first(a.msmeType) - first(b.msmeType) || a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
