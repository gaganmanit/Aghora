import { eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SETTING_SCHEMAS } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { DomainError } from '../errors.js';
import type { DbOrTx } from '../db/client.js';
import { settings } from '../db/schema/masters.js';

/**
 * A setting value as a jsonb SQL expression. Use this when writing `settings.value`:
 * drizzle sends a plain `null` as SQL NULL (rejected by NOT NULL), whereas this stores
 * JSON null.
 */
export function settingValue(value: unknown): SQL {
  return sql`${JSON.stringify(value)}::jsonb`;
}

/** Value of a setting (may be JSON null); throws if the key does not exist. */
export async function getSetting<T>(db: DbOrTx, key: string): Promise<T> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  if (!row) throw new Error(`Setting not found: ${key}`);
  return row.value as T;
}

/** Inserts or replaces a setting. */
export async function setSetting(db: DbOrTx, key: string, value: unknown): Promise<void> {
  const v = settingValue(value);
  await db.insert(settings).values({ key, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
}

/** Setting row as the API shows it, or null if the key does not exist. */
export async function findSetting(db: DbOrTx, key: string): Promise<{ key: string; value: unknown } | null> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return row ?? null;
}

const keyParams = z.object({ key: z.string().min(1).max(100) });
const putBody = z.object({ value: z.unknown() }).strict();

const notFound = () => new DomainError('SETTING_NOT_FOUND', 404, 'Setting not found');

/** Company settings: readable by owner/manager/accountant, writable by the owner; only seeded keys exist. */
export async function settingRoutes(app: FastifyInstance): Promise<void> {
  const readers = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/settings', { preHandler: readers }, async () => {
    const rows = await app.db.select().from(settings).orderBy(settings.key);
    return rows.map((r) => ({ key: r.key, value: r.value }));
  });

  app.get('/api/settings/:key', { preHandler: readers }, async (req) => {
    const { key } = keyParams.parse(req.params);
    const row = await findSetting(app.db, key);
    if (!row) throw notFound();
    return { key: row.key, value: row.value };
  });

  app.put('/api/settings/:key', { preHandler: [app.authenticate, requirePermission('settings.write')] }, async (req) => {
    const { key } = keyParams.parse(req.params);
    const body = putBody.parse(req.body);
    const schema = Object.hasOwn(SETTING_SCHEMAS, key) ? SETTING_SCHEMAS[key as keyof typeof SETTING_SCHEMAS] : undefined;
    const existing = await findSetting(app.db, key);
    if (!schema || !existing) throw notFound();
    const parsed = z.object({ value: schema }).safeParse({ value: body.value });
    if (!parsed.success) throw parsed.error;
    const value = parsed.data.value;
    await app.db.transaction(async (tx) => {
      await setSetting(tx, key, value);
      await writeAudit(tx, {
        ...auditContext(req),
        action: 'update',
        entity: 'settings',
        entityId: key,
        before: { value: existing.value },
        after: { value },
      });
    });
    return { key, value };
  });
}
