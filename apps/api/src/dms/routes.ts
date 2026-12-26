import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart, { type MultipartFile, type MultipartValue } from '@fastify/multipart';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  can,
  dateSchema,
  DMS_CATEGORIES,
  DMS_CATEGORY_LABEL,
  DMS_EXPIRY_ALERT_DAYS,
  DMS_PARTY_CATEGORY,
  ERROR_MESSAGES,
  dmsDocumentCreateSchema,
  dmsDocumentPatchSchema,
  type DmsCategory,
  type Role,
} from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { projectIdsOf, requirePermission, type AuthUser } from '../auth/guard.js';
import { todayIst } from '../approvals/workflow.js';
import type { Db, DbOrTx } from '../db/client.js';
import { dmsAcknowledgements, dmsDocuments, dmsVersions } from '../db/schema/dms.js';
import { userProjects, users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, conflict } from '../errors.js';
import { DiskStorage, detectFileType, newStorageKey, type Storage } from '../files/storage.js';
import { documentViewers } from './visibility.js';
import { projectFile } from './projectFile.js';
import { assertDocumentOperator, documentRequestFields, documentRequestMissing, findDocumentRequest, publicDocument } from './createRequest.js';
import { activeUsersWithRoles, notify } from '../alerts/notifications.js';
import { registerEscalationSource, registerEvaluatorStep, resolveEscalation } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';

export const MAX_DMS_BYTES = 25 * 1024 * 1024;
const OFFICE: Role[] = ['owner', 'manager', 'accountant'];

type Doc = typeof dmsDocuments.$inferSelect;

const notFound = () => new DomainError('DOCUMENT_NOT_FOUND', 404, 'Document not found');
const forbidden = () => new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');

/** The roles that may open a document: its list (owner always), or the office roles when the list is empty. */
export function viewerRoles(doc: Pick<Doc, 'allowedRoles'>): Role[] {
  const listed = doc.allowedRoles as Role[];
  return listed.length === 0 ? OFFICE : [...new Set<Role>(['owner', ...listed])];
}

/** Whether the user may open the document (supervisors also only on their projects). */
export function canView(user: AuthUser, doc: Pick<Doc, 'allowedRoles' | 'projectId'>): boolean {
  if (user.role === 'owner') return true;
  if (!viewerRoles(doc).includes(user.role)) return false;
  if (user.role === 'supervisor') return !doc.projectId || user.projectIds.includes(doc.projectId);
  return true;
}

/** Whether the user may change the document's details or add a version. */
function canEdit(user: AuthUser, doc: Doc): boolean {
  return canView(user, doc) && (can(user.role, 'dms.manage') || doc.createdBy === user.id);
}

// Assignment changes lock the same user row. An upload may outlive its opening assignment.
async function currentEditor(tx: DbOrTx, actor: AuthUser): Promise<AuthUser> {
  const [user] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
  if (!user?.active || user.role !== actor.role) throw forbidden();
  return actor.role === 'supervisor' ? { ...actor, projectIds: await projectIdsOf(tx, actor.id) } : actor;
}

function fieldValue(fields: MultipartFile['fields'], name: string): string | undefined {
  const f = fields[name];
  const first = Array.isArray(f) ? f[0] : f;
  return first && first.type === 'field' ? String((first as MultipartValue).value) : undefined;
}

function cleanFilename(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200) || 'file';
}

async function readBytes(app: FastifyInstance, part: MultipartFile): Promise<Buffer> {
  try {
    return await part.toBuffer();
  } catch (err) {
    if (err instanceof app.multipartErrors.RequestFileTooLargeError) throw new DomainError('FILE_TOO_LARGE', 413, 'Files can be at most 25 MB');
    throw err;
  }
}

async function readFile(app: FastifyInstance, part: MultipartFile) {
  const bytes = await readBytes(app, part);
  const mime = detectFileType(bytes);
  if (!mime) throw new DomainError('UNSUPPORTED_FILE', 415, 'Only PDF, JPEG, PNG and WebP files can be stored');
  return { bytes, mime };
}

