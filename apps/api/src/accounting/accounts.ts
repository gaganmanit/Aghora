import type { FastifyInstance } from 'fastify';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { accountCreateSchema, accountPatchSchema, bankAccountCreateSchema, ERROR_MESSAGES } from '@aghora/shared';
import { rupeesText } from '../alerts/text.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalLines, type Account } from '../db/schema/accounting.js';
import { DomainError, isUniqueViolation } from '../errors.js';

/**
 * A system account by its key: the seed's canonical code (e.g. '2170' Goods Received Not
 * Billed). Usually equal to the account's code, but not always: if a user's ledger already
 * held the code, the seed put the system account on another one (see seedChartOfAccounts).
 * Throws if the chart has no such system account.
 */
export async function systemAccount(db: DbOrTx, key: string): Promise<Account> {
  const [row] = await db.select().from(accounts).where(eq(accounts.systemKey, key));
  if (!row) throw new Error(`System account not found: ${key}`);
  return row;
}

/** Project-cost ledgers (codes 5100-5699) always need a project on every journal line. */
export function isProjectCostCode(code: string): boolean {
  return /^5[1-6][0-9]{2}$/.test(code);
}

/** Whether a journal line on this account must carry a project. */
export function requiresProject(account: Pick<Account, 'code' | 'requiresProject'>): boolean {
  return account.requiresProject || isProjectCostCode(account.code);
}

export async function accountRoutes(app: FastifyInstance): Promise<void> {
  /** The chart of accounts as a flat list (tree via parentId), ordered by code. */
  app.get('/api/accounts', { preHandler: app.authenticate }, async () => {
    return app.db.select().from(accounts).orderBy(accounts.code);
  });

  /** A new ledger under an existing group, e.g. a bank account under 1120. */
  app.post('/api/accounts', { preHandler: [app.authenticate, requirePermission('masters.write')] }, async (req, reply) => {
    const body = accountCreateSchema.parse(req.body);
    try {
      const created = await app.db.transaction(async (tx) => {
        const [parent] = await tx.select().from(accounts).where(eq(accounts.id, body.parentId));
        if (!parent) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Parent account does not exist');
        if (!parent.isGroup) throw new DomainError('PARENT_NOT_GROUP', 422, 'Ledgers can only be created under a group account');
        const [row] = await tx
          .insert(accounts)
          .values({
            code: body.code,
            name: body.name,
            kind: parent.kind,
            parentId: parent.id,
            isGroup: false,
            isCashBank: body.isCashBank,
            requiresProject: body.requiresProject || isProjectCostCode(body.code),
            controlPartyType: body.controlPartyType ?? null,
          })
          .returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'accounts', entityId: row!.id, after: row });
        return row!;
      });
      return reply.status(201).send(created);
    } catch (err) {
      if (isUniqueViolation(err, 'accounts_code_unique')) {
        throw new DomainError('ACCOUNT_CODE_TAKEN', 409, 'An account with this code already exists');
      }
      throw err;
    }
  });

  /**
   * Pass 11, 1.2: rename a ledger, or make it inactive. It keeps its id, so every report and statement
   * keeps its history under the new name. A ledger the app posts to itself (system key) and a
   * partner's own ledger are locked; a group is renamed through its ledgers. A ledger is made
   * inactive only once its balance is zero (posting already refuses an inactive ledger).
   */
  app.patch('/api/accounts/:id', { preHandler: [app.authenticate, requirePermission('masters.write')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const patch = accountPatchSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(accounts).where(eq(accounts.id, id)).for('update');
      if (!before) throw new DomainError('ACCOUNT_NOT_FOUND', 404, 'Account not found');
      if (before.systemKey || before.partyId) throw new DomainError('SYSTEM_LEDGER_LOCKED', 422, ERROR_MESSAGES.SYSTEM_LEDGER_LOCKED);
      if (before.isGroup) throw new DomainError('GROUP_ACCOUNT', 422, ERROR_MESSAGES.LEDGER_GROUP_LOCKED);
      if (patch.active === false && before.active) {
        const [row] = await tx
          .select({ net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
          .from(journalLines)
          .where(eq(journalLines.accountId, id));
        const net = row?.net ?? 0;
        if (net !== 0) throw new DomainError('LEDGER_HAS_BALANCE', 409, ERROR_MESSAGES.LEDGER_HAS_BALANCE(`${rupeesText(Math.abs(net))} ${net > 0 ? 'Dr' : 'Cr'}`));
      }
      const [after] = await tx
        .update(accounts)
        .set({ ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.active !== undefined ? { active: patch.active } : {}) })
        .where(eq(accounts.id, id))
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'accounts', entityId: id, before, after });
      return after!;
    });
  });

  /**
   * Pass 11, 1.2: a bank account as a cash-or-bank ledger under 1120 Bank Accounts, named
   * "{bankName} ••{lastDigits}", with the first free code from 1121 to 1149 (422 BANK_CODES_FULL).
   * The same last digits and IFSC again: 409 BANK_ACCOUNT_EXISTS.
   */
  app.post('/api/accounts/bank', { preHandler: [app.authenticate, requirePermission('masters.write')] }, async (req, reply) => {
    const body = bankAccountCreateSchema.parse(req.body);
    const created = await app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bank-ledger-codes'))`);
      const group = await systemAccount(tx, '1120');
      const ifsc = body.ifsc ?? null;
      const [same] = await tx
        .select({ name: accounts.name })
        .from(accounts)
        .where(and(eq(accounts.bankLastDigits, body.lastDigits), sql`${accounts.bankIfsc} is not distinct from ${ifsc}`));
      if (same) throw new DomainError('BANK_ACCOUNT_EXISTS', 409, ERROR_MESSAGES.BANK_ACCOUNT_EXISTS(same.name));
      const taken = new Set((await tx.select({ code: accounts.code }).from(accounts).where(and(gte(accounts.code, '1121'), lte(accounts.code, '1149')))).map((a) => a.code));
      let code: string | undefined;
      for (let n = 1121; n <= 1149 && !code; n++) if (!taken.has(String(n))) code = String(n);
      if (!code) throw new DomainError('BANK_CODES_FULL', 422, ERROR_MESSAGES.BANK_CODES_FULL);
      const [row] = await tx
        .insert(accounts)
        .values({ code, name: `${body.bankName} ••${body.lastDigits}`, kind: group.kind, parentId: group.id, isGroup: false, isCashBank: true, bankIfsc: ifsc, bankLastDigits: body.lastDigits })
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'accounts', entityId: row!.id, after: row });
      return row!;
    });
    return reply.status(201).send(created);
  });
}
