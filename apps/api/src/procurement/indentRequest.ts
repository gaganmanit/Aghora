import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { can, milliToQty, qtyToMilli, type IndentCreate } from '@aghora/shared';
import { projectIdsOf, type AuthUser } from '../auth/guard.js';
import type { Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { indents } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';

export const indentRequestMissing = () => new DomainError('INDENT_REQUEST_NOT_FOUND', 404, 'Indent request not found');

export function assertIndentOperator(user: AuthUser, expectedOperatorId?: string) {
  if (expectedOperatorId && expectedOperatorId.toLowerCase() !== user.id.toLowerCase()) {
    throw new DomainError('INDENT_OPERATOR_CHANGED', 409, 'The signed-in user changed. Return to the original account before continuing this indent.');
  }
}

/** Keep the original requested values separate from later editable indent contents. */
export function indentRequestFields(input: IndentCreate, actorId: string, requestId?: string) {
  if (!requestId) return { requestId: null, requestFingerprint: null };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    actorId: actorId.toLowerCase(), projectId: input.projectId.toLowerCase(), requiredBy: input.requiredBy,
    note: input.note?.trim() || null,
    lines: input.lines.map(line => ({ itemId: line.itemId.toLowerCase(), qty: milliToQty(qtyToMilli(line.qty)), note: line.note?.trim() || null })),
  })).digest('hex');
  return { requestId: requestId.toLowerCase(), requestFingerprint };
}

/** Creation and lookup serialize the same actor/key before taking an existing indent lock. */
export async function findIndentRequest(tx: Tx, actorId: string, requestId: string) {
  const key = actorId.toLowerCase() + ':' + requestId.toLowerCase();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('indent_create_request'), hashtext(${key}))`);
  const [saved] = await tx.select().from(indents).where(and(eq(indents.createdBy, actorId), eq(indents.requestId, requestId.toLowerCase()))).for('share');
  return saved ?? null;
}

/** Assignment changes take the same user lock. Recheck after waiting on a request or indent. */
export async function currentIndentOperator(tx: Tx, actor: AuthUser): Promise<AuthUser> {
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
  if (!current?.active || current.role !== actor.role || !can(current.role, 'indents.create')) {
    throw new DomainError('FORBIDDEN', 403, 'You do not have permission to continue this indent request');
  }
  return { ...actor, projectIds: current.role === 'supervisor' ? await projectIdsOf(tx, actor.id) : actor.projectIds };
}

export const visibleIndentProject = (actor: AuthUser, projectId: string) => actor.role !== 'supervisor' || actor.projectIds.includes(projectId);
