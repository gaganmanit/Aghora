import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  aggregateQtyToMilli,
  DOC_STATUSES,
  fyOf,
  INDENT_PREFIX,
  indentCreateSchema,
  indentPatchSchema,
  qtyToMilli,
  type DocStatus,
  type IndentCreate,
  type IndentPatch,
} from '@aghora/shared';
import { nextNumber } from '../accounting/numbering.js';
import type { Actor } from '../accounting/posting.js';
import {
  assertCanRead,
  docNotFound,
  getDocType,
  historyOf,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { indentLines, indents, items, purchaseOrderLines, purchaseOrders } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, sumQty, type AuditInfo } from './common.js';
import { orderedByIndentLine } from './indentAllocation.js';
import { assertIndentOperator, currentIndentOperator, findIndentRequest, indentRequestFields, indentRequestMissing, visibleIndentProject } from './indentRequest.js';

const DOC_TYPE = 'indent';
const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().max(500).optional() }).strict();
const requestUuid = z.string().uuid().transform(value => value.toLowerCase());
const creationSchema = indentCreateSchema.extend({ requestId: requestUuid.optional(), expectedOperatorId: requestUuid.optional() }).strict().superRefine((body, ctx) => {
  if ((body.requestId === undefined) !== (body.expectedOperatorId === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['requestId'], message: 'Give requestId and expectedOperatorId together.' });
  }
});
const requestParams = z.object({ requestId: requestUuid }).strict();
const requestQuery = z.object({ expectedOperatorId: requestUuid }).strict();
const revisionHeader = z.string()
  .regex(/^"[^"]+"$/, 'Use a double-quoted indent revision.')
  .transform(value => value.slice(1, -1))
  .pipe(z.string().datetime());
const nextIndentRevision = () => sql`greatest(clock_timestamp(), ${indents.updatedAt} + interval '1 millisecond')`;
function assertRevision(current: Date, header: string | undefined) {
  if (header === undefined || Date.parse(revisionHeader.parse(header)) !== current.getTime()) {
    throw new DomainError('INDENT_CHANGED', 409, 'Review the saved indent before continuing. Keep a copy of your entries if you need to reload.');
  }
}
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });

/** How much of an approved indent is on purchase orders. */
export type IndentOrderStatus = 'none' | 'partial' | 'ordered';

async function checkIndent(db: DbOrTx, input: IndentCreate, user: AuthUser, keepItems: string[] = []): Promise<void> {
  assertProjectAccess(user, input.projectId);
  const [project] = await db.select({ status: projects.status }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  await loadItems(db, input.lines.map((l) => l.itemId), { allowInactive: keepItems });
  const seen = new Set<string>();
  for (const l of input.lines) {
    if (seen.has(l.itemId)) throw new DomainError('DUPLICATE_ITEM', 422, 'Each item can appear once; add the quantities together');
    seen.add(l.itemId);
  }
}

async function writeLines(tx: Tx, indentId: string, input: IndentCreate): Promise<void> {
  await tx.delete(indentLines).where(eq(indentLines.indentId, indentId));
  await tx.insert(indentLines).values(input.lines.map((l, i) => ({ indentId, lineNo: i + 1, itemId: l.itemId, qty: l.qty, note: l.note ?? null })));
}

function orderStatus(lines: Array<{ qty: string; orderedQty: string }>): IndentOrderStatus {
  const ordered = lines.filter((l) => aggregateQtyToMilli(l.orderedQty) > 0n);
  if (ordered.length === 0) return 'none';
  return lines.every((l) => aggregateQtyToMilli(l.orderedQty) >= qtyToMilli(l.qty)) ? 'ordered' : 'partial';
}

const headerColumns = {
  id: indents.id,
  docNo: indents.docNo,
  projectId: indents.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  requiredBy: indents.requiredBy,
  note: indents.note,
  status: indents.status,
  createdBy: indents.createdBy,
  createdAt: indents.createdAt,
  updatedAt: indents.updatedAt,
};

/** An indent with its lines (and how much of each is ordered), linked orders and history. */
export async function getIndent(db: DbOrTx, id: string) {
  const [h] = await db.select(headerColumns).from(indents).innerJoin(projects, eq(projects.id, indents.projectId)).where(eq(indents.id, id));
  if (!h) throw docNotFound();
  const lines = await db
    .select({
      id: indentLines.id,
      lineNo: indentLines.lineNo,
      itemId: indentLines.itemId,
      itemCode: items.code,
      itemName: items.name,
      uom: items.uom,
      qty: indentLines.qty,
      note: indentLines.note,
    })
    .from(indentLines)
    .innerJoin(items, eq(items.id, indentLines.itemId))
    .where(eq(indentLines.indentId, id))
    .orderBy(asc(indentLines.lineNo));
  const ordered = await orderedByIndentLine(db, lines.map((l) => l.id));
  const shaped = lines.map((l) => ({ ...l, qty: qtyOut(l.qty)!, orderedQty: ordered.get(l.id) ?? '0.000' }));
  const orders = lines.length
    ? await db
        .selectDistinct({ id: purchaseOrders.id, docNo: purchaseOrders.docNo, status: purchaseOrders.status, receiptStatus: purchaseOrders.receiptStatus, poDate: purchaseOrders.poDate })
        .from(purchaseOrders)
        .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.poId, purchaseOrders.id))
        .where(inArray(purchaseOrderLines.indentLineId, lines.map((l) => l.id)))
    : [];
  return { ...h, lines: shaped, orderStatus: orderStatus(shaped), orders, history: await historyOf(db, DOC_TYPE, id) };
}
export type IndentDetail = Awaited<ReturnType<typeof getIndent>>;

