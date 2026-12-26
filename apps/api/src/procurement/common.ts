import type { FastifyRequest } from 'fastify';
import { inArray } from 'drizzle-orm';
import { milliToQty, qtyToMilli } from '@aghora/shared';
import { auditContext, type AuditEvent } from '../audit/audit.js';
import type { Actor } from '../accounting/posting.js';
import type { DbOrTx } from '../db/client.js';
import { items, type Item } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';

export type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

export function actorAndAudit(req: FastifyRequest): { actor: Actor; audit: AuditInfo } {
  const { ip, device } = auditContext(req);
  return { actor: { id: req.user.id, role: req.user.role }, audit: { ip, device } };
}

export const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** Items by id; 422 UNKNOWN_ITEM if any is missing, ITEM_INACTIVE if one is inactive (unless allowed). */
export async function loadItems(db: DbOrTx, ids: readonly string[], opts: { allowInactive?: readonly string[] } = {}): Promise<Map<string, Item>> {
  const wanted = [...new Set(ids)];
  // Keep the units read to build a new line stable until its reference exists.
  const rows = wanted.length === 0 ? [] : await db.select().from(items).where(inArray(items.id, wanted)).orderBy(items.id).for('share');
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of wanted) {
    const it = byId.get(id);
    if (!it) throw new DomainError('UNKNOWN_ITEM', 422, 'Unknown item');
    if (!it.active && !opts.allowInactive?.includes(id)) throw new DomainError('ITEM_INACTIVE', 422, `${it.name} is inactive`);
  }
  return byId;
}

/** Sum of decimal quantity strings, exactly. */
export function sumQty(values: ReadonlyArray<string | null | undefined>): string {
  return milliToQty(values.reduce((s, v) => s + (v ? qtyToMilli(v) : 0n), 0n));
}

/** A numeric(14,3) value as the API shows quantities ("12.500"). */
export const qtyOut = (v: string | null) => (v === null ? null : milliToQty(qtyToMilli(v)));
