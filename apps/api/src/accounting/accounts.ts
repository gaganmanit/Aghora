import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { accountCreateSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, type Account } from '../db/schema/accounting.js';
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
}
