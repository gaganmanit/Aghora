import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { parties, projects } from './masters.js';

/** A document in the store; its file is the latest version. */
export const dmsDocuments = pgTable(
  'dms_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    category: text('category').notNull(),
    projectId: uuid('project_id').references(() => projects.id),
    partyId: uuid('party_id').references(() => parties.id),
    /** Sub-folder inside the category (and project/party), e.g. "RERA". */
    folder: text('folder'),
    description: text('description'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    expiryDate: date('expiry_date'),
    /** Roles that may open it besides the owner; empty means the office roles. */
    allowedRoles: text('allowed_roles').array().notNull().default(sql`'{}'::text[]`),
    currentVersion: integer('current_version').notNull().default(1),
    /** Pass 8, 4.5: a project document (a drawing) whose new versions notify the site. */
    sendToSite: boolean('send_to_site').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** The creator's initial upload intent remains stable after later metadata or file changes. */
    requestId: uuid('request_id'),
    requestFingerprint: text('request_fingerprint'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('dms_documents_category_check', sql`${t.category} in ('project', 'jv_land', 'client', 'vendor', 'contractor', 'statutory', 'company')`),
    check('dms_documents_project_check', sql`${t.category} <> 'project' or ${t.projectId} is not null`),
    check('dms_documents_party_check', sql`${t.category} not in ('client', 'vendor', 'contractor') or ${t.partyId} is not null`),
    check('dms_documents_request_check', sql`(${t.requestId} is null and ${t.requestFingerprint} is null) or (${t.requestId} is not null and ${t.requestFingerprint} is not null and ${t.requestFingerprint} ~ '^[a-f0-9]{64}$')`),
    uniqueIndex('dms_documents_request_unique').on(t.createdBy, t.requestId).where(sql`${t.requestId} is not null`),
    index('dms_documents_category_idx').on(t.category),
    index('dms_documents_project_idx').on(t.projectId),
    index('dms_documents_party_idx').on(t.partyId),
    index('dms_documents_expiry_idx').on(t.expiryDate),
  ],
);

/** Append-only versions of a document's file; bytes live in storage under storage_key. */
export const dmsVersions = pgTable(
  'dms_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => dmsDocuments.id),
    version: integer('version').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    storageKey: text('storage_key').notNull().unique(),
    note: text('note'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('dms_versions_document_version_unique').on(t.documentId, t.version), check('dms_versions_size_check', sql`${t.size} >= 0`)],
);

/** Pass 8, 4.5: "Seen on site" for a version, once per user. */
export const dmsAcknowledgements = pgTable(
  'dms_acknowledgements',
  {
    versionId: uuid('version_id')
      .notNull()
      .references(() => dmsVersions.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'dms_acknowledgements_pk', columns: [t.versionId, t.userId] })],
);
