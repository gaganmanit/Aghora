import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './identity.js';

/** File attached to any document (doc_type + doc_id); bytes live in storage under storage_key. */
export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docType: text('doc_type').notNull(),
    docId: uuid('doc_id').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    storageKey: text('storage_key').notNull().unique(),
    requestId: uuid('request_id'),
    requestSha256: text('request_sha256'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attachments_doc_idx').on(t.docType, t.docId),
    uniqueIndex('attachments_request_unique').on(t.docType, t.docId, t.uploadedBy, t.requestId).where(sql`${t.requestId} is not null`),
    check('attachments_size_check', sql`${t.size} >= 0`),
    check('attachments_request_check', sql`(${t.requestId} is null and ${t.requestSha256} is null) or (${t.requestId} is not null and ${t.requestSha256} is not null and ${t.requestSha256} ~ '^[a-f0-9]{64}$')`),
  ],
);
