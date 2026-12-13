import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  ASSET_CONDITION_LABEL,
  ASSET_CONDITIONS,
  ASSET_DATE_EVENTS,
  ASSET_LOSS_ACCOUNT,
  ASSET_TAG_PREFIX,
  ASSET_WRITEOFF_PREFIX,
  assetConditionSchema,
  assetCreateSchema,
  assetCustodySchema,
  assetPatchSchema,
  assetTransferSchema,
  assetVerificationCreateSchema,
  assetWriteoffCreateSchema,
  assetWriteoffPatchSchema,
  can,
  capitalises,
  DOC_STATUSES,
  formatINR,
  fyOf,
  partCost,
  PLANT_MACHINERY_ACCOUNT,
  SITE_STOCK_ACCOUNT,
  SMALL_TOOLS_ACCOUNT,
  STOCK_ENTRY_PREFIX,
  TOOLS_EQUIPMENT_ACCOUNT,
  verificationDueOn,
  WRITEOFF_REASON_LABEL,
  type AssetCategory,
  type AssetCreate,
  type AssetWriteoffCreate,
  type AssetWriteoffPatch,
  type CustodianType,
  type DocStatus,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { nextNumber } from '../accounting/numbering.js';
import { postEntry, reverseEntry, type Actor } from '../accounting/posting.js';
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
import { assertProjectAccess, projectIdsOf, requirePermission, type AuthUser } from '../auth/guard.js';
import { loadParty } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { journalLines } from '../db/schema/accounting.js';
import { purchaseBillLines, purchaseBills } from '../db/schema/bills.js';
import { assetVerifications, assetWriteoffs, siteAssetEvents, siteAssets } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { actorAndAudit, loadItems, type AuditInfo } from '../procurement/common.js';
import { activeProject, idParams, valueOut, withoutMoney, workflowActionRoute, writeMovement } from './common.js';
import { openRecovery, voidRecovery } from './recoveries.js';

const listQuery = z.object({
  projectId: z.string().uuid().optional(),
  condition: z.enum(ASSET_CONDITIONS).optional(),
  category: z.enum(['tool', 'machinery']).optional(),
  due: z.enum(['1']).optional(),
});
const writeoffQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional(), assetId: z.string().uuid().optional() });

const custUser = alias(users, 'cust_user');
const custParty = alias(parties, 'cust_party');

/** The ledger a capitalised asset sits in. */
const assetAccount = (category: AssetCategory) => (category === 'machinery' ? PLANT_MACHINERY_ACCOUNT : TOOLS_EQUIPMENT_ACCOUNT);

const nextAssetRevision = () => sql`greatest(clock_timestamp(), ${siteAssets.updatedAt} + interval '1 millisecond')`;
const actionRevision = z.string().regex(/^"[^"]+"$/).transform(value => value.slice(1, -1)).pipe(z.string().datetime({ offset: true }));
function assetActionExpectation(req: FastifyRequest) {
  const revision = req.headers['if-match'], operator = req.headers['x-expected-operator-id'];
  if (revision === undefined && operator === undefined) return undefined;
  if (revision === undefined || operator === undefined) throw new DomainError('ASSET_PRECONDITION_REQUIRED', 400, 'Give both the reviewed asset version and original account.');
  const stamp = actionRevision.parse(revision), id = z.string().uuid().parse(operator).toLowerCase();
  if (id !== req.user.id.toLowerCase()) throw new DomainError('ASSET_OPERATOR_CHANGED', 409, 'Return to the account that opened this asset action and check the asset.');
  return stamp;
}
/** The asset is already locked. Read authority and compare the reviewed state before any event. */
async function reviewedAssetAction(tx: Tx, a: typeof siteAssets.$inferSelect, req: FastifyRequest, expected: string | undefined, moving = false) {
  const [user] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, req.user.id)).for('share');
  if (!user?.active) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to change this asset.');
  const current: AuthUser = { id: req.user.id, role: user.role, projectIds: user.role === 'supervisor' ? await projectIdsOf(tx, req.user.id) : [] };
  if (moving && !can(current.role, 'assets.manage')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to move this asset.');
  assertMayHandle(current, a.projectId);
  if (expected !== undefined && Date.parse(expected) !== a.updatedAt.getTime()) throw new DomainError('ASSET_CHANGED', 409, 'This asset changed. Review its current site, holder and condition before continuing.');
  return current;
}

const notFound = () => new DomainError('NOT_FOUND', 404, 'Asset not found');
const writtenOff = () => new DomainError('ASSET_WRITTEN_OFF', 409, 'This asset is written off');

/** "Ramesh (supervisor)" or the contractor's name, for the history. */
async function custodianName(db: DbOrTx, type: CustodianType, userId?: string | null, contractorId?: string | null): Promise<string> {
  if (type === 'user') {
    const [u] = await db.select({ name: users.name, role: users.role, active: users.active }).from(users).where(eq(users.id, userId!));
    if (!u) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown user');
    if (!u.active) throw new DomainError('BAD_CUSTODIAN', 422, `${u.name} is inactive`);
    return `${u.name} (${u.role})`;
  }
  return (await loadParty(db, contractorId!, ['contractor'])).name;
}

const columns = {
  id: siteAssets.id,
  tag: siteAssets.tag,
  name: siteAssets.name,
  category: siteAssets.category,
  itemId: siteAssets.itemId,
  makeModel: siteAssets.makeModel,
  serialNo: siteAssets.serialNo,
  qty: siteAssets.qty,
  originalQty: siteAssets.originalQty,
  costPaise: siteAssets.costPaise,
  originalCostPaise: siteAssets.originalCostPaise,
  capitalised: siteAssets.capitalised,
  costInBooks: siteAssets.costInBooks,
  source: siteAssets.source,
  acquiredOn: siteAssets.acquiredOn,
  purchaseOrderId: siteAssets.purchaseOrderId,
  purchaseBillId: siteAssets.purchaseBillId,
  purchaseRef: siteAssets.purchaseRef,
  projectId: siteAssets.projectId,
  transferId: sql<string>`coalesce(${siteAssets.transferRevision}, ${siteAssets.id})`,
  projectCode: projects.code,
  projectName: projects.name,
  custodianType: siteAssets.custodianType,
  custodianUserId: siteAssets.custodianUserId,
  custodianContractorId: siteAssets.custodianContractorId,
  custodianName: sql<string>`coalesce(${custUser.name}, ${custParty.name})`,
  condition: siteAssets.condition,
  lastVerifiedOn: siteAssets.lastVerifiedOn,
  notes: siteAssets.notes,
  journalEntryId: siteAssets.journalEntryId,
  createdBy: siteAssets.createdBy,
  createdAt: siteAssets.createdAt,
  updatedAt: siteAssets.updatedAt,
};