const listQuery = z.object({
  category: z.enum(DMS_CATEGORIES).optional(),
  projectId: z.string().uuid().optional(),
  partyId: z.string().uuid().optional(),
  folder: z.string().max(80).optional(),
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(40).optional(),
  /** Only documents expiring within this many days (or already expired). */
  expiringDays: z.coerce.number().int().min(0).max(3650).optional(),
  archived: z.enum(['0', '1']).default('0'),
});
const idParams = z.object({ id: z.string().uuid() });
const versionParams = z.object({ id: z.string().uuid(), n: z.coerce.number().int().min(1) });
const sharedBody = z.object({ contractorId: z.string().uuid().nullish() }).strict();
const requestUuid = z.string().uuid().transform(value => value.toLowerCase());
const requestParams = z.object({ requestId: requestUuid }).strict();
const requestQuery = z.object({ expectedOperatorId: requestUuid.optional() }).strict();
function assertRevision(current: Date, expected?: string) {
  if (revisionChanged(expected, current)) {
    throw conflict('DOCUMENT_CHANGED');
  }
}

const docColumns = {
  id: dmsDocuments.id,
  title: dmsDocuments.title,
  category: dmsDocuments.category,
  projectId: dmsDocuments.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  partyId: dmsDocuments.partyId,
  partyName: parties.name,
  folder: dmsDocuments.folder,
  description: dmsDocuments.description,
  tags: dmsDocuments.tags,
  expiryDate: dmsDocuments.expiryDate,
  allowedRoles: dmsDocuments.allowedRoles,
  currentVersion: dmsDocuments.currentVersion,
  sendToSite: dmsDocuments.sendToSite,
  archivedAt: dmsDocuments.archivedAt,
  createdBy: dmsDocuments.createdBy,
  createdByName: users.name,
  createdAt: dmsDocuments.createdAt,
  updatedAt: dmsDocuments.updatedAt,
  fileId: sql<string | null>`(select v.id from dms_versions v where v.document_id = ${dmsDocuments.id} order by v.version desc limit 1)`,
  mime: sql<string | null>`(select v.mime from dms_versions v where v.document_id = ${dmsDocuments.id} order by v.version desc limit 1)`,
  size: sql<number | null>`(select v.size from dms_versions v where v.document_id = ${dmsDocuments.id} order by v.version desc limit 1)`.mapWith(Number),
  filename: sql<string | null>`(select v.filename from dms_versions v where v.document_id = ${dmsDocuments.id} order by v.version desc limit 1)`,
};

function baseQuery(db: DbOrTx) {
  return db
    .select(docColumns)
    .from(dmsDocuments)
    .leftJoin(projects, eq(projects.id, dmsDocuments.projectId))
    .leftJoin(parties, eq(parties.id, dmsDocuments.partyId))
    .innerJoin(users, eq(users.id, dmsDocuments.createdBy));
}

