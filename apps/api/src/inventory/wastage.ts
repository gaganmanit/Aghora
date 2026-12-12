import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  DOC_STATUSES,
  fyOf,
  milliToQty,
  qtyToMilli,
  SITE_STOCK_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  trimQty,
  WASTAGE_ACCOUNT,
  WASTAGE_PREFIX,
  WASTAGE_REASON_LABEL,
  wastageCreateSchema,
  wastagePatchSchema,
  type DocStatus,
  type WastageCreate,
  type WastagePatch,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import {
  assertCanRead,
  attachmentsOf,
  docNotFound,
  getDocType,
  hasAttachment,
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
import { loadParty } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { contractorRecoveries, wastageLogs } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { items, stockMovements } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { actorAndAudit, loadItems, qtyOut, type AuditInfo } from '../procurement/common.js';
import { stockBalance } from '../procurement/stock.js';
import { actionBody, actionParams, activeProject, idParams, reverseMovements, valueOut, withoutMoney, writeMovement } from './common.js';
import { openRecovery, voidRecovery } from './recoveries.js';

const DOC_TYPE = 'wastage';
const revisionHeader = z.string()
  .regex(/^"[^"]+"$/, 'Use a double-quoted wastage revision.')
  .transform(value => value.slice(1, -1))
  .pipe(z.string().datetime());
const nextWastageRevision = () => sql`greatest(clock_timestamp(), ${wastageLogs.updatedAt} + interval '1 millisecond')`;
const assertRevision = (current: Date, expected?: string) => {
  if (expected !== undefined && Date.parse(expected) !== current.getTime()) {
    throw new DomainError('WASTAGE_CHANGED', 409, 'This wastage log changed. Check the saved log before continuing.');
  }
};
const listQuery = z.object({
  status: z.enum(DOC_STATUSES).optional(),
  projectId: z.string().uuid().optional(),
  contractorId: z.string().uuid().optional(),
});

/** Estimated value of a log not yet approved: its quantity at the site's current average cost. */
const estimateSql = sql<string>`round("wastage_logs"."qty" * coalesce((select sum(m.value_paise)::numeric / nullif(sum(m.qty), 0) from ${stockMovements} m where m.project_id = "wastage_logs"."project_id" and m.item_id = "wastage_logs"."item_id"), 0))::bigint::text`;

async function checkWastage(db: DbOrTx, input: WastageCreate, user: AuthUser, keepItem?: string) {
  await activeProject(db, input.projectId, user);
  await loadItems(db, [input.itemId], { allowInactive: keepItem ? [keepItem] : [] });
  if (input.contractorId) await loadParty(db, input.contractorId, ['contractor']);
  if (input.wastageDate > todayIst()) throw new DomainError('BAD_DATE', 422, 'Wastage cannot be dated in the future');
}

const headerColumns = {
  id: wastageLogs.id,
  docNo: wastageLogs.docNo,
  projectId: wastageLogs.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  wastageDate: wastageLogs.wastageDate,
  itemId: wastageLogs.itemId,
  itemCode: items.code,
  itemName: items.name,
  uom: items.uom,
  qty: wastageLogs.qty,
  reason: wastageLogs.reason,
  note: wastageLogs.note,
  contractorId: wastageLogs.contractorId,
  contractorName: parties.name,
  unitCostPaise: wastageLogs.unitCostPaise,
  valuePaise: wastageLogs.valuePaise,
  estimatedValuePaise: estimateSql,
  status: wastageLogs.status,
  journalEntryId: wastageLogs.journalEntryId,
  postedAt: wastageLogs.postedAt,
  createdBy: wastageLogs.createdBy,
  createdAt: wastageLogs.createdAt,
  updatedAt: wastageLogs.updatedAt,
};

function shape<T extends { qty: string; valuePaise: number | null; estimatedValuePaise: string }>(r: T): Omit<T, 'estimatedValuePaise' | 'valuePaise'> & { valuePaise: number; valueIsEstimate: boolean } {
  const { estimatedValuePaise, ...rest } = r;
  return { ...rest, qty: qtyOut(r.qty)!, valuePaise: r.valuePaise ?? Number(estimatedValuePaise), valueIsEstimate: r.valuePaise === null } as Omit<T, 'estimatedValuePaise' | 'valuePaise'> & { valuePaise: number; valueIsEstimate: boolean };
}

/** A wastage log with photos, history, its stock on hand and any recovery from the contractor. */
export async function getWastage(db: DbOrTx, id: string) {
  const [h] = await db
    .select(headerColumns)
    .from(wastageLogs)
    .innerJoin(projects, eq(projects.id, wastageLogs.projectId))
    .innerJoin(items, eq(items.id, wastageLogs.itemId))
    .leftJoin(parties, eq(parties.id, wastageLogs.contractorId))
    .where(eq(wastageLogs.id, id));
  if (!h) throw docNotFound();
  const bal = await stockBalance(db, h.projectId, h.itemId);
  const [recovery] = await db
    .select({ id: contractorRecoveries.id, amountPaise: contractorRecoveries.amountPaise, status: contractorRecoveries.status, raBillRef: contractorRecoveries.raBillRef, recoveredOn: contractorRecoveries.recoveredOn, waiveReason: contractorRecoveries.waiveReason })
    .from(contractorRecoveries)
    .where(and(eq(contractorRecoveries.sourceType, 'wastage'), eq(contractorRecoveries.sourceId, id)));
  return {
    ...shape(h),
    onHandQty: milliToQty(bal.qtyMilli),
    recovery: recovery ?? null,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}
export type WastageDetail = Awaited<ReturnType<typeof getWastage>>;

export async function listWastage(db: DbOrTx, f: { status?: DocStatus; projectId?: string; contractorId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(wastageLogs.status, f.status) : undefined,
    f.projectId ? eq(wastageLogs.projectId, f.projectId) : undefined,
    f.contractorId ? eq(wastageLogs.contractorId, f.contractorId) : undefined,
    f.projectIds ? inArray(wastageLogs.projectId, f.projectIds) : undefined,
  ];
  const rows = await db
    .select({ ...headerColumns, photoCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'wastage' and a.doc_id = "wastage_logs"."id")` })
    .from(wastageLogs)
    .innerJoin(projects, eq(projects.id, wastageLogs.projectId))
    .innerJoin(items, eq(items.id, wastageLogs.itemId))
    .leftJoin(parties, eq(parties.id, wastageLogs.contractorId))
    .where(and(...conds))
    .orderBy(desc(wastageLogs.wastageDate), desc(wastageLogs.createdAt));
  return rows.map(shape);
}

export async function createWastage(tx: Tx, input: WastageCreate, user: AuthUser, audit: AuditInfo = {}) {
  await checkWastage(tx, input, user);
  const [row] = await tx
    .insert(wastageLogs)
    .values({ projectId: input.projectId, wastageDate: input.wastageDate, itemId: input.itemId, qty: input.qty, reason: input.reason, note: input.note, contractorId: input.contractorId ?? null, createdBy: user.id })
    .returning({ id: wastageLogs.id });
  const after = await getWastage(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'wastage_logs', entityId: row!.id, after });
  return after;
}

export async function updateWastage(tx: Tx, id: string, patch: WastagePatch, user: AuthUser, audit: AuditInfo = {}, expectedRevision?: string) {
  const [locked] = await tx.select().from(wastageLogs).where(eq(wastageLogs.id, id)).for('update');
  if (!locked) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} wastage log cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who logged it can edit a draft');
  assertProjectAccess(user, locked.projectId);
  const before = await getWastage(tx, id);
  const merged = wastageCreateSchema.parse({
    projectId: locked.projectId,
    wastageDate: locked.wastageDate,
    itemId: locked.itemId,
    qty: qtyOut(locked.qty),
    reason: locked.reason,
    note: locked.note,
    contractorId: locked.contractorId,
    ...patch,
  });
  await checkWastage(tx, merged, user, locked.itemId);
  assertRevision(locked.updatedAt, expectedRevision);
  await tx
    .update(wastageLogs)
    .set({ projectId: merged.projectId, wastageDate: merged.wastageDate, itemId: merged.itemId, qty: merged.qty, reason: merged.reason, note: merged.note, contractorId: merged.contractorId ?? null, updatedAt: nextWastageRevision() })
    .where(eq(wastageLogs.id, id));
  const after = await getWastage(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'wastage_logs', entityId: id, before, after });
  return after;
}

type WastageDoc = WorkflowDoc & { docNo: string | null };
const docColumns = {
  id: wastageLogs.id,
  status: wastageLogs.status,
  date: wastageLogs.wastageDate,
  projectId: wastageLogs.projectId,
  createdBy: wastageLogs.createdBy,
  journalEntryId: wastageLogs.journalEntryId,
  docNo: wastageLogs.docNo,
};

registerDocType<WastageDoc>(DOC_TYPE, {
  table: wastageLogs as never,
  nextRevision: nextWastageRevision,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(wastageLogs).where(eq(wastageLogs.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(wastageLogs).where(eq(wastageLogs.id, id)).for('update');
    return r ?? null;
  },
  /** Photo proof is mandatory; numbered on the first submit (WST series of the wastage date's FY). */
  async beforeSubmit(tx, doc) {
    if (!(await hasAttachment(tx, DOC_TYPE, doc.id))) {
      throw new DomainError('ATTACHMENT_REQUIRED', 422, 'Add a photo of the wasted material before submitting');
    }
    const [w] = await tx.select().from(wastageLogs).where(eq(wastageLogs.id, doc.id));
    const bal = await stockBalance(tx, w!.projectId, w!.itemId);
    if (qtyToMilli(w!.qty) > bal.qtyMilli) {
      const [it] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, w!.itemId));
      throw new DomainError('INSUFFICIENT_STOCK', 422, `Only ${trimQty(milliToQty(bal.qtyMilli > 0n ? bal.qtyMilli : 0n))} ${it!.uom} of ${it!.name} is on hand at this site`);
    }
    if (!doc.docNo) {
      const docNo = await nextNumber(tx, WASTAGE_PREFIX, fyOf(doc.date));
      await tx.update(wastageLogs).set({ docNo }).where(eq(wastageLogs.id, doc.id));
      doc.docNo = docNo;
    }
  },
  /**
   * Approval takes the quantity out of site stock at the weighted average cost (WASTAGE
   * movement), posts an ST entry Dr 5610 Material Wastage, Cr 1195 Site Stock (both for the
   * project), and opens a recovery against the contractor if one is named.
   */
  async post(tx, doc, actor) {
    const [w] = await tx.select().from(wastageLogs).where(eq(wastageLogs.id, doc.id));
    const [item] = await tx.select({ name: items.name, uom: items.uom }).from(items).where(eq(items.id, w!.itemId));
    const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, w!.projectId));
    const milli = qtyToMilli(w!.qty);
    const out = await valueOut(tx, w!.projectId, w!.itemId, milli);
    const what = `${trimQty(milliToQty(milli))} ${item!.uom} ${item!.name}`;
    let entryId: string | null = null;
    if (out.valuePaise > 0) {
      const posted = await postEntry(
        tx,
        {
          date: w!.wastageDate,
          narration: `${doc.docNo}: wastage of ${what} at ${project!.code} (${WASTAGE_REASON_LABEL[w!.reason].toLowerCase()})`,
          sourceType: DOC_TYPE,
          sourceId: w!.id,
          prefix: STOCK_ENTRY_PREFIX,
          lines: [
            { accountId: (await systemAccount(tx, WASTAGE_ACCOUNT)).id, projectId: w!.projectId, debitPaise: out.valuePaise },
            { accountId: (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id, projectId: w!.projectId, creditPaise: out.valuePaise },
          ],
        },
        actor,
      );
      entryId = posted.entryId;
    }
    await writeMovement(tx, {
      projectId: w!.projectId,
      itemId: w!.itemId,
      date: w!.wastageDate,
      type: 'WASTAGE',
      qtyMilli: -milli,
      valuePaise: -out.valuePaise,
      unitCostPaise: out.unitCostPaise,
      sourceType: DOC_TYPE,
      sourceId: w!.id,
      sourceNo: doc.docNo,
      note: WASTAGE_REASON_LABEL[w!.reason],
      journalEntryId: entryId,
      createdBy: actor.id,
    });
    await tx.update(wastageLogs).set({ unitCostPaise: out.unitCostPaise, valuePaise: out.valuePaise, postedAt: new Date() }).where(eq(wastageLogs.id, w!.id));
    if (w!.contractorId) {
      await openRecovery(tx, {
        contractorId: w!.contractorId,
        projectId: w!.projectId,
        sourceType: 'wastage',
        sourceId: w!.id,
        sourceNo: doc.docNo!,
        description: `Wastage of ${what} (${WASTAGE_REASON_LABEL[w!.reason].toLowerCase()})`,
        amountPaise: out.valuePaise,
      });
    }
    return { entryNo: doc.docNo!, entryId };
  },
  /** Cancel (owner): the entry is reversed, the stock comes back, an open recovery is waived. */
  async cancel(tx, doc, actor, reason) {
    const today = todayIst();
    await voidRecovery(tx, 'wastage', doc.id, `Wastage ${doc.docNo} cancelled: ${reason}`, actor);
    let reversalId: string | null = null;
    if (doc.journalEntryId) reversalId = (await reverseEntry(tx, doc.journalEntryId, { date: today, reason }, actor)).entryId;
    await reverseMovements(tx, DOC_TYPE, doc.id, today, actor, reversalId);
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: wastageLogs.id,
        status: wastageLogs.status,
        date: wastageLogs.wastageDate,
        amountPaise: sql<number>`coalesce(${wastageLogs.valuePaise}::text, ${estimateSql})`.mapWith(Number),
        narration: sql<string>`'Wastage ' || coalesce(${wastageLogs.docNo}, '') || ': ' || trim(trailing '.' from trim(trailing '0' from ${wastageLogs.qty}::text)) || ' ' || ${items.uom} || ' ' || ${items.name} || ' at ' || ${projects.code}`,
        projectId: wastageLogs.projectId,
        createdBy: wastageLogs.createdBy,
        createdAt: wastageLogs.createdAt,
      })
      .from(wastageLogs)
      .innerJoin(items, eq(items.id, wastageLogs.itemId))
      .innerJoin(projects, eq(projects.id, wastageLogs.projectId))
      .where(inArray(wastageLogs.status, statuses));
  },
});

/**
 * Wastage logs: site roles (wastage.log) record them on their projects with a photo; an owner
 * or manager approves (stock out + posting + contractor recovery); the owner may cancel.
 */
export async function wastageRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('wastage.log')];
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    const w = await getWastage(db, id);
    return user.role === 'supervisor' ? { ...withoutMoney(w), recovery: w.recovery ? withoutMoney({ ...w.recovery }) : null } : withPeople(db, w);
  };

  app.get('/api/wastage', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listWastage(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(withoutMoney) : rows;
  });

  app.get('/api/wastage/:id', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    return app.db.transaction(async tx => {
      const def = getDocType(DOC_TYPE);
      const doc = await def.load(tx, id);
      if (!doc) throw docNotFound();
      assertCanRead(def, req.user, doc);
      return view(tx, id, req.user);
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.post('/api/wastage', { preHandler: writers }, async (req, reply) => {
    const body = wastageCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction(async tx => {
      const saved = await createWastage(tx, body, req.user, audit);
      return view(tx, saved.id, req.user);
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/wastage/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = wastagePatchSchema.parse(req.body);
    const expectedRevision = req.headers['if-match'] === undefined ? undefined : revisionHeader.parse(req.headers['if-match']);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async tx => {
      await updateWastage(tx, id, patch, req.user, audit, expectedRevision);
      return view(tx, id, req.user);
    });
  });

  app.post('/api/wastage/:id/:action', { preHandler: app.authenticate }, async req => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const expectedRevision = action === 'submit' && req.headers['if-match'] !== undefined
      ? revisionHeader.parse(req.headers['if-match']) : undefined;
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction(async tx => {
      let openedRevision: Date | undefined;
      if (expectedRevision !== undefined) {
        const [locked] = await tx.select().from(wastageLogs).where(eq(wastageLogs.id, id)).for('update');
        if (!locked) throw docNotFound();
        assertCanRead(def, req.user, locked);
        openedRevision = locked.updatedAt;
      }
      // Preserve workflow permission, state and ordinary submit validation precedence.
      // A stale conditional request rolls back this entire transition, including numbering.
      await transition(tx, DOC_TYPE, id, action, actor, body.comment, { audit });
      if (openedRevision) assertRevision(openedRevision, expectedRevision);
      return view(tx, id, req.user);
    });
  });
}
