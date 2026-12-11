import type { FastifyRequest } from 'fastify';
import type { DbOrTx } from '../db/client.js';
import { auditLog } from '../db/schema/documents.js';

export interface AuditEvent {
  /** id/role are null only for events with no signed-in user. */
  actor: { id: string | null; role: string | null };
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  device?: string | null;
}

/** Appends one audit_log row. Pass the transaction that makes the change, so both commit together. */
export async function writeAudit(tx: DbOrTx, e: AuditEvent): Promise<void> {
  await tx.insert(auditLog).values({
    actorId: e.actor.id,
    role: e.actor.role,
    action: e.action,
    entity: e.entity,
    entityId: e.entityId ?? null,
    before: e.before ?? null,
    after: e.after ?? null,
    ip: e.ip ?? null,
    device: e.device ?? null,
  });
}

/** Actor, IP and device of a request (after `app.authenticate`), to spread into an AuditEvent. */
export function auditContext(req: FastifyRequest): Pick<AuditEvent, 'actor' | 'ip' | 'device'> {
  return {
    actor: { id: req.user?.id ?? null, role: req.user?.role ?? null },
    ip: req.ip,
    device: req.headers['user-agent'] ?? null,
  };
}
