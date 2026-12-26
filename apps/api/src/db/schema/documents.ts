import { bigserial, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';

/** Workflow history for any document (doc_type + doc_id). */
export const approvalActions = pgTable(
  'approval_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docType: text('doc_type').notNull(),
    docId: uuid('doc_id').notNull(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id),
    comment: text('comment'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('approval_actions_doc_idx').on(t.docType, t.docId)],
);

/** Append-only (trigger). Who changed what, with before/after snapshots. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Null only for events without a signed-in user. */
    actorId: uuid('actor_id').references(() => users.id),
    role: text('role'),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
    device: text('device'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_log_entity_idx').on(t.entity, t.entityId),
    index('audit_log_at_idx').on(t.at),
    // Pass 11, 4.9 (0131): the audit page filters by person and date.
    index('audit_log_actor_at_idx').on(t.actorId, t.at),
  ],
);
