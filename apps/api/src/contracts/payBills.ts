import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, payBillsSchema, voucherCreateSchema, type PayBills } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { lockOpeningShared, openingStart } from '../accounting/periods.js';
import type { Actor } from '../accounting/posting.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { withPeople } from '../approvals/workflow.js';
import { requirePermission } from '../auth/guard.js';
import { openPayables, type PayableDocRow } from '../bills/payables.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { purchaseBills } from '../db/schema/bills.js';
import { raBills } from '../db/schema/contracts.js';
import { parties } from '../db/schema/masters.js';
import { partyPaymentRequests, voucherPayables, type VoucherLineRow } from '../db/schema/vouchers.js';
import { conflict, DomainError } from '../errors.js';
import { createVoucher, getVoucher, registerVoucherGuard, waitingPayments, type VoucherDetail, type VoucherDoc } from '../vouchers/service.js';
import { actorAndAudit, type AuditInfo } from './common.js';

/**
 * Pass 12, 4.4 (research V2): one payment for a contractor's (or supplier's) bills on several
 * jobs. One draft voucher: one Dr 2110 line per project, one Cr to the bank. The bills it is for
 * are kept in `voucher_payables`; settlement stays oldest first over the party's bills
 * (`openPayables`), as for every payment, so no bill is paid twice.
 */

type BillKind = 'ra_bill' | 'purchase_bill';

/** One open bill in the pay dialog. `opening` is an old bill of the opening balances (shown, not ticked). */
export interface PayBillRow {
  kind: BillKind | 'opening';
  id: string;
  docNo: string | null;
  date: string;
  projectId: string | null;
  projectName: string | null;
  docPaise: number;
  openPaise: number;
  payNowPaise: number;
}

const byAge = (a: { date: string; docNo: string | null; id: string }, b: { date: string; docNo: string | null; id: string }) =>
  a.date.localeCompare(b.date) || (a.docNo ?? '').localeCompare(b.docNo ?? '') || a.id.localeCompare(b.id);

/** What is open on each of the party's bills, and what can be paid now in all (open less payments waiting). */
async function openBills(db: DbOrTx, partyId: string, excludeVoucherId?: string) {
  const docs: PayableDocRow[] = [];
  const open = await openPayables(db, { partyId, docs });
  const docPaise = new Map(docs.map((d) => [d.id, d.amountPaise]));
  const partyOpen = open.reduce((s, o) => s + o.outstandingPaise, 0);
  const waitingPaise = await waitingPayments(db, partyId, excludeVoucherId);
  const room = Math.max(0, partyOpen - waitingPaise);
  const rows: PayBillRow[] = open
    .filter((o) => o.outstandingPaise > 0)
    .map((o) => ({
      kind: o.kind,
      id: o.id,
      docNo: o.docNo,
      date: o.date,
      projectId: o.projectId,
      projectName: o.projectName,
      docPaise: docPaise.get(o.id) ?? o.outstandingPaise,
      openPaise: o.outstandingPaise,
      payNowPaise: Math.min(o.outstandingPaise, room),
    }))
    .sort(byAge);
  return { rows, room, waitingPaise };
}

/** GET /api/parties/:id/pay-bills: the party's open bills, oldest first, each with what Pay can take now. */
export async function payBillsFor(db: DbOrTx, partyId: string) {
  const { rows, room, waitingPaise } = await openBills(db, partyId);
  return { bills: rows, payNowTotalPaise: room, waitingPaise };
}

function fingerprint(partyId: string, actorId: string, input: PayBills): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        partyId: partyId.toLowerCase(),
        actorId: actorId.toLowerCase(),
        date: input.date,
        cashBankAccountId: input.cashBankAccountId.toLowerCase(),
        instrumentRef: input.instrumentRef ?? null,
        bills: input.bills.map((b) => [b.kind, b.id.toLowerCase(), b.amountPaise]),
      }),
    )
    .digest('hex');
}

interface BillDoc {
  kind: BillKind;
  id: string;
  partyId: string;
  projectId: string | null;
  docNo: string | null;
  date: string;
  status: string;
}

