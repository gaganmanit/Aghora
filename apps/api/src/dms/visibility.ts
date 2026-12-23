import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Role } from '@aghora/shared';
import type { DbOrTx } from '../db/client.js';
import { escalationTickets as tickets, notifications as notes } from '../db/schema/alerts.js';
import { dmsDocuments as documents } from '../db/schema/dms.js';
import { users, userProjects } from '../db/schema/identity.js';

/** Mirror canView at the point of delivery or reading. A former uploader has no special access.
 * Apply this before grouping or pagination so a hidden record cannot affect counts or page sizes. */
function allowed() {
  return sql`(${users.role} = 'owner' or (
    ((cardinality(${documents.allowedRoles}) = 0 and ${users.role} in ('manager','accountant'))
      or ${users.role} = any(${documents.allowedRoles}))
    and (${users.role} <> 'supervisor' or ${documents.projectId} is null
      or exists (select 1 from ${userProjects}
        where ${userProjects.userId} = ${users.id} and ${userProjects.projectId} = ${documents.projectId}))))`;
}

export function documentScope(userId: string) {
  return sql`exists (select 1 from ${users} where ${users.id} = ${userId} and ${users.active} and ${allowed()})`;
}

export async function documentViewers(db: DbOrTx, id: string, role?: Role) {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(documents, eq(documents.id, id))
    .where(and(eq(users.active, true), role && eq(users.role, role), allowed()))
    .orderBy(asc(users.id));
  return rows.map((row) => row.id);
}

// Most open cases have already reached everyone. Check those in batches rather
// than resolving viewers and attempting repeat inserts for every ticket on each tick.
export async function pendingDocumentHandoffs(db: DbOrTx, ids: string[], level: number, role: Role) {
  if (!ids.length) return [];
  const missing = await db.selectDistinct({ id: tickets.id })
    .from(tickets)
    .innerJoin(documents, sql`${documents.id}::text = ${tickets.entityId}`)
    .innerJoin(users, and(eq(users.active, true), eq(users.role, role)))
    .where(and(
      inArray(tickets.id, ids),
      eq(tickets.entityType, 'dms_document'), eq(tickets.status, 'open'), eq(tickets.level, level),
      allowed(),
      sql`not exists (select 1 from ${notes} where ${notes.userId} = ${users.id}
        and ${notes.dedupeKey} = 'esc:' || ${tickets.id}::text || ':L' || ${tickets.level}::text)`,
    ));
  return missing.map(ticket => ticket.id);
}

function visibleRecord(userId: string, id: SQL, extra: SQL) {
  return sql`exists (select 1 from ${documents}
    where ${documents.id}::text = ${id} and ${documentScope(userId)} and ${extra})`;
}

/** Resolved cases remain in history for people who can still open the record. */
export function ticketScope(userId: string) {
  return sql`(${tickets.entityType} <> 'dms_document' or ${visibleRecord(userId, sql`${tickets.entityId}`, sql`true`)})`;
}

/** Preserve the delivery log but retire obsolete expiry actions from the work inbox. */
export function notificationScope(userId: string) {
  const current = sql`${documents.archivedAt} is null and ${documents.expiryDate} is not null
    and split_part(${notes.dedupeKey}, ':', 3) = to_char(${documents.expiryDate}, 'YYYY-MM-DD')`;
  return sql`(case ${notes.entityType}
    when 'dms_document' then case when ${notes.kind} = 'document'
      -- Pass 8, 4.5: a new version sent to site, shown while the document is open to the reader and not archived.
      then ${visibleRecord(userId, sql`${notes.entityId}`, sql`${documents.archivedAt} is null`)}
      else ${visibleRecord(userId, sql`${notes.entityId}`, current)} end
    when 'escalation_ticket' then exists (select 1 from ${tickets}
      where ${tickets.id}::text = ${notes.entityId}
      and (${tickets.entityType} <> 'dms_document' or (${tickets.status} = 'open' and ${ticketScope(userId)})))
    else true end)`;
}
