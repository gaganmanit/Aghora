import type { FastifyInstance } from 'fastify';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, OWN_SPENDS_ACCOUNT, ownSpendRepaySchema, SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { ownSpendRepayments, siteCashEntries } from '../db/schema/site.js';
import { vouchers } from '../db/schema/vouchers.js';
import { conflict, DomainError } from '../errors.js';
import { actorAndAudit } from '../procurement/common.js';
import { createVoucher, getVoucher, registerVoucherGuard } from '../vouchers/service.js';
import { lockRequest, requestFingerprint } from './requestIds.js';

/**
 * Pass 13, 1.2 (research R2): site spends a supervisor paid from his own UPI. Each posts Dr the head,
 * Cr 2175 "Site spends to repay to staff" (siteCash.ts); the rows are the sub-ledger, one person each.
 * A spend is owed once it is posted, until the payment voucher that repays it posts. The office
 * repays one person's spends with one draft payment voucher (Dr 2175, Cr cash or bank) that goes
 * through the voucher workflow; cancelling or discarding it makes the spends owed again.
 */

/** Owed: posted, and no posted voucher has repaid it yet (a draft repayment still leaves it owed). */
const owedSql = sql`${siteCashEntries.status} = 'posted' and (${siteCashEntries.repaidByVoucherId} is null or not exists (select 1 from vouchers rv where rv.id = ${siteCashEntries.repaidByVoucherId} and rv.status = 'posted'))`;
const waitingSql = sql`${siteCashEntries.status} in ('draft', 'submitted', 'verified')`;

