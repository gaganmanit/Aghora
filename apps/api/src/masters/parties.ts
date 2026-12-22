import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PARTY_TYPES, partyCreateSchema, partyPatchSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { parties, type PartyType } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  type: z.enum(PARTY_TYPES).optional(),
  active: z.enum(['true', 'false']).optional(),
});

const notFound = () => new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** Bank JSON is stored without key order. Compare its meaningful fields in a fixed order. */
function bankIdentity(value: unknown) {
  if (value === null || typeof value !== 'object') return null;
  const bank = value as Record<string, unknown>;
  return JSON.stringify([bank.accountNo ?? null, bank.ifsc ?? null, bank.accountName ?? null, bank.bankName ?? null]);
}

/** Next free ledger code under a group account (3100 -> 3101, 3102, ...). */
async function nextLedgerCode(tx: DbOrTx, groupCode: string): Promise<string> {
  const [group] = await tx.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.systemKey, groupCode));
  if (!group) throw new Error(`Account group not found: ${groupCode}`);
  const children = await tx.select({ code: accounts.code }).from(accounts).where(eq(accounts.parentId, group.id));
  const max = children.reduce((m, c) => Math.max(m, Number(c.code)), Number(group.code));
  const next = max + 1;
  if (next >= Number(group.code) + 100) throw new DomainError('LEDGER_CODES_EXHAUSTED', 409, 'No free ledger code left');
  return String(next);
}

/** Capital and Current ledgers of a new partner, in the caller's transaction. */
async function createPartnerLedgers(tx: DbOrTx, party: { id: string; name: string }): Promise<void> {
  // Serialise code allocation so two partners created at once cannot pick the same code.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('partner-ledger-codes'))`);
  for (const [groupCode, suffix] of [['3100', 'Capital'], ['3200', 'Current']] as const) {
    const [group] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, groupCode));
    await tx.insert(accounts).values({
      code: await nextLedgerCode(tx, groupCode),
      name: `${party.name} ${suffix}`,
      kind: 'equity',
      parentId: group!.id,
      isGroup: false,
      partyId: party.id,
    });
  }
}

export async function partyRoutes(app: FastifyInstance): Promise<void> {
  const write = [app.authenticate, requirePermission('masters.write')];

  app.get('/api/parties', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    // Supervisors need labourer lists for attendance, nothing else.
    if (req.user.role === 'supervisor' && q.type !== 'labour') throw forbidden();
    const conds = [
      q.type ? eq(parties.type, q.type) : undefined,
      q.active ? eq(parties.active, q.active === 'true') : undefined,
    ];
    return app.db
      .select()
      .from(parties)
      .where(and(...conds))
      .orderBy(parties.name);
  });

  app.get('/api/parties/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await app.db.select().from(parties).where(eq(parties.id, id));
    if (!row) throw notFound();
    if (req.user.role === 'supervisor' && row.type !== 'labour') throw forbidden();
    return row;
  });

  app.post('/api/parties', { preHandler: write }, async (req, reply) => {
    const body = partyCreateSchema.parse(req.body);
    const created = await app.db.transaction(async (tx) => {
      const [row] = await tx.insert(parties).values(body).returning();
      if (row!.type === 'partner') await createPartnerLedgers(tx, row!);
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'parties', entityId: row!.id, after: row });
      return row!;
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/parties/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = partyPatchSchema.parse(req.body);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(parties).where(eq(parties.id, id)).for('update');
      if (!before) throw notFound();
      // Re-validate the whole party so cross-field rules (GSTIN state, labour rate, ...) hold.
      const merged = partyCreateSchema.parse({
        type: before.type as PartyType,
        name: before.name,
        gstin: before.gstin,
        pan: before.pan,
        stateCode: before.stateCode,
        phone: before.phone,
        address: before.address,
        bank: before.bank,
        trade: before.trade,
        tradeName: before.tradeName,
        creditDays: before.creditDays,
        msmeType: before.msmeType,
        udyamNo: before.udyamNo,
        dailyRatePaise: before.dailyRatePaise,
        profitShareBps: before.profitShareBps,
        active: before.active,
        ...patch,
      });
      // Every identity edit invalidates pending visits, including a vendor not yet verified.
      const identityChanged = before.type === 'vendor' &&
        ((merged.gstin ?? null) !== (before.gstin?.trim().toUpperCase() ?? null) || bankIdentity(merged.bank ?? null) !== bankIdentity(before.bank ?? null));
      const reverify = identityChanged && before.verificationStatus === 'verified';
      const [after] = await tx
        .update(parties)
        .set({ ...merged, ...(identityChanged ? { verificationRevision: randomUUID() } : {}), ...(reverify ? { verificationStatus: 'unverified' as const, verificationId: null } : {}) })
        .where(eq(parties.id, id))
        .returning();
      if (reverify) {
        await writeAudit(tx, {
          ...auditContext(req),
          action: 'verification_reset',
          entity: 'parties',
          entityId: id,
          before: { verificationStatus: before.verificationStatus, gstin: before.gstin, bank: before.bank },
          after: { verificationStatus: 'unverified', gstin: after!.gstin, bank: after!.bank },
        });
      }
      if (before.type === 'partner' && after!.name !== before.name) {
        for (const [groupCode, suffix] of [['3100', 'Capital'], ['3200', 'Current']] as const) {
          const [group] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, groupCode));
          await tx
            .update(accounts)
            .set({ name: `${after!.name} ${suffix}` })
            .where(and(eq(accounts.partyId, id), eq(accounts.parentId, group!.id)));
        }
      }
      await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'parties', entityId: id, before, after });
      return after!;
    });
  });
}
