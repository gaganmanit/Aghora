import { sql } from 'drizzle-orm';
import { bigint, check, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { projects } from './masters.js';

/** Budget of a project per cost head (material, labour, ...). */
export const projectBudgets = pgTable(
  'project_budgets',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    head: text('head').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.head] }),
    check('project_budgets_head_check', sql`${t.head} in ('material', 'labour', 'subcontract', 'assets', 'wastage', 'other')`),
    check('project_budgets_amount_check', sql`${t.amountPaise} >= 0`),
  ],
);

/** Per-user preferences (e.g. dashboard.design). */
export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);