export async function ownSpends(db: DbOrTx, userId: string | null) {
  const mine: SQL | undefined = userId ? eq(siteCashEntries.createdBy, userId) : undefined;
  const rows = await db
    .select({
      id: siteCashEntries.id,
      docNo: siteCashEntries.docNo,
      date: siteCashEntries.date,
      projectId: siteCashEntries.projectId,
      projectCode: projects.code,
      headName: accounts.name,
      amountPaise: siteCashEntries.amountPaise,
      upiRef: siteCashEntries.upiRef,
      note: siteCashEntries.note,
      userId: siteCashEntries.createdBy,
      userName: users.name,
      voucherId: siteCashEntries.repaidByVoucherId,
      voucherNo: vouchers.docNo,
      voucherStatus: vouchers.status,
    })
    .from(siteCashEntries)
    .innerJoin(projects, eq(projects.id, siteCashEntries.projectId))
    .innerJoin(users, eq(users.id, siteCashEntries.createdBy))
    .leftJoin(accounts, eq(accounts.id, siteCashEntries.accountId))
    .leftJoin(vouchers, eq(vouchers.id, siteCashEntries.repaidByVoucherId))
    .where(and(eq(siteCashEntries.paidFrom, 'own_upi'), mine, owedSql))
    .orderBy(asc(users.name), asc(siteCashEntries.date), asc(siteCashEntries.createdAt));
  const waiting = await db
    .select({ userId: siteCashEntries.createdBy, paise: sql<number>`coalesce(sum(${siteCashEntries.amountPaise}), 0)::bigint`.mapWith(Number) })
    .from(siteCashEntries)
    .where(and(eq(siteCashEntries.paidFrom, 'own_upi'), mine, waitingSql))
    .groupBy(siteCashEntries.createdBy);
  const list = rows.map(({ voucherId, voucherNo, voucherStatus, ...r }) => ({
    ...r,
    // A repayment drafted and not posted yet; a cancelled one no longer holds the spend.
    repayment: voucherId && voucherStatus !== 'cancelled' ? { voucherId, docNo: voucherNo, status: voucherStatus } : null,
  }));
  const people = new Map<string, { userId: string; name: string; owedPaise: number; waitingPaise: number }>();
  for (const r of list) {
    const p = people.get(r.userId) ?? { userId: r.userId, name: r.userName, owedPaise: 0, waitingPaise: 0 };
    p.owedPaise += r.amountPaise;
    people.set(r.userId, p);
  }
  for (const w of waiting) {
    const p = people.get(w.userId) ?? { userId: w.userId, name: '', owedPaise: 0, waitingPaise: 0 };
    p.waitingPaise += w.paise;
    people.set(w.userId, p);
  }
  const missing = [...people.values()].filter((p) => !p.name).map((p) => p.userId);
  if (missing.length) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, missing))) people.get(u.id)!.name = u.name;
  }
  return {
    owedPaise: list.reduce((t, r) => t + r.amountPaise, 0),
    waitingPaise: waiting.reduce((t, w) => t + w.paise, 0),
    rows: list,
    people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** The spends a repayment voucher holds. */
async function linkedTo(tx: DbOrTx, voucherId: string) {
  return tx
    .select({ id: siteCashEntries.id, amountPaise: siteCashEntries.amountPaise, status: siteCashEntries.status, paidFrom: siteCashEntries.paidFrom })
    .from(siteCashEntries)
    .where(eq(siteCashEntries.repaidByVoucherId, voucherId));
}

/**
 * A repayment voucher pays exactly the spends it holds: its 2175 debit equals their total, and each
 * is still a posted own-UPI spend. A voucher holding none is an ordinary voucher, not checked here.
 */
async function assertRepayment(tx: DbOrTx, doc: { id: string }, lines: ReadonlyArray<{ accountId: string; debitPaise: number }>) {
  const held = await linkedTo(tx, doc.id);
  if (held.length === 0) return;
  const owed = await systemAccount(tx, OWN_SPENDS_ACCOUNT);
  const debit = lines.filter((l) => l.accountId === owed.id).reduce((t, l) => t + Number(l.debitPaise), 0);
  const total = held.reduce((t, r) => t + r.amountPaise, 0);
  if (debit !== total || held.some((r) => r.status !== 'posted' || r.paidFrom !== 'own_upi')) {
    throw new DomainError('OWN_SPEND_NOT_OWED', 422, ERROR_MESSAGES.OWN_SPEND_NOT_OWED);
  }
}

registerVoucherGuard({
  beforeSubmit: (tx, doc, lines) => assertRepayment(tx, doc, lines),
  beforeApprove: (tx, doc, lines) => assertRepayment(tx, doc, lines),
  /** A repayment cancelled (reversed) or discarded: its spends are owed again. */
  async onCancelled(tx, doc) {
    await tx.update(siteCashEntries).set({ repaidByVoucherId: null }).where(eq(siteCashEntries.repaidByVoucherId, doc.id));
  },
});

const OFFICE = new Set<AuthUser['role']>(['owner', 'manager', 'accountant']);
const listQuery = z.object({ userId: z.string().uuid().optional() }).strict();

export async function ownSpendRoutes(app: FastifyInstance): Promise<void> {
  /** A supervisor reads only his own spends; the office reads one person's (`userId`) or everyone's. */
  app.get('/api/own-spends', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = listQuery.parse(req.query);
    const userId = OFFICE.has(req.user.role) ? (q.userId?.toLowerCase() ?? null) : req.user.id;
    const out = await ownSpends(app.db, userId);
    return OFFICE.has(req.user.role) ? out : { owedPaise: out.owedPaise, waitingPaise: out.waitingPaise, rows: out.rows };
  });

  /** vouchers.create (the owner and the accountant): one draft payment voucher for one person's ticked spends. */
  app.post('/api/own-spends/repay', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const body = ownSpendRepaySchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const ids = [...new Set(body.entryIds)].sort();
    const fingerprint = requestFingerprint(req.user.id, { userId: body.userId, entryIds: ids, fromAccountId: body.fromAccountId, date: body.date });
    const out = await app.db.transaction(async (tx) => {
      await lockRequest(tx, 'own_spend_repay', req.user.id, body.requestId);
      const [first] = await tx
        .select()
        .from(ownSpendRepayments)
        .where(and(eq(ownSpendRepayments.createdBy, req.user.id), eq(ownSpendRepayments.requestId, body.requestId)));
      if (first) {
        if (first.requestFingerprint !== fingerprint) throw conflict('OWN_SPEND_REPAY_REQUEST_CHANGED');
        return { voucher: await getVoucher(tx, first.voucherId), replayed: true };
      }
      const rows = await tx
        .select({ id: siteCashEntries.id, amountPaise: siteCashEntries.amountPaise, owed: sql<boolean>`${owedSql}`, held: sql<boolean>`${siteCashEntries.repaidByVoucherId} is not null`, createdBy: siteCashEntries.createdBy, paidFrom: siteCashEntries.paidFrom })
        .from(siteCashEntries)
        .where(inArray(siteCashEntries.id, ids))
        .orderBy(asc(siteCashEntries.id))
        .for('update');
      if (rows.length !== ids.length || rows.some((r) => r.paidFrom !== 'own_upi' || r.createdBy !== body.userId || !r.owed || r.held)) {
        throw new DomainError('OWN_SPEND_NOT_OWED', 422, ERROR_MESSAGES.OWN_SPEND_NOT_OWED);
      }
      const imprest = await systemAccount(tx, SITE_IMPREST_ACCOUNT);
      const [from] = await tx.select({ id: accounts.id, cashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, body.fromAccountId));
      if (!from || !from.cashBank || from.id === imprest.id) throw new DomainError('OWN_SPEND_REPAY_FROM', 422, ERROR_MESSAGES.OWN_SPEND_REPAY_FROM);
      const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, body.userId));
      const owedAccount = await systemAccount(tx, OWN_SPENDS_ACCOUNT);
      const total = rows.reduce((t, r) => t + r.amountPaise, 0);
      const voucher = await createVoucher(
        tx,
        {
          type: 'payment',
          date: body.date,
          narration: `Site spends paid by ${person!.name} from own UPI, repaid (${rows.length} ${rows.length === 1 ? 'spend' : 'spends'})`,
          lines: [
            { accountId: owedAccount.id, debitPaise: total },
            { accountId: from.id, creditPaise: total },
          ],
        },
        actor,
        audit,
      );
      await tx.update(siteCashEntries).set({ repaidByVoucherId: voucher.id }).where(inArray(siteCashEntries.id, ids));
      await tx.insert(ownSpendRepayments).values({ voucherId: voucher.id, userId: body.userId, requestId: body.requestId, requestFingerprint: fingerprint, createdBy: req.user.id });
      return { voucher, replayed: false };
    });
    return reply.status(out.replayed ? 200 : 201).send(out.voucher);
  });
}
