import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projects } from './masters.js';

export const ROLES = ['owner', 'manager', 'accountant', 'supervisor'] as const;
export type Role = (typeof ROLES)[number];

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** Phone + password sign-in. Null for an owner linked to the urjaai SSO. */
    phone: text('phone').unique(),
    /** Also a way to sign in: a code is sent to it (auth/email.ts). */
    email: text('email').unique(),
    /**
     * argon2 hash. An SSO-only owner gets the hash of 32 random bytes nobody knows (unusable);
     * password sign-in also refuses any user with an sso_username.
     */
    passwordHash: text('password_hash').notNull(),
    /** urjaai SSO username (X-SSO-User); such a user has no ERP password. */
    ssoUsername: text('sso_username').unique(),
    role: text('role', { enum: ROLES }).notNull(),
    /** base32 TOTP secret; set by /auth/totp/setup, in force only once totp_enabled. */
    totpSecret: text('totp_secret'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('users_role_check', sql`${t.role} in ('owner', 'manager', 'accountant', 'supervisor')`),
    // Every user can sign in somehow: by phone, or through the SSO.
    check('users_sign_in_check', sql`${t.phone} is not null or ${t.ssoUsername} is not null`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    refreshHash: text('refresh_hash').notNull().unique(),
    device: text('device'),
    ip: text('ip'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/** Which projects a (non-owner) user may see. */
export const userProjects = pgTable(
  'user_projects',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] }), index('user_projects_project_idx').on(t.projectId)],
);