/** Indents, newest first; `projectIds` limits them to those projects. */
export async function listIndents(db: DbOrTx, f: { status?: DocStatus; projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(indents.status, f.status) : undefined,
    f.projectId ? eq(indents.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(indents.projectId, f.projectIds) : undefined,
  ];
  const rows = await db
    .select({
      ...headerColumns,
      lineCount: sql<number>`(select count(*)::int from ${indentLines} where ${indentLines.indentId} = ${indents.id})`,
      itemsSummary: sql<string>`(select string_agg(i.name, ', ' order by l.line_no) from ${indentLines} l join ${items} i on i.id = l.item_id where l.indent_id = ${indents.id})`,
    })
    .from(indents)
    .innerJoin(projects, eq(projects.id, indents.projectId))
    .where(and(...conds))
    .orderBy(desc(indents.createdAt));
  if (rows.length === 0) return [];
  // Order status of approved indents, from their lines.
  const lines = await db
    .select({ id: indentLines.id, indentId: indentLines.indentId, qty: indentLines.qty })
    .from(indentLines)
    .where(inArray(indentLines.indentId, rows.filter((r) => r.status === 'posted').map((r) => r.id).concat('00000000-0000-0000-0000-000000000000')));
  const ordered = await orderedByIndentLine(db, lines.map((l) => l.id));
  return rows.map((r) => {
    const own = lines.filter((l) => l.indentId === r.id).map((l) => ({ qty: qtyOut(l.qty)!, orderedQty: ordered.get(l.id) ?? '0.000' }));
    return { ...r, orderStatus: r.status === 'posted' ? orderStatus(own) : ('none' as IndentOrderStatus) };
  });
}

export async function createIndent(tx: Tx, input: IndentCreate, user: AuthUser, audit: AuditInfo = {}, request?: ReturnType<typeof indentRequestFields>) {
  await checkIndent(tx, input, user);
  const [row] = await tx
    .insert(indents)
    .values({ projectId: input.projectId, requiredBy: input.requiredBy, note: input.note ?? null, createdBy: user.id, ...request })
    .returning({ id: indents.id });
  await writeLines(tx, row!.id, input);
  const after = await getIndent(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'indents', entityId: row!.id, after });
  return after;
}

/** Edits a draft indent (its creator only); `lines` replaces all lines. */
export async function updateIndent(tx: Tx, id: string, patch: IndentPatch, user: AuthUser, revision: string | undefined, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(indents).where(eq(indents.id, id)).for('update');
  if (!locked) throw docNotFound();
  assertProjectAccess(user, locked.projectId);
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} indent cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft indent');
  assertRevision(locked.updatedAt, revision);
  const before = await getIndent(tx, id);
  const merged = indentCreateSchema.parse({
    projectId: before.projectId,
    requiredBy: before.requiredBy,
    note: before.note,
    lines: before.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, note: l.note })),
    ...patch,
  });
  await checkIndent(tx, merged, user, before.lines.map((l) => l.itemId));
  await tx.update(indents).set({ projectId: merged.projectId, requiredBy: merged.requiredBy, note: merged.note ?? null, updatedAt: nextIndentRevision() }).where(eq(indents.id, id));
  await writeLines(tx, id, merged);
  const after = await getIndent(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'indents', entityId: id, before, after });
  return after;
}

type IndentDoc = WorkflowDoc & { docNo: string | null };

const docColumns = {
  id: indents.id,
  status: indents.status,
  date: indents.requiredBy,
  projectId: indents.projectId,
  createdBy: indents.createdBy,
  docNo: indents.docNo,
};

