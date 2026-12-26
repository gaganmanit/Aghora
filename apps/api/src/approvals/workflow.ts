import type { FastifyInstance } from 'fastify';
import { and, asc, eq, getTableName, inArray, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  checkDocTransition,
  DOC_TYPES,
  pendingAction,
  type Action,
  type DocStatus,
  type DocType,
  type Role,
  type TransitionContext,
} from '@aghora/shared';
import { reverseEntry, type Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { requireRole, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { approvalActions } from '../db/schema/documents.js';
import { attachments } from '../db/schema/files.js';
import { users } from '../db/schema/identity.js';
import { settings } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { nextRevision } from '../db/revision.js';

/** The workflow columns every registered document table has. */
export type WorkflowTable = PgTable & {
  id: PgColumn;
  status: PgColumn;
  docNo: PgColumn;
  /** Absent on documents that never post to the ledger (indents, purchase orders). */
  journalEntryId?: PgColumn;
  updatedAt: PgColumn;
};

/** What approval produced: the document number, and the journal entry if one was posted. */
export interface ApprovedAs {
  entryNo: string;
  entryId: string | null;
}

/** What the workflow reads from a document; doc types may return more. */
export interface WorkflowDoc {
  id: string;
  status: DocStatus;
  date: string;
  projectId: string | null;
  createdBy: string;
  journalEntryId: string | null;
  /** The document total, for rules that depend on it (purchase order approval limit). */
  amountPaise?: number;
  /** Extra facts a type's rules judge by (e.g. a quotation's discount and the managers' limit). */
  rules?: Partial<TransitionContext>;
}

/** What a read-access rule may look at: a loaded document or an inbox summary. */
export type ReadableDoc = Pick<WorkflowDoc, 'id' | 'status' | 'projectId' | 'createdBy'>;

/** One document as the approval inbox lists it. `narration` carries the narration or party name. */
export interface DocSummary {
  id: string;
  status: DocStatus;
  date: string;
  amountPaise: number;
  narration: string;
  projectId: string | null;
  createdBy: string;
  createdAt: Date;
  /** Extra facts for the type's rules (as on WorkflowDoc). */
  rules?: Partial<TransitionContext>;
  /** The pending step is the owner's whoever made it (e.g. a quotation over the managers' discount limit). */
  ownerStep?: boolean;
}

export interface DocTypeDef<D extends WorkflowDoc = WorkflowDoc> {
  table: WorkflowTable;
  /**
   * Whether the document posts a journal entry (on approval, or a GRN on submit). Review I-3: the
   * month lock counts every open document of a type that posts, read from here, so each new type
   * must say. `analytics/monthLockCoverage.test.ts` checks it against what `post` does.
   */
  postsToLedger: boolean;
  /**
   * Documents whose screens send their saved version (updatedAt) back: every workflow step
   * moves it forward with the shared nextRevision, so an older screen is refused.
   */
  versioned?: boolean;
  /** The document, without locking (reads, access checks). */
  load(db: DbOrTx, id: string): Promise<D | null>;
  /** The document with its row locked FOR UPDATE until the transaction ends. */
  loadForUpdate(tx: Tx, id: string): Promise<D | null>;
  /** Posts the approved document to the ledger; the entry number becomes its doc_no. */
  post(tx: Tx, doc: D, actor: Actor): Promise<ApprovedAs>;
  /** Extra checks before approve, with the approver's comment (e.g. a 3-way mismatch needs one). */
  beforeApprove?(tx: Tx, doc: D, comment: string | null, actor: Actor): Promise<void>;
  /**
   * Undoes an approved document on cancel, instead of reversing its journal entry (documents
   * that never posted one, e.g. a purchase order). Throw a DomainError to refuse. `date` is
   * the cancel date asked for (default today, IST).
   */
  cancel?(tx: Tx, doc: D, actor: Actor, reason: string, date: string): Promise<void>;
  /** Extra checks before a posted document is cancelled; throw a DomainError to refuse. */
  beforeCancel?(tx: Tx, doc: D, actor: Actor): Promise<void>;
  /** Extra checks before submit (shape, required attachments); throw a DomainError to refuse. */
  beforeSubmit?(tx: Tx, doc: D): Promise<void>;
  /**
   * Runs once the document is cancelled: a posted one reversed (cancel) or a draft
   * discarded (discard). E.g. a wage sheet releases the attendance it held. `actor` is who cancelled
   * or discarded it.
   */
  onCancelled?(tx: Tx, doc: D, actor: Actor): Promise<void>;
  /** Whether the user may see the document and its attachments (supervisors are also held to their projects). */
  canRead(user: AuthUser, doc: ReadableDoc): boolean;
  /** Documents in any of `statuses`, for the approval inbox. */
  listByStatus(db: DbOrTx, statuses: DocStatus[]): Promise<DocSummary[]>;
}

const registry = new Map<DocType, DocTypeDef>();

/** Registers (or replaces) the workflow hooks of a document type. */
export function registerDocType<D extends WorkflowDoc>(type: DocType, def: DocTypeDef<D>): void {
  registry.set(type, def as unknown as DocTypeDef);
}

/** The hooks of a registered document type; an unregistered type is a programming error. */
export function getDocType(type: DocType): DocTypeDef {
  const def = registry.get(type);
  if (!def) throw new Error(`Document type not registered: ${type}`);
  return def;
}

export function isRegisteredDocType(type: string): type is DocType {
  return (DOC_TYPES as readonly string[]).includes(type) && registry.has(type as DocType);
}

/**
 * Whether the user may read the document: the type's own rule, and supervisors only for
 * documents on their assigned projects.
 */
export function mayRead<D extends WorkflowDoc>(def: DocTypeDef<D>, user: AuthUser, doc: ReadableDoc): boolean {
  const onTheirProject = doc.projectId !== null && user.projectIds.includes(doc.projectId);
  return def.canRead(user, doc) && (user.role !== 'supervisor' || onTheirProject);
}

/** 403 unless the user may read the document (see `mayRead`). */
export function assertCanRead<D extends WorkflowDoc>(def: DocTypeDef<D>, user: AuthUser, doc: ReadableDoc): void {
  if (!mayRead(def, user, doc)) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
}

/** A document's attachments (without storage keys), oldest first. */
export async function attachmentsOf(db: DbOrTx, type: DocType, docId: string) {
  return db
    .select({
      id: attachments.id,
      filename: attachments.filename,
      mime: attachments.mime,
      size: attachments.size,
      uploadedBy: attachments.uploadedBy,
      at: attachments.at,
    })
    .from(attachments)
    .where(and(eq(attachments.docType, type), eq(attachments.docId, docId)))
    .orderBy(asc(attachments.at));
}

/** Whether a document has at least one attachment. */
export async function hasAttachment(db: DbOrTx, type: DocType, docId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(eq(attachments.docType, type), eq(attachments.docId, docId)))
    .limit(1);
  return row !== undefined;
}

/** A document's workflow steps, oldest first. */
export async function historyOf(db: DbOrTx, type: DocType, docId: string) {
  return db
    .select({
      action: approvalActions.action,
      fromStatus: approvalActions.fromStatus,
      toStatus: approvalActions.toStatus,
      actorId: approvalActions.actorId,
      comment: approvalActions.comment,
      at: approvalActions.at,
    })
    .from(approvalActions)
    .where(and(eq(approvalActions.docType, type), eq(approvalActions.docId, docId)))
    .orderBy(asc(approvalActions.at));
}

type HistoryRow = Awaited<ReturnType<typeof historyOf>>[number];

/** A document detail `withPeople` can name the people of. */
export type DocWithHistory = { createdBy: string; history: HistoryRow[] };

/**
 * A document detail with the people named, for office roles only (never supervisors): the
 * creator's name and role, and each history step's actor name and role.
 */
export async function withPeople<T extends DocWithHistory>(db: DbOrTx, doc: T) {
  const ids = [...new Set([doc.createdBy, ...doc.history.map((h) => h.actorId)])];
  const byId = new Map(
    (await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(inArray(users.id, ids))).map(
      (u) => [u.id, u],
    ),
  );
  const creator = byId.get(doc.createdBy);
  return {
    ...doc,
    createdByName: creator?.name ?? null,
    createdByRole: creator?.role ?? null,
    history: doc.history.map((h) => ({ ...h, actorName: byId.get(h.actorId)?.name ?? null, actorRole: byId.get(h.actorId)?.role ?? null })),
  };
}

export const docNotFound = () => new DomainError('DOC_NOT_FOUND', 404, 'Document not found');

/** Today's date in India (IST, UTC+5:30) as YYYY-MM-DD. */
export function todayIst(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

async function roleOf(db: DbOrTx, userId: string): Promise<Role> {
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  if (!row) throw new Error(`User not found: ${userId}`);
  return row.role;
}

export interface TransitionOptions {
  /** Cancel only: date of the reversal entry (default today in IST). */
  date?: string;
  /** IP and device for the audit row. */
  audit?: Pick<AuditEvent, 'ip' | 'device'>;
}

export interface TransitionResult {
  docId: string;
  from: DocStatus;
  to: DocStatus;
  /** Set by approve (the posted entry) and cancel (the reversal entry). */
  entryId?: string;
  docNo?: string;
}

/**
 * Takes one workflow step on a document, in the caller's transaction (READ COMMITTED).
 * Locks the document row first, checks the step against the maker-checker rules
 * (`checkTransition`), then: submit runs the type's `beforeSubmit`; approve runs its
 * `post` and stores the entry as `doc_no` / `journal_entry_id`; cancel reverses the
 * posted entry; discard drops a draft (status cancelled, nothing posted). After cancel
 * and discard the type's `onCancelled` runs. Every step writes an approval_actions row
 * and an audit row. Any error leaves the caller to roll back, so a failed posting never
 * leaves an approval behind.
 * reject needs a comment (COMMENT_REQUIRED); cancel needs one as the reversal reason.
 */
export async function transition(
  tx: Tx,
  type: DocType,
  id: string,
  action: Action,
  actor: Actor,
  comment?: string,
  options: TransitionOptions = {},
): Promise<TransitionResult> {
  const def = getDocType(type);
  const doc = await def.loadForUpdate(tx, id);
  if (!doc) throw docNotFound();

  const check = checkDocTransition(type, actor.role, action, {
    status: doc.status,
    isCreator: doc.createdBy === actor.id,
    creatorRole: await roleOf(tx, doc.createdBy),
    ownerSelfApprove: (await getSetting<boolean>(tx, 'approval.owner_self_approve')) === true,
    ...(await amountRules(tx, doc)),
    ...doc.rules,
  });
  if (!check.ok) {
    const messages = {
      INVALID_TRANSITION: `Cannot ${action} a ${doc.status} document`,
      FORBIDDEN: 'You do not have permission to do this',
      SELF_VERIFY: 'You cannot verify a document you created',
      SELF_APPROVE: 'You cannot approve a document you created',
      OWNER_APPROVAL_REQUIRED: "This needs the owner's approval",
    };
    throw new DomainError(check.code, check.status, check.message ?? messages[check.code]);
  }

  const note = comment?.trim() || null;
  const result: TransitionResult = { docId: doc.id, from: doc.status, to: check.to };
  const set: Record<string, unknown> = { status: check.to, updatedAt: def.versioned ? nextRevision(def.table.updatedAt) : new Date() };

  switch (action) {
    case 'submit':
      await def.beforeSubmit?.(tx, doc);
      break;
    case 'reject':
      if (!note) throw new DomainError('COMMENT_REQUIRED', 422, 'Say why the document is rejected');
      break;
    case 'approve': {
      await def.beforeApprove?.(tx, doc, note, actor);
      const posted = await def.post(tx, doc, actor);
      Object.assign(set, { docNo: posted.entryNo }, posted.entryId ? { journalEntryId: posted.entryId } : {});
      Object.assign(result, { entryId: posted.entryId, docNo: posted.entryNo });
      break;
    }
    case 'cancel': {
      await def.beforeCancel?.(tx, doc, actor);
      if (def.cancel) {
        if (!note) throw new DomainError('REASON_REQUIRED', 422, 'Give a reason for cancelling');
        await def.cancel(tx, doc, actor, note, options.date ?? todayIst());
        break;
      }
      if (!doc.journalEntryId) throw new Error(`Posted ${type} ${doc.id} has no journal entry`);
      const reversal = await reverseEntry(
        tx,
        doc.journalEntryId,
        { date: options.date ?? todayIst(), reason: note ?? '' },
        actor,
      );
      Object.assign(result, { entryId: reversal.entryId, docNo: reversal.entryNo });
      break;
    }
    case 'verify':
    case 'discard':
      break;
  }

  await tx
    .update(def.table)
    .set(set as never)
    .where(eq(def.table.id, doc.id));
  if (check.to === 'cancelled') await def.onCancelled?.(tx, doc, actor);
  await tx.insert(approvalActions).values({
    docType: type,
    docId: doc.id,
    action,
    fromStatus: doc.status,
    toStatus: check.to,
    actorId: actor.id,
    comment: note,
  });
  await writeAudit(tx, {
    actor,
    ...options.audit,
    action,
    entity: getTableName(def.table),
    entityId: doc.id,
    before: { status: doc.status },
    after: { status: check.to, comment: note, entryId: result.entryId ?? null, docNo: result.docNo ?? null },
  });
  for (const listener of transitionListeners) {
    await listener(tx, { type, doc, action, from: doc.status, to: check.to, actor, comment: note, docNo: result.docNo ?? null });
  }
  return result;
}

/** What a transition listener hears once a workflow step is written (inside the transaction). */
export interface TransitionEvent {
  type: DocType;
  doc: WorkflowDoc;
  action: Action;
  from: DocStatus;
  to: DocStatus;
  actor: Actor;
  comment: string | null;
  docNo: string | null;
}

export type TransitionListener = (tx: Tx, event: TransitionEvent) => Promise<void>;

const transitionListeners: TransitionListener[] = [];

/**
 * Runs `listener` after every workflow step, in the step's transaction (so a failing listener
 * rolls the step back). Used by notifications; other modules may listen too.
 */
export function onTransition(listener: TransitionListener): void {
  if (!transitionListeners.includes(listener)) transitionListeners.push(listener);
}

export interface InboxItem extends DocSummary {
  docType: DocType;
  /** A change waiting on an issued document (a purchase order change), not a workflow step. */
  pendingChange?: boolean;
  /** For a pending change: what it adds to (or, negative, takes off) the document's amount. `amountPaise` is the total after it. */
  changePaise?: number;
}

/** Waiting items that are not workflow steps (e.g. a change to an issued order), per user. */
export type InboxSource = (db: DbOrTx, user: AuthUser) => Promise<InboxItem[]>;
const inboxSources: InboxSource[] = [];

/** Adds `source`'s items to every approver's inbox; the source decides who may act. */
export function registerInboxSource(source: InboxSource): void {
  if (!inboxSources.includes(source)) inboxSources.push(source);
}

/** Setting `po.owner_approval_threshold_paise`, with the document total, for the amount-based rules. */
async function amountRules(
  db: DbOrTx,
  doc: { amountPaise?: number },
): Promise<Pick<TransitionContext, 'amountPaise' | 'ownerApprovalThresholdPaise'>> {
  if (doc.amountPaise === undefined) return {};
  return { amountPaise: doc.amountPaise, ownerApprovalThresholdPaise: await approvalThreshold(db) };
}

async function approvalThreshold(db: DbOrTx): Promise<number | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, 'po.owner_approval_threshold_paise'));
  return typeof row?.value === 'number' ? row.value : null;
}

