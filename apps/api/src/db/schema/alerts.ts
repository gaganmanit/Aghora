import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { projects } from './masters.js';

/** In-app notifications, one row per recipient. `dedupe_key` stops the same alert twice to one user. */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** approval_request, approval_decision, escalation, document_expiry, gst, bank, ... */
    kind: text('kind').notNull(),
    severity: text('severity').notNull().default('info'),
    title: text('title').notNull(),
    body: text('body'),
    /** In-app path of the record, e.g. /vouchers/<id>. */
    link: text('link'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    dedupeKey: text('dedupe_key'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('notifications_severity_check', sql`${t.severity} in ('info', 'success', 'warning', 'critical')`),
    index('notifications_user_idx').on(t.userId, t.createdAt),
    index('notifications_unread_idx').on(t.userId).where(sql`${t.readAt} is null`),
    uniqueIndex('notifications_dedupe_unique').on(t.userId, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
  ],
);

/** A rule of the escalation matrix: what to watch and who hears about it after how long. */
export const escalationRules = pgTable(
  'escalation_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    source: text('source').notNull(),
    condition: text('condition'),
    level1Hours: integer('level1_hours').notNull(),
    level2Hours: integer('level2_hours').notNull(),
    level3Hours: integer('level3_hours').notNull(),
    level1Role: text('level1_role').notNull(),
    level2Role: text('level2_role').notNull(),
    level3Role: text('level3_role').notNull(),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('escalation_rules_levels_check', sql`${t.level1Hours} >= 0 and ${t.level1Hours} <= ${t.level2Hours} and ${t.level2Hours} <= ${t.level3Hours}`),
  ],
);

/** An item that breached a rule. One open ticket per rule and item; resolved when the item clears. */
export const escalationTickets = pgTable(
  'escalation_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleId: uuid('rule_id').references(() => escalationRules.id),
    source: text('source').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    title: text('title').notNull(),
    link: text('link'),
    projectId: uuid('project_id').references(() => projects.id),
    /** When the item became pending (the SLA clock starts here). */
    since: timestamp('since', { withTimezone: true }).notNull(),
    level: integer('level').notNull(),
    status: text('status').notNull().default('open'),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }).notNull().defaultNow(),
    acknowledgedBy: uuid('acknowledged_by').references(() => users.id),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('escalation_tickets_level_check', sql`${t.level} between 1 and 3`),
    check('escalation_tickets_status_check', sql`${t.status} in ('open', 'resolved')`),
    uniqueIndex('escalation_tickets_open_unique')
      .on(t.ruleId, t.entityType, t.entityId)
      .where(sql`${t.status} = 'open'`),
    index('escalation_tickets_status_idx').on(t.status),
  ],
);