async function loadBills(db: DbOrTx, wanted: ReadonlyArray<{ kind: BillKind; id: string }>): Promise<Map<string, BillDoc>> {
  const ra = wanted.filter((b) => b.kind === 'ra_bill').map((b) => b.id);
  const pb = wanted.filter((b) => b.kind === 'purchase_bill').map((b) => b.id);
  const rows: BillDoc[] = [
    ...(ra.length
      ? (await db.select({ id: raBills.id, partyId: raBills.contractorId, projectId: raBills.projectId, docNo: raBills.docNo, date: raBills.billDate, status: raBills.status }).from(raBills).where(inArray(raBills.id, ra))).map((r) => ({ ...r, kind: 'ra_bill' as const }))
      : []),
    ...(pb.length
      ? (await db.select({ id: purchaseBills.id, partyId: purchaseBills.partyId, projectId: purchaseBills.projectId, docNo: purchaseBills.billNo, date: purchaseBills.billDate, status: purchaseBills.status }).from(purchaseBills).where(inArray(purchaseBills.id, pb))).map((r) => ({ ...r, kind: 'purchase_bill' as const }))
      : []),
  ];
  return new Map(rows.map((r) => [`${r.kind}:${r.id}`, r]));
}

const NARRATION_MAX = 500;
function clipText(text: string, max = NARRATION_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Drafts one payment voucher for several of the party's posted bills. The party row is locked
 * first (as a bill's own Pay does), so two payments for one party queue up and the second sees the
 * first waiting. A retry with the same request id returns the first voucher; a changed one gets
 * 409 PAY_BILLS_REQUEST_CHANGED.
 */
export async function draftPayBills(tx: Tx, partyId: string, input: PayBills, actor: Actor, audit: AuditInfo = {}): Promise<{ voucher: VoucherDetail; replayed: boolean }> {
  // Review M-4: the request id is the key of its row, whatever the party, so it is locked first: the
  // same id sent for two parties waits for the first, then sees it and gets 409, not a key error.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pay_bills_request'), hashtext(${input.requestId.toLowerCase()}))`);
  const [party] = await tx.select({ id: parties.id }).from(parties).where(eq(parties.id, partyId)).for('update');
  if (!party) throw new DomainError('UNKNOWN_REFERENCE', 422, ERROR_MESSAGES.PAY_BILL_NOT_OPEN);
  const print = fingerprint(partyId, actor.id, input);
  const [seen] = await tx.select().from(partyPaymentRequests).where(eq(partyPaymentRequests.requestId, input.requestId));
  if (seen) {
    if (seen.requestFingerprint !== print || seen.partyId !== partyId || seen.createdBy !== actor.id) throw conflict('PAY_BILLS_REQUEST_CHANGED');
    return { voucher: await getVoucher(tx, seen.voucherId), replayed: true };
  }
  const [cash] = await tx.select({ isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.cashBankAccountId));
  if (!cash?.isCashBank) throw new DomainError('PAYMENT_ACCOUNT', 422, ERROR_MESSAGES.WAGE_PAYMENT_ACCOUNT);
  await lockOpeningShared(tx);
  const start = await openingStart(tx);
  if (start && input.date < start) throw new DomainError('BEFORE_OPENING', 422, ERROR_MESSAGES.BEFORE_OPENING(dateText(start)));

  const docs = await loadBills(tx, input.bills);
  const bills = input.bills.map((b) => {
    const doc = docs.get(`${b.kind}:${b.id}`);
    if (!doc || doc.partyId !== partyId || doc.status !== 'posted') throw new DomainError('UNKNOWN_REFERENCE', 422, ERROR_MESSAGES.PAY_BILL_NOT_OPEN);
    return { ...doc, amountPaise: b.amountPaise };
  });
  const { rows, room } = await openBills(tx, partyId);
  const open = new Map(rows.map((r) => [r.id, r]));
  for (const b of bills) {
    const payNow = open.get(b.id)?.payNowPaise ?? 0;
    if (b.amountPaise > payNow) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE(b.docNo ?? 'This bill', rupeesText(payNow)));
  }
  const total = bills.reduce((s, b) => s + b.amountPaise, 0);
  if (total > room) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.PAY_MORE_THAN_DUE(rupeesText(room)));

  bills.sort(byAge);
  const perProject = new Map<string | null, number>();
  for (const b of bills) perProject.set(b.projectId, (perProject.get(b.projectId) ?? 0) + b.amountPaise);
  const creditors = (await systemAccount(tx, '2110')).id;
  const projectIds = [...perProject.keys()];
  const voucher = await createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'payment',
      date: input.date,
      narration: clipText(`Payment against ${bills.map((b) => b.docNo ?? 'bill').join(', ')}`),
      projectId: projectIds.length === 1 ? projectIds[0] : null,
      instrumentRef: input.instrumentRef ?? null,
      lines: [
        ...[...perProject].map(([projectId, paise]) => ({ accountId: creditors, partyId, projectId, debitPaise: paise })),
        { accountId: input.cashBankAccountId, creditPaise: total },
      ],
    }),
    actor,
    audit,
  );
  await tx.insert(voucherPayables).values(bills.map((b) => ({ voucherId: voucher.id, payableKind: b.kind, payableId: b.id, amountPaise: b.amountPaise })));
  await tx.insert(partyPaymentRequests).values({ requestId: input.requestId, partyId, requestFingerprint: print, voucherId: voucher.id, createdBy: actor.id });
  return { voucher, replayed: false };
}