/**
 * Documents of every registered type that wait for this user's action (the step each type
 * needs next, `pendingAction`): for a manager, submitted documents they did not create and
 * verified purchase orders within their approval limit; for the owner, verified documents plus
 * submitted documents created by a manager. While no active manager exists, nobody else
 * can verify, so the owner also gets every other submitted document they may verify.
 * Each is also checked against the
 * workflow rules (e.g. the owner's own documents need owner self-approval) and the
 * type's read rule (`mayRead`), so the inbox never lists a document the user cannot open.
 * Registered inbox sources add the changes waiting on issued documents (`pendingChange`).
 */
export async function inboxFor(db: DbOrTx, user: AuthUser): Promise<InboxItem[]> {
  // Managers also approve some verified documents (purchase orders within the limit). Pass 9, 3.7:
  // every office role is asked, and the rules below keep what this user may act on; for the
  // accountant that is checked site cash today. Supervisors approve nothing.
  const statuses: DocStatus[] = user.role === 'supervisor' ? [] : ['submitted', 'verified'];
  if (statuses.length === 0) return [];

  const candidates: InboxItem[] = [];
  for (const [docType, def] of registry) {
    for (const doc of await def.listByStatus(db, statuses)) {
      if (mayRead(def, user, doc)) candidates.push({ docType, ...doc });
    }
  }
  const creatorIds = [...new Set(candidates.map((d) => d.createdBy))];
  const roleById = new Map(
    creatorIds.length === 0
      ? []
      : (await db.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, creatorIds))).map(
          (u) => [u.id, u.role],
        ),
  );
  const ownerSelfApprove = (await getSetting<boolean>(db, 'approval.owner_self_approve')) === true;
  const ownerVerifiesAll = user.role === 'owner' && !(await hasActiveManager(db));
  const threshold = await approvalThreshold(db);

  const extra: InboxItem[] = [];
  for (const source of inboxSources) extra.push(...(await source(db, user)));
  return candidates
    .filter((d) => {
      const creatorRole = roleById.get(d.createdBy)!;
      const isCreator = d.createdBy === user.id;
      if (user.role === 'manager' && isCreator) return false;
      if (user.role === 'owner' && d.status === 'submitted' && creatorRole !== 'manager' && !ownerVerifiesAll && !d.ownerStep) {
        return false;
      }
      const action = pendingAction(d.docType, d.status);
      if (!action) return false;
      return checkDocTransition(d.docType, user.role, action, {
        status: d.status,
        isCreator,
        creatorRole,
        ownerSelfApprove,
        amountPaise: d.amountPaise,
        ownerApprovalThresholdPaise: threshold,
        ...d.rules,
      }).ok;
    })
    .concat(extra)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.getTime() - b.createdAt.getTime());
}

/** Whether any active user holds the manager role (the usual verifier). */
async function hasActiveManager(db: DbOrTx): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'manager'), eq(users.active, true)))
    .limit(1);
  return rows.length > 0;
}

export async function approvalRoutes(app: FastifyInstance): Promise<void> {
  /** Documents of all types awaiting the caller's action, oldest first. */
  app.get(
    '/api/approvals/inbox',
    { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] },
    async (req) => {
      const items = await inboxFor(app.db, req.user);
      return items.map((d) => ({
        docType: d.docType,
        id: d.id,
        status: d.status,
        date: d.date,
        amountPaise: d.amountPaise,
        narration: d.narration,
        projectId: d.projectId,
        createdBy: d.createdBy,
        createdAt: d.createdAt,
        ...(d.pendingChange ? { pendingChange: true, changePaise: d.changePaise ?? 0 } : {}),
      }));
    },
  );
}