registerDocType<IndentDoc>(DOC_TYPE, {
  table: indents as never,
  nextRevision: nextIndentRevision,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(indents).where(eq(indents.id, id));
    return r ? { ...r, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(indents).where(eq(indents.id, id)).for('update');
    return r ? { ...r, journalEntryId: null } : null;
  },
  // Numbered on its first submit: drafts that are never sent take no number.
  async beforeSubmit(tx, doc) {
    const items_ = await tx.select({ id: indentLines.id }).from(indentLines).where(eq(indentLines.indentId, doc.id)).limit(1);
    if (items_.length === 0) throw new DomainError('NO_LINES', 422, 'Add at least one item');
    if (!doc.docNo) {
      const docNo = await nextNumber(tx, INDENT_PREFIX, fyOf(todayIst()));
      await tx.update(indents).set({ docNo }).where(eq(indents.id, doc.id));
      doc.docNo = docNo;
    }
  },
  async post(_tx, doc) {
    return { entryNo: doc.docNo!, entryId: null };
  },
  async cancel(tx, doc) {
    const lineIds = (await tx.select({ id: indentLines.id }).from(indentLines).where(eq(indentLines.indentId, doc.id))).map((l) => l.id);
    const ordered = await orderedByIndentLine(tx, lineIds);
    if (ordered.size > 0) throw new DomainError('INDENT_HAS_ORDERS', 409, 'Purchase orders were raised from this indent; cancel them first');
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: indents.id,
        status: indents.status,
        date: indents.requiredBy,
        amountPaise: sql<number>`0`.mapWith(Number),
        narration: sql<string>`'Indent ' || coalesce(${indents.docNo}, '') || ' for ' || ${projects.code}`,
        projectId: indents.projectId,
        createdBy: indents.createdBy,
        createdAt: indents.createdAt,
      })
      .from(indents)
      .innerJoin(projects, eq(projects.id, indents.projectId))
      .where(inArray(indents.status, statuses));
  },
});

/** Indents: supervisors (their projects), managers and the owner raise them; the workflow approves. */
export async function indentRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('indents.create')];
  const view = async (user: AuthUser, detail: IndentDetail) => (user.role === 'supervisor' ? detail : withPeople(app.db, detail));

  app.get('/api/indents', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    return listIndents(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  app.get('/api/indents/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    // The site, revision and line quantities must describe one saved request.
    return app.db.transaction(async (tx) => {
      const detail = await getIndent(tx, id);
      assertCanRead(getDocType(DOC_TYPE), req.user, detail);
      return req.user.role === 'supervisor' ? detail : withPeople(tx, detail);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.get('/api/indents/requests/:requestId', { preHandler: writers }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { requestId } = requestParams.parse(req.params);
    const { expectedOperatorId } = requestQuery.parse(req.query);
    assertIndentOperator(req.user, expectedOperatorId);
    const current = await app.db.transaction(async tx => {
      const saved = await findIndentRequest(tx, req.user.id, requestId);
      const actor = await currentIndentOperator(tx, req.user);
      if (!saved || !visibleIndentProject(actor, saved.projectId)) throw indentRequestMissing();
      return { ...await getIndent(tx, saved.id), requestId };
    });
    return view(req.user, current);
  });

  app.post('/api/indents', { preHandler: writers }, async (req, reply) => {
    const { requestId, expectedOperatorId, ...parsed } = creationSchema.parse(req.body);
    assertIndentOperator(req.user, expectedOperatorId);
    const body: IndentCreate = { ...parsed, projectId: parsed.projectId.toLowerCase(), lines: parsed.lines.map(line => ({ ...line, itemId: line.itemId.toLowerCase() })) };
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction(async tx => {
      const saved = requestId ? await findIndentRequest(tx, req.user.id, requestId) : null;
      const actor = await currentIndentOperator(tx, req.user);
      const fields = indentRequestFields(body, actor.id, requestId);
      if (saved) {
        if (!visibleIndentProject(actor, saved.projectId)) throw indentRequestMissing();
        assertProjectAccess(actor, body.projectId);
        if (saved.requestFingerprint !== fields.requestFingerprint) {
          throw new DomainError('INDENT_REQUEST_CHANGED', 409, 'This indent request was saved with different details. Review the saved indent before starting another request.');
        }
        return { ...await getIndent(tx, saved.id), requestId: requestId!, replayed: true };
      }
      const detail = await createIndent(tx, body, actor, audit, fields);
      return { ...detail, ...(requestId ? { requestId } : {}) };
    });
    return reply.status(201).send(await view(req.user, created));
  });

  app.patch('/api/indents/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = indentPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return view(req.user, await app.db.transaction((tx) => updateIndent(tx, id, patch, req.user, req.headers['if-match'], audit)));
  });

  app.post('/api/indents/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    return app.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(indents).where(eq(indents.id, id)).for('update');
      if (!locked) throw docNotFound();
      assertCanRead(def, req.user, locked);
      if (action === 'submit' && locked.status === 'draft') {
        if (locked.createdBy !== req.user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can submit a draft indent');
        assertRevision(locked.updatedAt, req.headers['if-match']);
      }
      await transition(tx, DOC_TYPE, id, action, actor as Actor, body.comment, { audit });
      return req.user.role === 'supervisor' ? getIndent(tx, id) : withPeople(tx, await getIndent(tx, id));
    });
  });
}