function baseQuery(db: DbOrTx) {
  return db
    .select(columns)
    .from(siteAssets)
    .innerJoin(projects, eq(projects.id, siteAssets.projectId))
    .leftJoin(custUser, eq(custUser.id, siteAssets.custodianUserId))
    .leftJoin(custParty, eq(custParty.id, siteAssets.custodianContractorId));
}

function withDue<T extends { lastVerifiedOn: string | null; acquiredOn: string; condition: string }>(a: T, intervalDays: number, today: string) {
  const dueOn = verificationDueOn(a.lastVerifiedOn, a.acquiredOn, intervalDays);
  return { ...a, verificationDueOn: a.condition === 'written_off' ? null : dueOn, verificationDue: a.condition !== 'written_off' && dueOn <= today };
}

/** The register (newest first), with when each is next due for a check-in. */
export async function listAssets(db: DbOrTx, f: z.infer<typeof listQuery> & { projectIds?: string[] }, today = todayIst()) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.projectId ? eq(siteAssets.projectId, f.projectId) : undefined,
    f.condition ? eq(siteAssets.condition, f.condition) : undefined,
    f.category ? eq(siteAssets.category, f.category) : undefined,
    f.projectIds ? inArray(siteAssets.projectId, f.projectIds) : undefined,
  ];
  const interval = await getSetting<number>(db, 'assets.verification_interval_days');
  const rows = (await baseQuery(db).where(and(...conds)).orderBy(asc(siteAssets.tag))).map((a) => withDue(a, interval, today));
  return f.due ? rows.filter((a) => a.verificationDue) : rows;
}

/** One asset with its history, check-ins (with photos) and write-offs. */
export async function getAsset(db: DbOrTx, id: string, today = todayIst(), user?: AuthUser) {
  const [a] = await baseQuery(db).where(eq(siteAssets.id, id));
  if (!a) throw notFound();
  if (user) assertProjectAccess(user, a.projectId);
  const interval = await getSetting<number>(db, 'assets.verification_interval_days');
  const fromP = alias(projects, 'ev_from');
  const toP = alias(projects, 'ev_to');
  const events = await db
    .select({
      id: siteAssetEvents.id,
      event: siteAssetEvents.event,
      date: siteAssetEvents.date,
      fromProjectCode: fromP.code,
      toProjectCode: toP.code,
      fromCustodian: siteAssetEvents.fromCustodian,
      toCustodian: siteAssetEvents.toCustodian,
      fromCondition: siteAssetEvents.fromCondition,
      toCondition: siteAssetEvents.toCondition,
      qty: siteAssetEvents.qty,
      note: siteAssetEvents.note,
      sourceId: siteAssetEvents.sourceId,
      byName: users.name,
      createdAt: siteAssetEvents.createdAt,
    })
    .from(siteAssetEvents)
    .leftJoin(fromP, eq(fromP.id, siteAssetEvents.fromProjectId))
    .leftJoin(toP, eq(toP.id, siteAssetEvents.toProjectId))
    .innerJoin(users, eq(users.id, siteAssetEvents.createdBy))
    .where(eq(siteAssetEvents.assetId, id))
    .orderBy(desc(siteAssetEvents.createdAt));
  const checks = await db
    .select({
      id: assetVerifications.id,
      projectId: assetVerifications.projectId,
      transferRevision: assetVerifications.transferRevision,
      foundQty: assetVerifications.foundQty,
      condition: assetVerifications.condition,
      note: assetVerifications.note,
      lat: assetVerifications.lat,
      lng: assetVerifications.lng,
      status: assetVerifications.status,
      createdBy: assetVerifications.createdBy,
      byName: users.name,
      createdAt: assetVerifications.createdAt,
      recordedAt: assetVerifications.recordedAt,
    })
    .from(assetVerifications)
    .innerJoin(users, eq(users.id, assetVerifications.createdBy))
    .where(and(eq(assetVerifications.assetId, id), inArray(assetVerifications.status, ['draft', 'posted']), user?.role === 'supervisor' ? inArray(assetVerifications.projectId, user.projectIds) : undefined))
    .orderBy(desc(assetVerifications.createdAt));
  const [generation] = await db.select({ transferRevision: siteAssets.transferRevision }).from(siteAssets).where(eq(siteAssets.id, id));
  const legacySafe = generation?.transferRevision === null && !(await hasTransferEvent(db, id));
  const verifications = [];
  for (const c of checks) {
    const { transferRevision, ...detail } = c;
    const stale = c.status === 'draft' && (c.projectId !== a.projectId || (transferRevision === null ? !legacySafe : transferRevision !== a.transferId));
    verifications.push({ ...detail, stale, attachments: await attachmentsOf(db, 'asset_verification', c.id) });
  }
  const visibleChecks = new Set(checks.map(c => c.id));
  const visibleEvents = user?.role === 'supervisor' ? events.filter(e => e.event !== 'verify' || (e.sourceId && visibleChecks.has(e.sourceId))) : events;
  const writeoffs = await db
    .select({ id: assetWriteoffs.id, docNo: assetWriteoffs.docNo, writeoffDate: assetWriteoffs.writeoffDate, qty: assetWriteoffs.qty, reason: assetWriteoffs.reason, valuePaise: assetWriteoffs.valuePaise, status: assetWriteoffs.status })
    .from(assetWriteoffs)
    .where(and(eq(assetWriteoffs.assetId, id), user?.role === 'supervisor' ? inArray(assetWriteoffs.projectId, user.projectIds) : undefined))
    .orderBy(desc(assetWriteoffs.createdAt));
  return { ...withDue(a, interval, today), events: visibleEvents, verifications, writeoffs };
}
export type AssetDetail = Awaited<ReturnType<typeof getAsset>>;

async function addEvent(tx: Tx, e: typeof siteAssetEvents.$inferInsert) {
  await tx.insert(siteAssetEvents).values(e);
}

/**
 * Whether a directly entered asset's cost is in 1210 / 1220. A linked purchase bill must be posted
 * with a line on that ledger; otherwise the user says so (opening balance or an earlier entry),
 * and the ledger must hold at least that much.
 */
