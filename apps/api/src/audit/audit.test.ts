import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../test/helpers.js';
import { seed } from '../db/seed.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { writeAudit } from './audit.js';

let t: Awaited<ReturnType<typeof createTestDb>>;
let ownerId: string;

beforeAll(async () => {
  t = await createTestDb();
  await seed(t.db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
  const [owner] = await t.db.select().from(users);
  ownerId = owner!.id;
});

afterAll(async () => {
  await t.drop();
});

async function pgError(p: Promise<unknown>): Promise<{ message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message: string } };
    return err.cause ?? err;
  }
  throw new Error('expected the operation to fail');
}

describe('writeAudit', () => {
  it('records actor, action, entity and before/after snapshots inside a transaction', async () => {
    await t.db.transaction(async (tx) => {
      await writeAudit(tx, {
        actor: { id: ownerId, role: 'owner' },
        action: 'update',
        entity: 'settings',
        entityId: 'company.name',
        before: { value: 'A' },
        after: { value: 'B' },
        ip: '10.0.0.1',
        device: 'test',
      });
    });
    const rows = await t.db.select().from(auditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: ownerId,
      role: 'owner',
      action: 'update',
      entity: 'settings',
      entityId: 'company.name',
      before: { value: 'A' },
      after: { value: 'B' },
      ip: '10.0.0.1',
      device: 'test',
    });
    expect(rows[0]!.at).toBeInstanceOf(Date);
  });

  it('stores missing optional fields as null', async () => {
    await writeAudit(t.db, {
      actor: { id: ownerId, role: 'owner' },
      action: 'create',
      entity: 'projects',
      entityId: 'p1',
    });
    const [row] = await t.db.select().from(auditLog).where(sql`${auditLog.entityId} = 'p1'`);
    expect(row).toMatchObject({ before: null, after: null, ip: null, device: null });
  });

  it('audit_log rejects UPDATE and DELETE', async () => {
    const upd = await pgError(t.db.execute(sql`update audit_log set action = 'tampered'`));
    expect(upd.message).toMatch(/append-only/);
    const del = await pgError(t.db.execute(sql`delete from audit_log`));
    expect(del.message).toMatch(/append-only/);
    const [r] = await t.db.select({ n: sql<number>`count(*)::int` }).from(auditLog);
    expect(r!.n).toBe(2);
  });
});
