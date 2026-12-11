import { eq, sql, type SQL } from 'drizzle-orm';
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