async function directCostInBooks(tx: Tx, input: AssetCreate, cost: number): Promise<boolean> {
  const ledger = await systemAccount(tx, assetAccount(input.category));
  if (input.purchaseBillId) {
    const [bill] = await tx.select({ status: purchaseBills.status }).from(purchaseBills).where(eq(purchaseBills.id, input.purchaseBillId));
    if (!bill) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown purchase bill');
    if (bill.status !== 'posted') return false;
    const [l] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(purchaseBillLines)
      .where(and(eq(purchaseBillLines.billId, input.purchaseBillId), eq(purchaseBillLines.accountId, ledger.id)));
    return (l?.n ?? 0) > 0;
  }
  if (!input.costInBooks) return false;
  const [b] = await tx
    .select({ balance: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)`.mapWith(Number) })
    .from(journalLines)
    .where(eq(journalLines.accountId, ledger.id));
  if ((b?.balance ?? 0) < cost) {
    throw new DomainError('NOT_IN_BOOKS', 422, `${ledger.code} ${ledger.name} holds less than ${formatINR(cost)}; enter its opening balance first, or leave "cost already in the books" off`);
  }
  return true;
}

/**
 * Registers an asset. From site stock: the pieces leave the site's stock at its average cost
 * (an ISSUE movement, source site_asset) and an ST entry moves the value from 1195 Site Stock
 * to 1210 Plant & Machinery / 1220 Tools & Equipment when capitalised, else to 5630 Small
 * Tools Consumed for the project. Direct: an asset already in the books (bought on a bill or
 * before the ERP) is only entered in the register.
 */
export async function createAsset(tx: Tx, input: AssetCreate, user: AuthUser, audit: AuditInfo = {}) {
  assertActualDate(input.acquiredOn, undefined, 'Registration');
  const project = await activeProject(tx, input.projectId);
  const custodian = await custodianName(tx, input.custodianType, input.custodianUserId, input.custodianContractorId);
  const threshold = await getSetting<number>(tx, 'assets.capitalisation_threshold_paise');
  let cost = input.costPaise ?? 0;
  let itemId: string | null = input.itemId ?? null;
  let out: Awaited<ReturnType<typeof valueOut>> | null = null;
  if (itemId) {
    const item = (await loadItems(tx, [itemId])).get(itemId)!;
    if (item.category !== 'tool' && item.category !== 'machinery') throw new DomainError('ITEM_NOT_ASSET', 422, `${item.name} is not a tool or machinery item`);
  }
  if (input.source === 'site_stock') {
    out = await valueOut(tx, input.projectId, itemId!, BigInt(input.qty) * 1000n);
    cost = out.valuePaise;
  } else {
    itemId = input.itemId ?? null;
  }
  const capitalised = capitalises(input.category, cost, input.qty, threshold);
  const costInBooks = capitalised && cost > 0 && (input.source === 'site_stock' || (await directCostInBooks(tx, input, cost)));
  const tag = input.tag ?? (await nextNumber(tx, ASSET_TAG_PREFIX, fyOf(input.acquiredOn)));
  let row: typeof siteAssets.$inferSelect;
  try {
    [row] = (await tx
      .insert(siteAssets)
      .values({
        tag,
        name: input.name,
        category: input.category,
        itemId,
        makeModel: input.makeModel ?? null,
        serialNo: input.serialNo ?? null,
        qty: input.qty,
        originalQty: input.qty,
        costPaise: cost,
        originalCostPaise: cost,
        capitalised,
        costInBooks,
        source: input.source,
        acquiredOn: input.acquiredOn,
        purchaseOrderId: input.purchaseOrderId ?? null,
        purchaseBillId: input.purchaseBillId ?? null,
        purchaseRef: input.purchaseRef ?? null,
        projectId: input.projectId,
        custodianType: input.custodianType,
        custodianUserId: input.custodianType === 'user' ? input.custodianUserId! : null,
        custodianContractorId: input.custodianType === 'contractor' ? input.custodianContractorId! : null,
        notes: input.notes ?? null,
        createdBy: user.id,
      })
      .returning()) as [typeof siteAssets.$inferSelect];
  } catch (err) {
    if (isUniqueViolation(err, 'site_assets_tag_unique')) throw new DomainError('TAG_TAKEN', 409, `Tag ${tag} is already on another asset`);
    throw err;
  }
  if (out) {
    const actor: Actor = { id: user.id, role: user.role };
    let entryId: string | null = null;
    if (cost > 0) {
      const debit = capitalised ? assetAccount(input.category) : SMALL_TOOLS_ACCOUNT;
      entryId = (
        await postEntry(
          tx,
          {
            date: input.acquiredOn,
            narration: `${tag}: ${input.qty} × ${input.name} taken from ${project.code} stock into ${capitalised ? 'fixed assets' : 'use (small tools)'}`,
            sourceType: 'site_asset',
            sourceId: row.id,
            prefix: STOCK_ENTRY_PREFIX,
            lines: [
              { accountId: (await systemAccount(tx, debit)).id, projectId: input.projectId, debitPaise: cost },
              { accountId: (await systemAccount(tx, SITE_STOCK_ACCOUNT)).id, projectId: input.projectId, creditPaise: cost },
            ],
          },
          actor,
        )
      ).entryId;
      await tx.update(siteAssets).set({ journalEntryId: entryId }).where(eq(siteAssets.id, row.id));
    }
    await writeMovement(tx, {
      projectId: input.projectId,
      itemId: itemId!,
      date: input.acquiredOn,
      type: 'ISSUE',
      qtyMilli: -BigInt(input.qty) * 1000n,
      valuePaise: -cost,
      unitCostPaise: out.unitCostPaise,
      sourceType: 'site_asset',
      sourceId: row.id,
      sourceNo: tag,
      note: `Into the asset register as ${tag}`,
      journalEntryId: entryId,
      createdBy: user.id,
    });
  }
  await addEvent(tx, { assetId: row.id, event: 'register', date: input.acquiredOn, toProjectId: input.projectId, toCustodian: custodian, toCondition: 'active', qty: input.qty, note: input.source === 'site_stock' ? 'Taken from site stock' : (input.purchaseRef ?? null), createdBy: user.id });
  const after = await getAsset(tx, row.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'site_assets', entityId: row.id, after: { ...after, events: undefined, verifications: undefined, writeoffs: undefined } });
  return after;
}

const staleCheckIn = () => new DomainError('ASSET_CHECK_IN_STALE', 409, 'This asset has moved since the check-in was started. Refresh the asset and start a new check-in at its current site.');

async function hasTransferEvent(db: DbOrTx, assetId: string): Promise<boolean> {
  const [event] = await db.select({ id: siteAssetEvents.id }).from(siteAssetEvents).where(and(eq(siteAssetEvents.assetId, assetId), eq(siteAssetEvents.event, 'transfer'))).limit(1);
  return !!event;
}

/** Actual events apply immediately; their dates cannot describe a future state. */
function assertActualDate(date: string, acquiredOn: string | undefined, action: string) {
  if (date > todayIst()) throw new DomainError('BAD_DATE', 422, `${action} cannot be dated in the future. Choose today or an earlier actual date.`);
  if (acquiredOn && date < acquiredOn) throw new DomainError('BAD_DATE', 422, `${action} cannot be dated before the asset was acquired (${acquiredOn}).`);
}

/** The asset row is already locked; event writers serialize on that same row. */
async function assertAssetEventDate(tx: Tx, a: { id: string; acquiredOn: string }, date: string, event: keyof typeof ASSET_DATE_EVENTS, action: string) {
  assertActualDate(date, a.acquiredOn, action);
  const [history] = await tx
    .select({ latest: sql<string | null>`max(${siteAssetEvents.date})::text` })
    .from(siteAssetEvents)
    .where(and(eq(siteAssetEvents.assetId, a.id), inArray(siteAssetEvents.event, [...ASSET_DATE_EVENTS[event]])));
  if (history?.latest && date < history.latest) {
    throw new DomainError('BAD_DATE', 422, `${action} must be dated on or after the latest relevant asset event (${history.latest}). Refresh the asset history and check the actual date.`);
  }
}

async function lockAsset(tx: Tx, id: string) {
  const [a] = await tx.select().from(siteAssets).where(eq(siteAssets.id, id)).for('update');
  if (!a) throw notFound();
  return a;
}

/** Whether the user may handle an asset at its site: office asset managers anywhere, site roles on their projects. */
function assertMayHandle(user: AuthUser, projectId: string) {
  if (can(user.role, 'assets.manage')) return;
  if (!can(user.role, 'assets.verify')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
  assertProjectAccess(user, projectId);
}

type WriteoffDoc = WorkflowDoc & { docNo: string | null };
const writeoffDocColumns = {
  id: assetWriteoffs.id,
  status: assetWriteoffs.status,
  date: assetWriteoffs.writeoffDate,
  projectId: assetWriteoffs.projectId,
  createdBy: assetWriteoffs.createdBy,
  journalEntryId: assetWriteoffs.journalEntryId,
  docNo: assetWriteoffs.docNo,
};

const staleWriteoff = () => new DomainError('ASSET_WRITEOFF_STALE', 409, 'This asset has moved since the loss was reported. Refresh the asset and create a new write-off at its current site. Keep or discard the original evidence.');

type WriteoffSnapshot = { projectId: string; transferRevision: string | null };
type AssetSnapshot = { id: string; projectId: string; transferRevision: string | null };
async function writeoffSnapshotStale(db: DbOrTx, w: WriteoffSnapshot, a: AssetSnapshot): Promise<boolean> {
  if (w.projectId !== a.projectId) return true;
  if (w.transferRevision !== null) return w.transferRevision !== (a.transferRevision ?? a.id);
  return a.transferRevision !== null || await hasTransferEvent(db, a.id);
}

/** Current assignments are read after taking the asset lock, including for a waiting save. */
async function writeoffUser(db: DbOrTx, id: string): Promise<AuthUser> {
  const [u] = await db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, id));
  if (!u?.active) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to do this');
  return { id, role: u.role, projectIds: u.role === 'supervisor' ? await projectIdsOf(db, id) : [] };
}

/** All pending write-off mutations lock document then asset and retain the original site. */
async function validateWriteoffSnapshot(tx: Tx, w: WriteoffSnapshot & { assetId: string }, actorId: string) {
  const a = await lockAsset(tx, w.assetId);
  const user = await writeoffUser(tx, actorId);
  assertProjectAccess(user, w.projectId);
  assertProjectAccess(user, a.projectId);
  if (await writeoffSnapshotStale(tx, w, a)) throw staleWriteoff();
  return a;
}

export async function getWriteoff(db: DbOrTx, id: string, user?: AuthUser) {
  const [w] = await db
    .select({
      id: assetWriteoffs.id,
      docNo: assetWriteoffs.docNo,
      assetId: assetWriteoffs.assetId,
      assetTag: siteAssets.tag,
      assetName: siteAssets.name,
      assetQty: siteAssets.qty,
      assetProjectId: siteAssets.projectId,
      assetTransferRevision: siteAssets.transferRevision,
      transferRevision: assetWriteoffs.transferRevision,
      assetCostPaise: siteAssets.costPaise,
      capitalised: siteAssets.capitalised,
      costInBooks: siteAssets.costInBooks,
      projectId: assetWriteoffs.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      writeoffDate: assetWriteoffs.writeoffDate,
      qty: assetWriteoffs.qty,
      reason: assetWriteoffs.reason,
      note: assetWriteoffs.note,
      contractorId: assetWriteoffs.contractorId,
      contractorName: parties.name,
      valuePaise: assetWriteoffs.valuePaise,
      status: assetWriteoffs.status,
      journalEntryId: assetWriteoffs.journalEntryId,
      postedAt: assetWriteoffs.postedAt,
      createdBy: assetWriteoffs.createdBy,
      createdAt: assetWriteoffs.createdAt,
      updatedAt: assetWriteoffs.updatedAt,
    })
    .from(assetWriteoffs)
    .innerJoin(siteAssets, eq(siteAssets.id, assetWriteoffs.assetId))
    .innerJoin(projects, eq(projects.id, assetWriteoffs.projectId))
    .leftJoin(parties, eq(parties.id, assetWriteoffs.contractorId))
    .where(eq(assetWriteoffs.id, id));
  if (!w) throw docNotFound();
  if (user) assertProjectAccess(user, w.projectId);
  const { assetProjectId, assetTransferRevision, transferRevision, ...detail } = w;
  const canSeeCurrent = user?.role !== 'supervisor' || user.projectIds.includes(assetProjectId);
  const stale = w.status !== 'posted' && w.status !== 'cancelled' && await writeoffSnapshotStale(db, w, { id: w.assetId, projectId: assetProjectId, transferRevision: assetTransferRevision });
  return {
    ...detail,
    stale,
    assetQty: canSeeCurrent ? w.assetQty : null,
    valuePaise: w.valuePaise ?? partCost(w.assetCostPaise, w.assetQty, w.qty),
    attachments: await attachmentsOf(db, 'asset_writeoff', id),
    history: await historyOf(db, 'asset_writeoff', id),
  };
}

export async function listWriteoffs(db: DbOrTx, f: z.infer<typeof writeoffQuery> & { projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  return db
    .select({
      id: assetWriteoffs.id,
      docNo: assetWriteoffs.docNo,
      assetId: assetWriteoffs.assetId,
      assetTag: siteAssets.tag,
      assetName: siteAssets.name,
      projectId: assetWriteoffs.projectId,
      projectCode: projects.code,
      writeoffDate: assetWriteoffs.writeoffDate,
      qty: assetWriteoffs.qty,
      reason: assetWriteoffs.reason,
      valuePaise: sql<number>`coalesce(${assetWriteoffs.valuePaise}, case when ${assetWriteoffs.qty} >= ${siteAssets.qty} then ${siteAssets.costPaise} else round(${siteAssets.costPaise}::numeric * ${assetWriteoffs.qty} / nullif(${siteAssets.qty}, 0)) end)`.mapWith(Number),
      status: assetWriteoffs.status,
      createdBy: assetWriteoffs.createdBy,
      createdAt: assetWriteoffs.createdAt,
    })
    .from(assetWriteoffs)
    .innerJoin(siteAssets, eq(siteAssets.id, assetWriteoffs.assetId))
    .innerJoin(projects, eq(projects.id, assetWriteoffs.projectId))
    .where(
      and(
        f.status ? eq(assetWriteoffs.status, f.status) : undefined,
        f.projectId ? eq(assetWriteoffs.projectId, f.projectId) : undefined,
        f.assetId ? eq(assetWriteoffs.assetId, f.assetId) : undefined,
        f.projectIds ? inArray(assetWriteoffs.projectId, f.projectIds) : undefined,
      ),
    )
    .orderBy(desc(assetWriteoffs.createdAt));
}

async function checkWriteoff(tx: Tx, input: { assetId: string; qty: number; contractorId?: string | null; writeoffDate: string; expectedProjectId?: string; expectedTransferId?: string }, user: AuthUser, creating = false) {
  const a = await lockAsset(tx, input.assetId);
  const currentUser = await writeoffUser(tx, user.id);
  assertProjectAccess(currentUser, a.projectId);
  if (creating) {
    if (input.expectedTransferId === undefined && (a.transferRevision !== null || await hasTransferEvent(tx, a.id))) throw staleWriteoff();
    if ((input.expectedProjectId !== undefined && input.expectedProjectId !== a.projectId) || (input.expectedTransferId !== undefined && input.expectedTransferId !== (a.transferRevision ?? a.id))) throw staleWriteoff();
  }
  if (a.condition === 'written_off') throw writtenOff();
  if (input.qty > a.qty) throw new DomainError('QTY_TOO_HIGH', 422, `Only ${a.qty} ${a.qty === 1 ? 'piece is' : 'pieces are'} left on ${a.tag}`);
  if (input.contractorId) await loadParty(tx, input.contractorId, ['contractor']);
  await assertAssetEventDate(tx, a, input.writeoffDate, 'writeoff', 'Write-off');
  return a;
}

registerDocType<WriteoffDoc>('asset_writeoff', {
  table: assetWriteoffs as never,
  async load(db, id) {
    const [r] = await db.select(writeoffDocColumns).from(assetWriteoffs).where(eq(assetWriteoffs.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(writeoffDocColumns).from(assetWriteoffs).where(eq(assetWriteoffs.id, id)).for('update');
    return r ?? null;
  },
  async beforeSubmit(tx, doc) {
    const [w] = await tx.select().from(assetWriteoffs).where(eq(assetWriteoffs.id, doc.id));
    // Site workflow permits submission only by the document's creator.
    const a = await validateWriteoffSnapshot(tx, w!, doc.createdBy);
    await assertAssetEventDate(tx, a, w!.writeoffDate, 'writeoff', 'Write-off');
    if (a.condition === 'written_off') throw writtenOff();
    if (w!.qty > a.qty) throw new DomainError('QTY_TOO_HIGH', 422, `Only ${a.qty} left on ${a.tag}`);
    if (!doc.docNo) {
      const docNo = await nextNumber(tx, ASSET_WRITEOFF_PREFIX, fyOf(doc.date));
      await tx.update(assetWriteoffs).set({ docNo }).where(eq(assetWriteoffs.id, doc.id));
      doc.docNo = docNo;
    }
  },
  /**
   * Approval takes the pieces off the register at their share of the book cost; for a
   * capitalised asset whose cost is in the asset ledger (costInBooks) an ST entry posts that value Dr 5640 Loss on Assets Written Off (the
   * project), Cr 1210 / 1220. A named contractor is charged the value as a recovery.
   */
  async post(tx, doc, actor) {
    const [w] = await tx.select().from(assetWriteoffs).where(eq(assetWriteoffs.id, doc.id));
    const a = await validateWriteoffSnapshot(tx, w!, actor.id);
    await assertAssetEventDate(tx, a, w!.writeoffDate, 'writeoff', 'Write-off');
    if (a.condition === 'written_off') throw writtenOff();
    if (w!.qty > a.qty) throw new DomainError('QTY_TOO_HIGH', 422, `Only ${a.qty} left on ${a.tag}`);
    const value = partCost(a.costPaise, a.qty, w!.qty);
    let entryId: string | null = null;
    if (a.capitalised && a.costInBooks && value > 0) {
      entryId = (
        await postEntry(
          tx,
          {
            date: w!.writeoffDate,
            narration: `${doc.docNo}: ${w!.qty} × ${a.name} (${a.tag}) written off: ${WRITEOFF_REASON_LABEL[w!.reason].toLowerCase()}`,
            sourceType: 'asset_writeoff',
            sourceId: doc.id,
            prefix: STOCK_ENTRY_PREFIX,
            lines: [
              { accountId: (await systemAccount(tx, ASSET_LOSS_ACCOUNT)).id, projectId: w!.projectId, debitPaise: value },
              { accountId: (await systemAccount(tx, assetAccount(a.category))).id, projectId: w!.projectId, creditPaise: value },
            ],
          },
          actor,
        )
      ).entryId;
    }
    const qty = a.qty - w!.qty;
    await tx
      .update(siteAssets)
      .set({ qty, costPaise: a.costPaise - value, condition: qty === 0 ? 'written_off' : a.condition, updatedAt: nextAssetRevision() })
      .where(eq(siteAssets.id, a.id));
    await addEvent(tx, { assetId: a.id, event: 'write_off', date: w!.writeoffDate, fromCondition: a.condition, toCondition: qty === 0 ? 'written_off' : a.condition, qty: w!.qty, note: `${doc.docNo}: ${WRITEOFF_REASON_LABEL[w!.reason]}`, sourceId: doc.id, createdBy: actor.id });
    await tx.update(assetWriteoffs).set({ valuePaise: value, postedAt: new Date() }).where(eq(assetWriteoffs.id, doc.id));
    if (w!.contractorId) {
      await openRecovery(tx, { contractorId: w!.contractorId, projectId: w!.projectId, sourceType: 'asset_writeoff', sourceId: doc.id, sourceNo: doc.docNo!, description: `${w!.qty} × ${a.name} (${a.tag}) ${WRITEOFF_REASON_LABEL[w!.reason].toLowerCase()}`, amountPaise: value });
    }
    return { entryNo: doc.docNo!, entryId };
  },
  /** Cancel (owner): the pieces and their cost come back on the register; the entry is reversed. */
  async cancel(tx, doc, actor, reason) {
    const [w] = await tx.select().from(assetWriteoffs).where(eq(assetWriteoffs.id, doc.id));
    await voidRecovery(tx, 'asset_writeoff', doc.id, `Write-off ${doc.docNo} cancelled: ${reason}`, actor);
    if (doc.journalEntryId) await reverseEntry(tx, doc.journalEntryId, { date: todayIst(), reason }, actor);
    const a = await lockAsset(tx, w!.assetId);
    const [ev] = await tx
      .select({ fromCondition: siteAssetEvents.fromCondition })
      .from(siteAssetEvents)
      .where(and(eq(siteAssetEvents.sourceId, doc.id), eq(siteAssetEvents.event, 'write_off')))
      .limit(1);
    const back = (ev?.fromCondition ?? 'active') as (typeof ASSET_CONDITIONS)[number];
    const condition = a.condition === 'written_off' ? (back === 'written_off' ? 'active' : back) : a.condition;
    await tx.update(siteAssets).set({ qty: a.qty + w!.qty, costPaise: a.costPaise + (w!.valuePaise ?? 0), condition, updatedAt: nextAssetRevision() }).where(eq(siteAssets.id, a.id));
    await addEvent(tx, { assetId: a.id, event: 'write_off', date: todayIst(), fromCondition: a.condition, toCondition: condition, qty: -w!.qty, note: `${doc.docNo} cancelled: ${reason}`, sourceId: doc.id, createdBy: actor.id });
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: assetWriteoffs.id,
        status: assetWriteoffs.status,
        date: assetWriteoffs.writeoffDate,
        amountPaise: sql<number>`coalesce(${assetWriteoffs.valuePaise}, round(${siteAssets.costPaise}::numeric * ${assetWriteoffs.qty} / nullif(${siteAssets.qty}, 0)), 0)`.mapWith(Number),
        narration: sql<string>`'Write-off ' || coalesce(${assetWriteoffs.docNo}, '') || ': ' || ${assetWriteoffs.qty} || ' × ' || ${siteAssets.name} || ' (' || ${siteAssets.tag} || ')'`,
        projectId: assetWriteoffs.projectId,
        createdBy: assetWriteoffs.createdBy,
        createdAt: assetWriteoffs.createdAt,
      })
      .from(assetWriteoffs)
      .innerJoin(siteAssets, eq(siteAssets.id, assetWriteoffs.assetId))
      .where(inArray(assetWriteoffs.status, statuses));
  },
});

/** Check-ins are drafts while their photo uploads, then recorded; the workflow only discards drafts. */
registerDocType('asset_verification', {
  table: assetVerifications as never,
  async load(db, id) {
    const [r] = await db.select().from(assetVerifications).where(eq(assetVerifications.id, id));
    return r ? { id: r.id, status: r.status, date: r.createdAt.toISOString().slice(0, 10), projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(assetVerifications).where(eq(assetVerifications.id, id)).for('update');
    return r ? { id: r.id, status: r.status, date: r.createdAt.toISOString().slice(0, 10), projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new Error('Asset check-ins are recorded, not approved');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

/**
 * Records a check-in (its maker): a photo is required (PHOTO_REQUIRED); the asset's last
 * check-in date becomes today and its condition what was seen. Fewer pieces found than the
 * register holds is kept on the check-in (shortfall) for a write-off to follow.
 */
async function recordVerification(tx: Tx, id: string, user: AuthUser, audit: AuditInfo) {
  const [v] = await tx.select().from(assetVerifications).where(eq(assetVerifications.id, id)).for('update');
  if (!v) throw docNotFound();
  if (v.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who made the check-in can record it');
  if (v.status !== 'draft') throw new DomainError('INVALID_TRANSITION', 409, `This check-in is already ${v.status === 'posted' ? 'recorded' : 'discarded'}`);
  const a = await lockAsset(tx, v.assetId);
  assertProjectAccess(user, v.projectId);
  assertProjectAccess(user, a.projectId);
  const legacySafe = v.transferRevision === null && a.transferRevision === null && !(await hasTransferEvent(tx, a.id));
  if (v.projectId !== a.projectId || (v.transferRevision === null ? !legacySafe : v.transferRevision !== (a.transferRevision ?? a.id))) throw staleCheckIn();
  if (a.condition === 'written_off') throw writtenOff();
  if (v.foundQty > a.qty) throw new DomainError('QTY_TOO_HIGH', 422, `The register now holds ${a.qty} on ${a.tag}; start a new check-in with the current quantity`);
  await assertAssetEventDate(tx, a, todayIst(), 'condition', 'Check-in');
  if (!(await hasAttachment(tx, 'asset_verification', id))) throw new DomainError('PHOTO_REQUIRED', 422, 'Add a photo of the asset before recording the check-in');
  const today = todayIst();
  const now = new Date();
  await tx.update(assetVerifications).set({ status: 'posted', recordedAt: now, updatedAt: now }).where(eq(assetVerifications.id, id));
  await tx.update(siteAssets).set({ lastVerifiedOn: today, condition: v.condition, updatedAt: nextAssetRevision() }).where(eq(siteAssets.id, a.id));
  const shortfall = a.qty - v.foundQty;
  await addEvent(tx, {
    assetId: a.id,
    event: 'verify',
    date: today,
    toProjectId: a.projectId,
    fromCondition: a.condition,
    toCondition: v.condition,
    qty: v.foundQty,
    note: [shortfall > 0 ? `${shortfall} of ${a.qty} not found` : `All ${a.qty} found`, v.note].filter(Boolean).join('. '),
    sourceId: id,
    createdBy: user.id,
  });
  await writeAudit(tx, { actor: user, ...audit, action: 'verify', entity: 'site_assets', entityId: a.id, before: { condition: a.condition, lastVerifiedOn: a.lastVerifiedOn }, after: { condition: v.condition, lastVerifiedOn: today, foundQty: v.foundQty, shortfall } });
}

/**
 * Site asset register: office asset managers (assets.manage) register, edit and move assets;
 * site roles (assets.verify) on their projects hand them over, report condition, check them
 * in with a photo and raise write-offs (approved by an owner or manager).
 */
export async function assetRoutes(app: FastifyInstance): Promise<void> {
  const managers = [app.authenticate, requirePermission('assets.manage')];
  const site = [app.authenticate, requirePermission('assets.verify')];
  const view = async (db: DbOrTx, id: string, user: AuthUser) => {
    // Authorization and all nested detail reads share the same stable asset location.
    const [locked] = await db.select({ projectId: siteAssets.projectId }).from(siteAssets).where(eq(siteAssets.id, id)).for('share');
    if (!locked) throw notFound();
    assertProjectAccess(user, locked.projectId);
    const a = await getAsset(db, id, todayIst(), user);
    if (user.role === 'supervisor') return { ...withoutMoney(a), writeoffs: a.writeoffs.map(withoutMoney) };
    return a;
  };

  app.get('/api/assets', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listAssets(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(withoutMoney) : rows;
  });

  app.get('/api/assets/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(tx => view(tx, id, req.user));
  });

  app.post('/api/assets', { preHandler: managers }, async (req, reply) => {
    const body = assetCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createAsset(tx, body, req.user, audit));
    return reply.status(201).send(created);
  });

  app.patch('/api/assets/:id', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = assetPatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const before = await lockAsset(tx, id);
      const [after] = await tx.update(siteAssets).set({ ...patch, updatedAt: nextAssetRevision() }).where(eq(siteAssets.id, id)).returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'site_assets', entityId: id, before, after });
      return view(tx, id, req.user);
    });
  });

  /** Moves an asset to another site (and custodian); office asset managers only. */
  app.post('/api/assets/:id/transfer', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = assetTransferSchema.parse(req.body);
    const expected = assetActionExpectation(req);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const a = await lockAsset(tx, id);
      const current = await reviewedAssetAction(tx, a, req, expected, true);
      if (a.condition === 'written_off') throw writtenOff();
      await assertAssetEventDate(tx, a, body.date, 'transfer', 'Transfer');
      if (body.toProjectId === a.projectId) throw new DomainError('SAME_SITE', 422, 'The asset is already at that site; change the custodian instead');
      await activeProject(tx, body.toProjectId);
      const from = await custodianName(tx, a.custodianType, a.custodianUserId, a.custodianContractorId).catch(() => null);
      const to = await custodianName(tx, body.custodianType, body.custodianUserId, body.custodianContractorId);
      await tx
        .update(siteAssets)
        .set({ projectId: body.toProjectId, transferRevision: randomUUID(), custodianType: body.custodianType, custodianUserId: body.custodianType === 'user' ? body.custodianUserId! : null, custodianContractorId: body.custodianType === 'contractor' ? body.custodianContractorId! : null, updatedAt: nextAssetRevision() })
        .where(eq(siteAssets.id, id));
      await addEvent(tx, { assetId: id, event: 'transfer', date: body.date, fromProjectId: a.projectId, toProjectId: body.toProjectId, fromCustodian: from, toCustodian: to, qty: a.qty, note: body.note ?? null, createdBy: req.user.id });
      await writeAudit(tx, { actor: current, ...audit, action: 'transfer', entity: 'site_assets', entityId: id, before: { projectId: a.projectId, custodian: from }, after: { projectId: body.toProjectId, custodian: to } });
      return view(tx, id, current);
    });
  });

  /** Hands an asset to another person or contractor at the same site. */
  app.post('/api/assets/:id/custody', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = assetCustodySchema.parse(req.body);
    const expected = assetActionExpectation(req);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const a = await lockAsset(tx, id);
      const current = await reviewedAssetAction(tx, a, req, expected, false);
      assertMayHandle(current, a.projectId);
      if (a.condition === 'written_off') throw writtenOff();
      await assertAssetEventDate(tx, a, body.date, 'custody', 'Handover');
      const from = await custodianName(tx, a.custodianType, a.custodianUserId, a.custodianContractorId).catch(() => null);
      const to = await custodianName(tx, body.custodianType, body.custodianUserId, body.custodianContractorId);
      await tx
        .update(siteAssets)
        .set({ custodianType: body.custodianType, custodianUserId: body.custodianType === 'user' ? body.custodianUserId! : null, custodianContractorId: body.custodianType === 'contractor' ? body.custodianContractorId! : null, updatedAt: nextAssetRevision() })
        .where(eq(siteAssets.id, id));
      await addEvent(tx, { assetId: id, event: 'custody', date: body.date, fromCustodian: from, toCustodian: to, qty: a.qty, note: body.note ?? null, createdBy: req.user.id });
      await writeAudit(tx, { actor: current, ...audit, action: 'custody', entity: 'site_assets', entityId: id, before: { custodian: from }, after: { custodian: to } });
      return view(tx, id, current);
    });
  });

  /** Reports a condition change (sent for repair, back in use, damaged). */
  app.post('/api/assets/:id/condition', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = assetConditionSchema.parse(req.body);
    const expected = assetActionExpectation(req);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const a = await lockAsset(tx, id);
      const current = await reviewedAssetAction(tx, a, req, expected, false);
      assertMayHandle(current, a.projectId);
      if (a.condition === 'written_off') throw writtenOff();
      await assertAssetEventDate(tx, a, body.date, 'condition', 'Condition report');
      if (a.condition === body.condition) throw new DomainError('NO_CHANGE', 422, `It is already ${ASSET_CONDITION_LABEL[a.condition].toLowerCase()}`);
      await tx.update(siteAssets).set({ condition: body.condition, updatedAt: nextAssetRevision() }).where(eq(siteAssets.id, id));
      await addEvent(tx, { assetId: id, event: 'condition', date: body.date, fromCondition: a.condition, toCondition: body.condition, qty: a.qty, note: body.note, createdBy: req.user.id });
      await writeAudit(tx, { actor: current, ...audit, action: 'condition', entity: 'site_assets', entityId: id, before: { condition: a.condition }, after: { condition: body.condition, note: body.note } });
      return view(tx, id, current);
    });
  });

  /** Starts a check-in (draft) of an asset at the user's site; the photo is attached next. */
  app.post('/api/assets/:id/verifications', { preHandler: site }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = assetVerificationCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const row = await app.db.transaction(async (tx) => {
      const a = await lockAsset(tx, id);
      assertProjectAccess(req.user, a.projectId);
      // Old forms have no transfer snapshot. They are safe only before the asset has
      // ever moved; an away-and-back transfer must also require a refreshed form.
      if (body.expectedTransferId === undefined && (a.transferRevision !== null || await hasTransferEvent(tx, a.id))) throw staleCheckIn();
      if ((body.expectedProjectId !== undefined && body.expectedProjectId !== a.projectId) || (body.expectedTransferId !== undefined && body.expectedTransferId !== (a.transferRevision ?? a.id))) throw staleCheckIn();
      if (a.condition === 'written_off') throw writtenOff();
      if (body.foundQty > a.qty) throw new DomainError('QTY_TOO_HIGH', 422, `The register holds ${a.qty} on ${a.tag}`);
      const [created] = await tx
        .insert(assetVerifications)
        .values({ assetId: id, projectId: a.projectId, transferRevision: a.transferRevision ?? a.id, foundQty: body.foundQty, condition: body.condition, note: body.note ?? null, lat: body.lat ?? null, lng: body.lng ?? null, accuracyM: body.accuracyM ?? null, createdBy: req.user.id })
        .returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'create', entity: 'asset_verifications', entityId: created!.id, after: created });
      return created!;
    });
    return reply.status(201).send(row);
  });

  app.post('/api/asset-verifications/:id/record', { preHandler: site }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await recordVerification(tx, id, req.user, audit);
      const [v] = await tx.select({ assetId: assetVerifications.assetId }).from(assetVerifications).where(eq(assetVerifications.id, id));
      return view(tx, v!.assetId, req.user);
    });
  });

  app.post('/api/asset-verifications/:id/discard', { preHandler: site }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { actor, audit } = actorAndAudit(req);
    const def = getDocType('asset_verification');
    const doc = await def.load(app.db, id);
    if (!doc) throw docNotFound();
    assertCanRead(def, req.user, doc);
    return app.db.transaction((tx) => transition(tx, 'asset_verification', id, 'discard', actor, undefined, { audit }));
  });

  // --- write-offs -----------------------------------------------------------------------------

  const writeoffView = async (tx: Tx, id: string, user: AuthUser) => {
    const [reference] = await tx.select({ assetId: assetWriteoffs.assetId, projectId: assetWriteoffs.projectId }).from(assetWriteoffs).where(eq(assetWriteoffs.id, id)).for('share');
    if (!reference) throw docNotFound();
    assertProjectAccess(user, reference.projectId);
    await tx.select({ id: siteAssets.id }).from(siteAssets).where(eq(siteAssets.id, reference.assetId)).for('share');
    const w = await getWriteoff(tx, id, user);
    return user.role === 'supervisor' ? withoutMoney(w) : withPeople(tx, w);
  };

  app.get('/api/asset-writeoffs', { preHandler: app.authenticate }, async (req) => {
    const q = writeoffQuery.parse(req.query);
    const sup = req.user.role === 'supervisor';
    const rows = await listWriteoffs(app.db, { ...q, projectIds: sup ? req.user.projectIds : undefined });
    return sup ? rows.map(withoutMoney) : rows;
  });

  app.get('/api/asset-writeoffs/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    return app.db.transaction(tx => writeoffView(tx, id, req.user));
  });

  app.post('/api/asset-writeoffs', { preHandler: site }, async (req, reply) => {
    const body = assetWriteoffCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction(async (tx) => {
      const a = await checkWriteoff(tx, body, req.user, true);
      const [row] = await tx
        .insert(assetWriteoffs)
        .values({ assetId: a.id, projectId: a.projectId, transferRevision: a.transferRevision ?? a.id, writeoffDate: body.writeoffDate, qty: body.qty, reason: body.reason, note: body.note, contractorId: body.contractorId ?? null, createdBy: req.user.id })
        .returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'create', entity: 'asset_writeoffs', entityId: row!.id, after: row });
      return writeoffView(tx, row!.id, req.user);
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/asset-writeoffs/:id', { preHandler: site }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = assetWriteoffPatchSchema.parse(req.body) as AssetWriteoffPatch;
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [w] = await tx.select().from(assetWriteoffs).where(eq(assetWriteoffs.id, id)).for('update');
      if (!w) throw docNotFound();
      if (w.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${w.status} write-off cannot be edited`);
      if (w.createdBy !== req.user.id) throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft write-off');
      await validateWriteoffSnapshot(tx, w, req.user.id);
      const merged: AssetWriteoffCreate = assetWriteoffCreateSchema.parse({ assetId: w.assetId, writeoffDate: w.writeoffDate, qty: w.qty, reason: w.reason, note: w.note, contractorId: w.contractorId, ...patch });
      await checkWriteoff(tx, merged, req.user);
      const [after] = await tx
        .update(assetWriteoffs)
        .set({ writeoffDate: merged.writeoffDate, qty: merged.qty, reason: merged.reason, note: merged.note, contractorId: merged.contractorId ?? null, updatedAt: new Date() })
        .where(eq(assetWriteoffs.id, id))
        .returning();
      await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'asset_writeoffs', entityId: id, before: w, after });
      return writeoffView(tx, id, req.user);
    });
  });

  workflowActionRoute(app, '/api/asset-writeoffs', 'asset_writeoff', writeoffView);
}