/** Days from today (IST) to the expiry date; negative once expired. */
export const daysToExpiry = (expiry: string, today = todayIst()) => Math.round((Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

async function loadDoc(db: DbOrTx, id: string): Promise<Doc> {
  const [doc] = await db.select().from(dmsDocuments).where(eq(dmsDocuments.id, id));
  if (!doc) throw notFound();
  return doc;
}

async function checkLinks(db: DbOrTx, d: { category: DmsCategory; projectId?: string | null; partyId?: string | null }) {
  if (d.projectId) {
    const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, d.projectId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  }
  if (d.partyId) {
    const [p] = await db.select({ type: parties.type }).from(parties).where(eq(parties.id, d.partyId));
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown party');
    const want = DMS_PARTY_CATEGORY[d.category];
    if (want && p.type !== want) throw new DomainError('PARTY_TYPE_MISMATCH', 422, `Choose a ${want} for ${DMS_CATEGORY_LABEL[d.category]}`);
  }
}

/** Visible documents counted by category, then project/party, then sub-folder (the folder tree). */
function tree(docs: Array<{ category: string; projectId: string | null; projectCode: string | null; projectName: string | null; partyId: string | null; partyName: string | null; folder: string | null }>) {
  return DMS_CATEGORIES.map((category) => {
    const inCat = docs.filter((d) => d.category === category);
    const entities = new Map<string, { id: string; name: string; code: string | null; count: number; folders: Map<string, number> }>();
    const loose = new Map<string, number>();
    for (const d of inCat) {
      const entityId = d.projectId ?? d.partyId;
      const folder = d.folder ?? '';
      if (entityId) {
        const e = entities.get(entityId) ?? { id: entityId, name: d.projectName ?? d.partyName ?? '', code: d.projectCode, count: 0, folders: new Map() };
        e.count++;
        if (folder) e.folders.set(folder, (e.folders.get(folder) ?? 0) + 1);
        entities.set(entityId, e);
      } else if (folder) loose.set(folder, (loose.get(folder) ?? 0) + 1);
    }
    return {
      category,
      label: DMS_CATEGORY_LABEL[category],
      count: inCat.length,
      entities: [...entities.values()]
        .sort((a, b) => (a.code ?? a.name).localeCompare(b.code ?? b.name))
        .map((e) => ({ ...e, folders: [...e.folders.entries()].sort().map(([name, count]) => ({ name, count })) })),
      folders: [...loose.entries()].sort().map(([name, count]) => ({ name, count })),
    };
  });
}

/** Document management (M12): folders by category, versions, tags, expiry, role-based access, preview. */
export async function dmsRoutes(app: FastifyInstance, opts: { storage?: Storage }): Promise<void> {
  const storage = opts.storage ?? new DiskStorage(app.config.FILES_DIR);
  await app.register(multipart, { limits: { fileSize: MAX_DMS_BYTES, files: 1, fields: 5, fieldSize: 20_000 } });
  const signedIn = { preHandler: app.authenticate };
  const uploaders = { preHandler: [app.authenticate, requirePermission('dms.upload')] };

  const visible = async (req: FastifyRequest, archived: boolean) => {
    const rows = await baseQuery(app.db).where(archived ? isNotNull(dmsDocuments.archivedAt) : isNull(dmsDocuments.archivedAt)).orderBy(asc(dmsDocuments.title));
    return rows.filter((d) => canView(req.user, d));
  };

  app.get('/api/dms/tree', signedIn, async (req) => {
    const docs = await visible(req, false);
    const today = todayIst();
    return {
      total: docs.length,
      expiringSoon: docs.filter((d) => d.expiryDate && daysToExpiry(d.expiryDate, today) >= 0 && daysToExpiry(d.expiryDate, today) <= 30).length,
      expired: docs.filter((d) => d.expiryDate && daysToExpiry(d.expiryDate, today) < 0).length,
      categories: tree(docs),
      tags: [...new Set(docs.flatMap((d) => d.tags))].sort(),
    };
  });

  app.get('/api/dms/documents', signedIn, async (req) => {
    const q = listQuery.parse(req.query);
    const today = todayIst();
    const docs = (await visible(req, q.archived === '1')).filter(
      (d) =>
        (!q.category || d.category === q.category) &&
        (!q.projectId || d.projectId === q.projectId) &&
        (!q.partyId || d.partyId === q.partyId) &&
        (q.folder === undefined || (d.folder ?? '') === q.folder) &&
        (!q.tag || d.tags.includes(q.tag)) &&
        (q.expiringDays === undefined || (d.expiryDate !== null && daysToExpiry(d.expiryDate, today) <= q.expiringDays)) &&
        (!q.q || `${d.title} ${d.description ?? ''} ${d.tags.join(' ')} ${d.filename ?? ''} ${d.partyName ?? ''} ${d.projectCode ?? ''}`.toLowerCase().includes(q.q.toLowerCase())),
    );
    return docs.map((d) => ({ ...d, daysToExpiry: d.expiryDate ? daysToExpiry(d.expiryDate, today) : null, canEdit: canEdit(req.user, d as unknown as Doc) }));
  });

  app.get('/api/dms/documents/:id', signedIn, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async tx => {
      const [doc] = await baseQuery(tx).where(eq(dmsDocuments.id, id));
      if (!doc || !canView(req.user, doc)) throw notFound();
      const versions = await tx
        .select({ id: dmsVersions.id, version: dmsVersions.version, filename: dmsVersions.filename, mime: dmsVersions.mime, size: dmsVersions.size, note: dmsVersions.note, uploadedBy: dmsVersions.uploadedBy, uploadedByName: users.name, at: dmsVersions.at })
        .from(dmsVersions)
        .innerJoin(users, eq(users.id, dmsVersions.uploadedBy))
        .where(eq(dmsVersions.documentId, id))
        .orderBy(desc(dmsVersions.version));
      const { seenIds, ...site } = await siteAcknowledgements(tx, doc, versions[0]);
      return { ...doc, seenByMe: seenIds.has(req.user.id), daysToExpiry: doc.expiryDate ? daysToExpiry(doc.expiryDate) : null, canEdit: canEdit(req.user, doc as unknown as Doc), versions, ...site };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.get('/api/dms/documents/requests/:requestId', uploaders, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { requestId } = requestParams.parse(req.params);
    const { expectedOperatorId } = requestQuery.parse(req.query);
    assertDocumentOperator(req.user, expectedOperatorId);
    return app.db.transaction(async (tx) => {
      const doc = await findDocumentRequest(tx, requestId, req.user.id);
      const viewer = await currentEditor(tx, req.user);
      if (!doc || !canView(viewer, doc)) throw documentRequestMissing();
      return publicDocument(doc, true);
    });
  });

  /** multipart: `meta`, optional requestId and expectedOperatorId fields before the file. */
  app.post('/api/dms/documents', uploaders, async (req, reply) => {
    const part = await req.file();
    if (!part) throw new DomainError('FILE_REQUIRED', 400, 'Attach a file');
    const requestId = requestUuid.optional().parse(fieldValue(part.fields, 'requestId'));
    const expectedOperatorId = requestUuid.optional().parse(fieldValue(part.fields, 'expectedOperatorId'));
    assertDocumentOperator(req.user, expectedOperatorId);
    let raw: unknown;
    try {
      raw = JSON.parse(fieldValue(part.fields, 'meta') ?? '{}');
    } catch {
      throw new DomainError('BAD_REQUEST', 400, 'meta must be JSON');
    }
    const parsed = dmsDocumentCreateSchema.parse(raw);
    const meta = { ...parsed, projectId: parsed.projectId?.toLowerCase() ?? null, partyId: parsed.partyId?.toLowerCase() ?? null };
    if (!requestId && req.user.role === 'supervisor') {
      if (meta.category !== 'project' || !meta.projectId || !req.user.projectIds.includes(meta.projectId)) {
        throw new DomainError('PROJECT_FORBIDDEN', 403, 'Site supervisors add documents to their own projects only');
      }
    }
    if (!requestId) await checkLinks(app.db, meta);
    const bytes = await readBytes(app, part);
    const mime = detectFileType(bytes);
    if (!requestId && !mime) throw new DomainError('UNSUPPORTED_FILE', 415, 'Only PDF, JPEG, PNG and WebP files can be stored');
    const filename = cleanFilename(part.filename);
    const request = documentRequestFields(requestId, meta, filename, bytes, mime, req.user.id);
    const created = await app.db.transaction(async (tx) => {
      const previous = requestId ? await findDocumentRequest(tx, requestId, req.user.id) : null;
      const editor = await currentEditor(tx, req.user);
      if (previous) {
        if (!canView(editor, previous)) throw documentRequestMissing();
        if (previous.requestFingerprint !== request.requestFingerprint) {
          throw conflict('DOCUMENT_REQUEST_CHANGED');
        }
        return publicDocument(previous, true);
      }
      if (editor.role === 'supervisor' && (meta.category !== 'project' || !meta.projectId || !editor.projectIds.includes(meta.projectId))) {
        throw new DomainError('PROJECT_FORBIDDEN', 403, 'Site supervisors add documents to their own projects only');
      }
      if (!mime) throw new DomainError('UNSUPPORTED_FILE', 415, 'Only PDF, JPEG, PNG and WebP files can be stored');
      await checkLinks(tx, meta);
      const allowedRoles: Role[] = editor.role === 'supervisor'
        ? meta.allowedRoles.length === 0 ? ['manager', 'accountant', 'supervisor'] : [...new Set<Role>([...meta.allowedRoles, 'supervisor'])]
        : [...new Set(meta.allowedRoles)];
      const storageKey = newStorageKey();
      const [doc] = await tx
        .insert(dmsDocuments)
        .values({
          title: meta.title,
          category: meta.category,
          projectId: meta.projectId ?? null,
          partyId: meta.partyId ?? null,
          folder: meta.folder ?? null,
          description: meta.description ?? null,
          tags: [...new Set(meta.tags)],
          expiryDate: meta.expiryDate ?? null,
          allowedRoles,
          createdBy: req.user.id,
          ...request,
        })
        .returning();
      const [v] = await tx
        .insert(dmsVersions)
        .values({ documentId: doc!.id, version: 1, filename, mime, size: bytes.length, storageKey, uploadedBy: req.user.id })
        .returning();
      await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'dms_documents', entityId: doc!.id, after: { ...publicDocument(doc!), version: v } });
      // Avoid publishing a file if any ordinary database write or audit insert fails.
      await storage.put(storageKey, Readable.from([bytes]));
      return publicDocument(doc!, true);
    });
    return reply.status(201).send(created);
  });

  /** multipart: optional `note` and explicit renewal `expiryDate` fields before the file. */
  app.post('/api/dms/documents/:id/versions', uploaders, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const expectedRevision = req.headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(req.headers['if-match']);
    const doc = await loadDoc(app.db, id);
    if (!canView(req.user, doc)) throw notFound();
    if (!canEdit(req.user, doc)) throw forbidden();
    if (doc.archivedAt) throw new DomainError('ARCHIVED', 409, 'Restore the document before adding a version');
    const part = await req.file();
    if (!part) throw new DomainError('FILE_REQUIRED', 400, 'Attach a file');
    const note = fieldValue(part.fields, 'note')?.trim().slice(0, 300) || null;
    const suppliedExpiry = fieldValue(part.fields, 'expiryDate');
    const expiryDate = suppliedExpiry === undefined ? undefined : dateSchema.parse(suppliedExpiry);
    const { bytes, mime } = await readFile(app, part);
    const v = await app.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(dmsDocuments).where(eq(dmsDocuments.id, id)).for('update');
      const editor = await currentEditor(tx, req.user);
      if (!locked || !canView(editor, locked)) throw notFound();
      if (!canEdit(editor, locked)) throw forbidden();
      if (locked.archivedAt) throw new DomainError('ARCHIVED', 409, 'Restore the document before adding a version');
      assertRevision(locked.updatedAt, expectedRevision);
      const storageKey = newStorageKey();
      const version = locked.currentVersion + 1;
      const [row] = await tx
        .insert(dmsVersions)
        .values({ documentId: id, version, filename: cleanFilename(part.filename), mime, size: bytes.length, storageKey, note, uploadedBy: req.user.id })
        .returning();
      await tx.update(dmsDocuments).set({ currentVersion: version, ...(expiryDate === undefined ? {} : { expiryDate }), updatedAt: nextRevision(dmsDocuments.updatedAt) }).where(eq(dmsDocuments.id, id));
      if (expiryDate !== undefined && expiryDate !== locked.expiryDate) await resolveEscalation(tx, 'dms_document', id, 'Expiry date changed');
      if (locked.sendToSite && locked.category === 'project' && locked.projectId) await notifySite(tx, locked, row!);
      await writeAudit(tx, { ...auditContext(req), action: 'new_version', entity: 'dms_documents', entityId: id,
        ...(expiryDate === undefined ? {} : { before: { currentVersion: locked.currentVersion, expiryDate: locked.expiryDate } }),
        after: expiryDate === undefined ? row : { ...row, expiryDate },
      });
      await storage.put(storageKey, Readable.from([bytes]));
      return row!;
    });
    return reply.status(201).send(v);
  });

  app.patch('/api/dms/documents/:id', signedIn, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = dmsDocumentPatchSchema.parse(req.body);
    const expectedRevision = req.headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(req.headers['if-match']);
    const doc = await loadDoc(app.db, id);
    if (!canView(req.user, doc)) throw notFound();
    if (!canEdit(req.user, doc)) throw forbidden();
    if (patch.allowedRoles && !can(req.user.role, 'dms.manage')) throw forbidden();
    return app.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(dmsDocuments).where(eq(dmsDocuments.id, id)).for('update');
      const editor = await currentEditor(tx, req.user);
      if (!locked || !canView(editor, locked)) throw notFound();
      if (!canEdit(editor, locked)) throw forbidden();
      if (patch.allowedRoles && !can(req.user.role, 'dms.manage')) throw forbidden();
      assertRevision(locked.updatedAt, expectedRevision);
      const { archived, ...rest } = patch;
      // Pass 8, 4.5: only a project document goes to the site, marked by an owner or a manager. The
      // site must be able to open it, so supervisors and managers join its readers.
      if (rest.sendToSite !== undefined) {
        if (editor.role !== 'owner' && editor.role !== 'manager') throw new DomainError('FORBIDDEN', 403, ERROR_MESSAGES.SEND_TO_SITE_BY_MANAGER);
        if (locked.category !== 'project') throw new DomainError('SEND_TO_SITE_PROJECT_ONLY', 422, ERROR_MESSAGES.SEND_TO_SITE_PROJECT_ONLY);
        if (rest.sendToSite) {
          const roles = (rest.allowedRoles ?? locked.allowedRoles) as Role[];
          rest.allowedRoles = roles.length === 0 ? ['manager', 'accountant', 'supervisor'] : [...new Set<Role>([...roles, 'manager', 'supervisor'])];
        }
      }
      const [after] = await tx
        .update(dmsDocuments)
        .set({
          ...rest,
          ...(rest.tags ? { tags: [...new Set(rest.tags)] } : {}),
          ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }),
          updatedAt: nextRevision(dmsDocuments.updatedAt),
        })
        .where(eq(dmsDocuments.id, id))
        .returning();
      if (archived || after!.expiryDate !== locked.expiryDate) await resolveEscalation(tx, 'dms_document', id, archived ? 'Document archived' : 'Expiry date changed');
      await writeAudit(tx, { ...auditContext(req), action: archived === true ? 'archive' : archived === false ? 'restore' : 'update', entity: 'dms_documents', entityId: id, before: publicDocument(locked), after: publicDocument(after!) });
      return publicDocument(after!);
    });
  });

  /** Pass 8, 4.5: "Seen on site" for a version; a second press changes nothing. */
  app.post('/api/dms/versions/:id/seen', signedIn, async (req) => {
    const { id } = idParams.parse(req.params);
    const [v] = await app.db.select({ documentId: dmsVersions.documentId }).from(dmsVersions).where(eq(dmsVersions.id, id));
    if (!v) throw notFound();
    const doc = await loadDoc(app.db, v.documentId);
    if (!canView(req.user, doc)) throw notFound();
    await app.db.insert(dmsAcknowledgements).values({ versionId: id, userId: req.user.id }).onConflictDoNothing();
    const [row] = await app.db.select({ at: dmsAcknowledgements.at }).from(dmsAcknowledgements).where(and(eq(dmsAcknowledgements.versionId, id), eq(dmsAcknowledgements.userId, req.user.id)));
    return { versionId: id, seenAt: row!.at };
  });

  /** Pass 10, 4.8: the project file, every record of a finished house, Filed or Missing (office, and supervisors on their sites). */
  app.get('/api/projects/:id/file', signedIn, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    if (req.user.role === 'supervisor' && !req.user.projectIds.includes(id)) throw new DomainError('PROJECT_FORBIDDEN', 403, 'You do not have access to this project');
    const [p] = await app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
    if (!p) throw new DomainError('NOT_FOUND', 404, 'Project not found');
    return app.db.transaction((tx) => projectFile(tx, id, req.user), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  /** Pass 8, 4.5: documents sent to site whose current version someone on the site has not seen after 24 hours (office). */
  app.get('/api/dms/not-seen', { preHandler: [app.authenticate, requirePermission('reports.view')] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return notSeenOnSite(app.db, new Date(), (d) => canView(req.user, d));
  });

  /**
   * Pass 9, 4.6 (research D2): a version shared on WhatsApp, optionally with a contractor from the
   * site list. The file leaves through the phone's share sheet; this records who shared which
   * version with whom. Supervisors share only documents sent to their site.
   */
  app.post('/api/dms/documents/:id/versions/:n/shared', signedIn, async (req, reply) => {
    const { id, n } = versionParams.parse(req.params);
    const body = sharedBody.parse(req.body ?? {});
    const doc = await loadDoc(app.db, id);
    if (!canView(req.user, doc)) throw notFound();
    if (req.user.role === 'supervisor' && !(doc.sendToSite && doc.projectId)) throw new DomainError('FORBIDDEN', 403, ERROR_MESSAGES.SHARE_SITE_DOCUMENTS_ONLY);
    const [v] = await app.db.select({ id: dmsVersions.id }).from(dmsVersions).where(and(eq(dmsVersions.documentId, id), eq(dmsVersions.version, n)));
    if (!v) throw notFound();
    let contractorName: string | null = null;
    if (body.contractorId) {
      const [p] = await app.db.select({ name: parties.name, type: parties.type, active: parties.active }).from(parties).where(eq(parties.id, body.contractorId));
      if (!p || p.type !== 'contractor' || !p.active) throw new DomainError('NOT_A_CONTRACTOR', 422, ERROR_MESSAGES.NOT_A_CONTRACTOR);
      contractorName = p.name;
    }
    await writeAudit(app.db, { ...auditContext(req), action: 'share', entity: 'dms_documents', entityId: id, after: { version: n, contractorId: body.contractorId ?? null, contractorName } });
    return reply.code(201).send({ ok: true });
  });

  app.get('/api/dms/versions/:id/file', signedIn, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const [v] = await app.db.select().from(dmsVersions).where(eq(dmsVersions.id, id));
    if (!v) throw notFound();
    const doc = await loadDoc(app.db, v.documentId);
    if (!canView(req.user, doc)) throw notFound();
    const fallback = v.filename.replace(/[^\x20-\x7e]/g, '_').replace(/[\\"]/g, '_');
    return reply
      .header('content-type', v.mime)
      .header('content-length', v.size)
      .header('content-disposition', `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(v.filename)}`)
      .header('x-content-type-options', 'nosniff')
      .send(await storage.get(v.storageKey));
  });
}

// --- Pass 8, 4.5: new versions reach the site ---------------------------------------------------

const DAY_MS = 86_400_000;

/**
 * A new version of a document marked "send to site": one notification to each active supervisor
 * of the project and each manager who can open the document, once per version.
 */
async function notifySite(tx: DbOrTx, doc: Doc, version: typeof dmsVersions.$inferSelect): Promise<number> {
  const viewers = new Set(await documentViewers(tx, doc.id));
  const site = (await activeUsersWithRoles(tx, ['supervisor', 'manager'], doc.projectId)).filter((u) => viewers.has(u));
  return notify(tx, site, {
    kind: 'document',
    severity: 'warning',
    title: `New version ${version.version} of ${doc.title}`,
    body: version.note ? `What changed: ${version.note}. Use this one on site and press Seen on site.` : 'Use this one on site and press Seen on site.',
    link: `/documents?doc=${doc.id}`,
    entityType: 'dms_document',
    entityId: doc.id,
    dedupeKey: `dms-ver:${version.id}`,
  });
}

/** Active supervisors assigned to the project who can open the document (the people asked to press Seen). */
async function siteSupervisors(db: DbOrTx, doc: Pick<Doc, 'id' | 'projectId'>) {
  if (!doc.projectId) return [];
  const viewers = await documentViewers(db, doc.id, 'supervisor');
  if (!viewers.length) return [];
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .innerJoin(userProjects, and(eq(userProjects.userId, users.id), eq(userProjects.projectId, doc.projectId)))
    .where(inArray(users.id, viewers))
    .orderBy(asc(users.name));
}

/**
 * Who has seen the current version (name and time), and, for a document sent to site whose
 * current version is more than 24 hours old, the site supervisors who have not.
 */
async function siteAcknowledgements(db: DbOrTx, doc: Pick<Doc, 'id' | 'projectId' | 'sendToSite'>, current?: { id: string; at: Date }, now = new Date()) {
  if (!current) return { seenBy: [], notSeenSince24h: [], seenIds: new Set<string>() };
  const seen = await db
    .select({ userId: dmsAcknowledgements.userId, name: users.name, at: dmsAcknowledgements.at })
    .from(dmsAcknowledgements)
    .innerJoin(users, eq(users.id, dmsAcknowledgements.userId))
    .where(eq(dmsAcknowledgements.versionId, current.id))
    .orderBy(asc(dmsAcknowledgements.at));
  const late = doc.sendToSite && now.getTime() - current.at.getTime() > DAY_MS;
  const seenIds = new Set(seen.map((s) => s.userId));
  const notSeen = late ? (await siteSupervisors(db, doc)).filter((u) => !seenIds.has(u.id)).map((u) => u.name) : [];
  return { seenBy: seen.map(({ name, at }) => ({ name, at })), notSeenSince24h: notSeen, seenIds };
}

/** Documents sent to site whose current version is over 24 hours old and not yet seen by everyone on the site. */
export async function notSeenOnSite(db: DbOrTx, now: Date, visibleTo: (d: Doc) => boolean) {
  const docs = await db
    .select()
    .from(dmsDocuments)
    .where(and(eq(dmsDocuments.sendToSite, true), isNull(dmsDocuments.archivedAt)))
    .orderBy(asc(dmsDocuments.title));
  const out: Array<{ documentId: string; title: string; projectId: string | null; projectCode: string | null; version: number; versionAt: Date; notSeen: string[] }> = [];
  for (const d of docs.filter(visibleTo)) {
    const [current] = await db.select().from(dmsVersions).where(and(eq(dmsVersions.documentId, d.id), eq(dmsVersions.version, d.currentVersion)));
    if (!current) continue;
    const { notSeenSince24h } = await siteAcknowledgements(db, d, current, now);
    if (!notSeenSince24h.length) continue;
    const [p] = d.projectId ? await db.select({ code: projects.code }).from(projects).where(eq(projects.id, d.projectId)) : [];
    out.push({ documentId: d.id, title: d.title, projectId: d.projectId, projectCode: p?.code ?? null, version: current.version, versionAt: current.at, notSeen: notSeenSince24h });
  }
  return out;
}

// --- expiry reminders and escalation ------------------------------------------------------------

/**
 * Reminds each viewer of a document 30 and 7 days before it expires and on the day it expires
 * (once per threshold and expiry date, so a renewed document starts again).
 */
export async function sendExpiryAlerts(db: Db, now = new Date()): Promise<number> {
  const today = todayIst(now);
  const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + DMS_EXPIRY_ALERT_DAYS[0] * 86_400_000).toISOString().slice(0, 10);
  // Retain a consistent date and audience until the matching reminders have been logged.
  return db.transaction(async (tx) => {
    const docs = await tx
      .select()
      .from(dmsDocuments)
      .where(and(isNull(dmsDocuments.archivedAt), isNotNull(dmsDocuments.expiryDate), lte(dmsDocuments.expiryDate, horizon)))
      .orderBy(asc(dmsDocuments.id)).for('share');
    let sent = 0;
    for (const d of docs) {
      const days = daysToExpiry(d.expiryDate!, today);
      const threshold = [...DMS_EXPIRY_ALERT_DAYS].reverse().find((t) => days <= t);
      if (threshold === undefined) continue;
      const viewers = await documentViewers(tx, d.id);
      sent += await notify(tx, viewers, {
        kind: 'document_expiry',
        severity: days < 0 ? 'critical' : days <= 7 ? 'warning' : 'info',
        title: days < 0 ? `${d.title} expired ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? `${d.title} expires today` : `${d.title} expires in ${days} days`,
        body: `Expires ${dateText(d.expiryDate)}. Upload the renewed document as a new version.`,
        link: `/documents?doc=${d.id}`,
        entityType: 'dms_document',
        entityId: d.id,
        dedupeKey: `dms-exp:${d.id}:${d.expiryDate}:${threshold}`,
      });
    }
    return sent;
  });
}

registerEvaluatorStep('dms-expiry', sendExpiryAlerts);

registerEscalationSource('document_expiry', {
  label: 'Document expiring or expired',
  async list(db, rule, now) {
    const today = todayIst(now);
    const rows = await db
      .select({ id: dmsDocuments.id, title: dmsDocuments.title, expiryDate: dmsDocuments.expiryDate, projectId: dmsDocuments.projectId, category: dmsDocuments.category })
      .from(dmsDocuments)
      .where(and(isNull(dmsDocuments.archivedAt), isNotNull(dmsDocuments.expiryDate), lt(dmsDocuments.expiryDate, today), rule.condition ? eq(dmsDocuments.category, rule.condition) : undefined))
      .orderBy(asc(dmsDocuments.id)).for('share');
    return rows.map((r) => ({
      entityType: 'dms_document',
      entityId: r.id,
      title: `${r.title} expired on ${dateText(r.expiryDate)}`,
      link: `/documents?doc=${r.id}`,
      projectId: r.projectId,
      since: new Date(Date.parse(`${r.expiryDate}T00:00:00+05:30`) + 86_400_000),
    }));
  },
});