/**
 * The bills of a several-bill payment are re-checked when it is sent for approval and again at
 * approval, as a bill's own Pay is (review M-1): each bill's amount is at most what is still open
 * on it, and the party's Dr 2110 at most what all its bills recorded here and the party's open
 * total less other payments waiting. 422 PAY_MORE_THAN_DUE, naming the bill.
 */
async function assertPayBillsWithinDue(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]): Promise<void> {
  const recorded = await tx.select().from(voucherPayables).where(eq(voucherPayables.voucherId, doc.id));
  if (recorded.length === 0) return;
  const docs = await loadBills(tx, recorded.map((r) => ({ kind: r.payableKind, id: r.payableId })));
  const partyIds = new Set([...docs.values()].map((d) => d.partyId));
  const creditors = await systemAccount(tx, '2110');
  for (const partyId of partyIds) {
    const { rows, room } = await openBills(tx, partyId, doc.id);
    const open = new Map(rows.map((r) => [r.id, r.openPaise]));
    let mine = 0;
    for (const r of recorded) {
      const bill = docs.get(`${r.payableKind}:${r.payableId}`);
      if (bill?.partyId !== partyId) continue;
      const left = bill.status === 'posted' ? (open.get(bill.id) ?? 0) : 0;
      if (r.amountPaise > Math.min(left, room)) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.PAY_BILL_MORE_THAN_DUE(bill.docNo ?? 'This bill', rupeesText(Math.min(left, room))));
      mine += r.amountPaise;
    }
    const own = lines.filter((l) => l.accountId === creditors.id && l.partyId === partyId).reduce((s, l) => s + l.debitPaise - l.creditPaise, 0);
    const limit = Math.min(mine, room);
    if (own > limit) throw new DomainError('PAY_MORE_THAN_DUE', 422, ERROR_MESSAGES.PAY_MORE_THAN_DUE(rupeesText(limit)));
  }
}

registerVoucherGuard({ beforeSubmit: assertPayBillsWithinDue, beforeApprove: assertPayBillsWithinDue });

const idParams = z.object({ id: z.string().uuid() });

export async function payBillsRoutes(app: FastifyInstance): Promise<void> {
  const payers = [app.authenticate, requirePermission('vouchers.create')];

  app.get('/api/parties/:id/pay-bills', { preHandler: payers }, async (req) => payBillsFor(app.db, idParams.parse(req.params).id));

  app.post('/api/parties/:id/pay-bills', { preHandler: payers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = payBillsSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const { voucher, replayed } = await app.db.transaction((tx) => draftPayBills(tx, id, body, actor, audit));
    return reply.status(replayed ? 200 : 201).send(await withPeople(app.db, voucher));
  });
}
