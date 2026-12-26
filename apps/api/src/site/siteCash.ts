import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  ACTIONS,
  DOC_STATUSES,
  ERROR_MESSAGES,
  LABOUR_ADVANCES_ACCOUNT,
  OWN_SPENDS_ACCOUNT,
  SITE_CASH_HEADS,
  SITE_CASH_KIND_LABEL,
  SITE_CASH_PREFIX,
  SITE_IMPREST_ACCOUNT,
  siteCashCreateSchema,
  siteCashPatchSchema,
  type DocStatus,
  type SiteCashCreate,
  type SiteCashPatch,
  TRADE_LABEL,
  type Trade,
} from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, unassignedSiteCash } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  getDocType,
  hasAttachment,
  historyOf,
  mayRead,
  registerDocType,
  todayIst,
  transition,
  withPeople,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { nextRevision, revisionChanged, ifMatchRevision } from '../db/revision.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { siteCashEntries } from '../db/schema/site.js';
import { items } from '../db/schema/procurement.js';
import { jobTradesOf } from './tasks.js';
import { users } from '../db/schema/identity.js';
import { getSetting } from '../masters/settings.js';
import { DomainError, conflict } from '../errors.js';
import { actorAndAudit, loadItems } from '../procurement/common.js';
import { lockRequest, requestFingerprint } from './requestIds.js';

/**
 * Pass 8, 3.7: site cash. A supervisor records what was paid from the site's imprest (1160):
 * a spend to one of four heads (with a photo of the bill), or kharchi to a labourer, which is an
 * advance (1150) that the wage sheet's Pay sets off. A manager checks it and the owner or the
 * accountant approves, which posts it through `postEntry` (series SC, gapless, period locks).
 * A supervisor reads only their own sites, and of money sees only the cash held at those sites.
 */
const DOC_TYPE = 'site_cash';
type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

const idParams = z.object({ id: z.string().uuid() });
const actionParams = z.object({ id: z.string().uuid(), action: z.enum(ACTIONS) });
const actionBody = z.object({ comment: z.string().trim().max(500).nullish() }).passthrough();
const listQuery = z.object({ status: z.enum(DOC_STATUSES).optional(), projectId: z.string().uuid().optional() });

/** The heads a site spend may go to, in code order. */
export async function siteCashHeads(db: DbOrTx) {
  return db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(inArray(accounts.systemKey, [...SITE_CASH_HEADS]))
    .orderBy(accounts.code);
}

/**
 * Cash at the site: the balance of the Site Imprest (1160) lines tagged with the project. Every 1160
 * line names a site (I-1). With `asOf`, only entries dated on or before it (Pass 10 review M-1: a
 * count dated in the past is checked against the books on its own date).
 */
export async function cashHeld(db: DbOrTx, projectId: string, asOf?: string): Promise<number> {
  const imprest = await systemAccount(db, SITE_IMPREST_ACCOUNT);
  const dated = asOf ? sql`${journalLines.entryId} in (select e.id from journal_entries e where e.date <= ${asOf}::date)` : undefined;
  const [row] = await db
    .select({ paise: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .where(and(eq(journalLines.accountId, imprest.id), eq(journalLines.projectId, projectId), dated));
  return Number(row?.paise ?? 0);
}

/**
 * Pass 11, 3.7: how far the site's cash falls below zero once the spends and kharchi not yet
 * approved are taken from it (`cashHeld` less every entry still draft, submitted or verified), or 0.
 * The spend still saves; the form and the site cash page say "Cash short ₹x. The office gives a float."
 */
export async function cashShortPaise(db: DbOrTx, projectId: string): Promise<number> {
  const [waiting] = await db
    .select({ paise: sql<string>`coalesce(sum(${siteCashEntries.amountPaise}), 0)::text` })
    .from(siteCashEntries)
    .where(and(eq(siteCashEntries.projectId, projectId), eq(siteCashEntries.paidFrom, 'site_cash'), inArray(siteCashEntries.status, ['draft', 'submitted', 'verified'])));
  return Math.max(0, Number(waiting?.paise ?? 0) - (await cashHeld(db, projectId)));
}

/**
 * Pass 11, 3.7: whether the site has been given cash: a debit on Site Imprest for it. Review M-7: an
 * entry that was reversed (a cancelled float, or a cancelled opening) and a reversal itself do not
 * count. The posted opening's site cash does: it is cash the site holds.
 */
export async function floatGiven(db: DbOrTx, projectId: string): Promise<boolean> {
  const imprest = await systemAccount(db, SITE_IMPREST_ACCOUNT);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and(
        eq(journalLines.accountId, imprest.id),
        eq(journalLines.projectId, projectId),
        sql`${journalLines.debitPaise} > 0`,
        sql`${journalEntries.reversalOf} is null`,
        sql`not exists (select 1 from journal_entries r where r.reversal_of = ${journalEntries.id})`,
      ),
    );
  return (row?.n ?? 0) > 0;
}

async function checkEntry(db: DbOrTx, input: SiteCashCreate, user: AuthUser) {
  assertProjectAccess(user, input.projectId);
  const [p] = await db.select({ status: projects.status, code: projects.code }).from(projects).where(eq(projects.id, input.projectId));
  if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (p.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, `${p.code} is closed`);
  if (input.date > todayIst()) throw new DomainError('BAD_DATE', 422, 'Site cash cannot be dated in the future');
  const spend = input.kind === 'spend';
  if (spend !== !!input.accountId || spend === !!input.labourPartyId) throw new DomainError('SITE_CASH_KIND', 422, ERROR_MESSAGES.SITE_CASH_KIND);
  if (spend) {
    const heads = await siteCashHeads(db);
    if (!heads.some((h) => h.id === input.accountId)) throw new DomainError('SITE_CASH_HEAD', 422, ERROR_MESSAGES.SITE_CASH_HEAD);
  } else {
    const [party] = await db.select({ type: parties.type, active: parties.active }).from(parties).where(eq(parties.id, input.labourPartyId!));
    if (!party || party.type !== 'labour' || !party.active) throw new DomainError('SITE_CASH_LABOURER', 422, ERROR_MESSAGES.SITE_CASH_LABOURER);
  }
  // Pass 12, 3.8: what a spend bought. Kharchi buys nothing; an item comes with its quantity; the trade is the job's.
  if (!spend && (input.itemId || input.itemQty || input.trade)) throw new DomainError('SITE_CASH_KHARCHI_ITEM', 422, ERROR_MESSAGES.SITE_CASH_KHARCHI_ITEM);
  if (!!input.itemId !== !!input.itemQty) throw new DomainError('SITE_CASH_ITEM_QTY', 422, ERROR_MESSAGES.SITE_CASH_ITEM_QTY);
  if (input.itemId) await loadItems(db, [input.itemId]);
  if (input.trade && !(await jobTradesOf(db, input.projectId)).includes(input.trade as Trade)) {
    throw new DomainError('TRADE_NOT_ON_JOB', 422, ERROR_MESSAGES.TRADE_NOT_ON_JOB);
  }
  // Pass 13, 1.2: a spend paid from the supervisor's own UPI, when the firm allows it, with its UTR.
  if (input.paidFrom === 'own_upi') {
    if (!(await ownUpiAllowed(db))) throw new DomainError('OWN_UPI_OFF', 422, ERROR_MESSAGES.OWN_UPI_OFF);
    if (!spend) throw new DomainError('OWN_UPI_SPEND_ONLY', 422, ERROR_MESSAGES.OWN_UPI_SPEND_ONLY);
    if (!input.upiRef?.trim()) throw new DomainError('UPI_REF_REQUIRED', 422, ERROR_MESSAGES.UPI_REF_REQUIRED);
  }
}

/** Pass 13, 1.2: `site.own_upi_allowed` (true unless the owner turns it off). */
export async function ownUpiAllowed(db: DbOrTx): Promise<boolean> {
  return (await getSetting<boolean | null>(db, 'site.own_upi_allowed').catch(() => true)) !== false;
}

/** Pass 13, 1.2: how an entry is paid as stored: own UPI keeps its UTR; site cash has none. */
const paidFields = (input: SiteCashCreate) =>
  input.paidFrom === 'own_upi' ? { paidFrom: 'own_upi' as const, upiRef: input.upiRef!.trim() } : { paidFrom: 'site_cash' as const, upiRef: null };

/** Pass 12, 3.8: the bought-item fields of an entry as stored (none on kharchi). */
const boughtFields = (input: SiteCashCreate) => ({
  itemId: input.kind === 'spend' ? (input.itemId?.toLowerCase() ?? null) : null,
  itemQty: input.kind === 'spend' ? (input.itemQty ?? null) : null,
  trade: input.kind === 'spend' ? ((input.trade as Trade | null | undefined) ?? null) : null,
});

const columns = {
  id: siteCashEntries.id,
  docNo: siteCashEntries.docNo,
  projectId: siteCashEntries.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  date: siteCashEntries.date,
  kind: siteCashEntries.kind,
  accountId: siteCashEntries.accountId,
  headCode: accounts.code,
  headName: accounts.name,
  labourPartyId: siteCashEntries.labourPartyId,
  labourName: parties.name,
  amountPaise: siteCashEntries.amountPaise,
  note: siteCashEntries.note,
  // Pass 12, 3.8: what the spend bought.
  itemId: siteCashEntries.itemId,
  itemName: items.name,
  itemUom: items.uom,
  itemQty: siteCashEntries.itemQty,
  trade: siteCashEntries.trade,
  // Pass 13, 1.2: how it was paid, and the voucher repaying an own-UPI spend.
  paidFrom: siteCashEntries.paidFrom,
  upiRef: siteCashEntries.upiRef,
  repaidByVoucherId: siteCashEntries.repaidByVoucherId,
  status: siteCashEntries.status,
  journalEntryId: siteCashEntries.journalEntryId,
  createdBy: siteCashEntries.createdBy,
  createdAt: siteCashEntries.createdAt,
  updatedAt: siteCashEntries.updatedAt,
  photoCount: sql<number>`(select count(*)::int from attachments a where a.doc_type = 'site_cash' and a.doc_id = "site_cash_entries"."id")`,
};

function selectEntries(db: DbOrTx) {
  return db
    .select(columns)
    .from(siteCashEntries)
    .innerJoin(projects, eq(projects.id, siteCashEntries.projectId))
    .leftJoin(accounts, eq(accounts.id, siteCashEntries.accountId))
    .leftJoin(parties, eq(parties.id, siteCashEntries.labourPartyId))
    .leftJoin(items, eq(items.id, siteCashEntries.itemId));
}

export async function getSiteCash(db: DbOrTx, id: string) {
  const [row] = await selectEntries(db).where(eq(siteCashEntries.id, id));
  if (!row) throw docNotFound();
  return { ...row, attachments: await attachmentsOf(db, DOC_TYPE, id), history: await historyOf(db, DOC_TYPE, id) };
}
export type SiteCashDetail = Awaited<ReturnType<typeof getSiteCash>>;

/**
 * Review M-5: the day's site cash like this entry, for the office's 40A(3) warning. Kharchi: to the
 * same labourer on the date at any site. A spend: to the same head at the same site on the date
 * (the shop is not recorded, so the office judges whether it was one person). Cancelled entries
 * are left out.
 */
export async function siteCashDay(db: DbOrTx, e: { kind: string; date: string; projectId: string; accountId: string | null; labourPartyId: string | null }) {
  const same =
    e.kind === 'kharchi'
      ? and(eq(siteCashEntries.kind, 'kharchi'), eq(siteCashEntries.labourPartyId, e.labourPartyId!))
      : and(eq(siteCashEntries.kind, 'spend'), eq(siteCashEntries.projectId, e.projectId), eq(siteCashEntries.accountId, e.accountId!));
  const [row] = await db
    .select({ totalPaise: sql<number>`coalesce(sum(${siteCashEntries.amountPaise}), 0)::bigint`.mapWith(Number), entries: sql<number>`count(*)::int` })
    .from(siteCashEntries)
    .where(and(same, eq(siteCashEntries.date, e.date), eq(siteCashEntries.paidFrom, 'site_cash'), sql`${siteCashEntries.status} <> 'cancelled'`));
  return { totalPaise: row?.totalPaise ?? 0, entries: row?.entries ?? 0 };
}

export async function listSiteCash(db: DbOrTx, f: { status?: DocStatus; projectId?: string; projectIds?: string[] }) {
  if (f.projectIds?.length === 0) return [];
  const conds: Array<SQL | undefined> = [
    f.status ? eq(siteCashEntries.status, f.status) : undefined,
    f.projectId ? eq(siteCashEntries.projectId, f.projectId) : undefined,
    f.projectIds ? inArray(siteCashEntries.projectId, f.projectIds) : undefined,
  ];
  return selectEntries(db)
    .where(and(...conds))
    .orderBy(desc(siteCashEntries.date), desc(siteCashEntries.createdAt));
}

/**
 * Pass 13, 1.1: with a request id (the phone's outbox), a resend of the same body returns the first
 * entry with `replayed: true`; another body under the same id is refused (SITE_CASH_REQUEST_CHANGED).
 */
export async function createSiteCash(tx: Tx, input: SiteCashCreate, user: AuthUser, audit: AuditInfo = {}) {
  const { requestId, ...fields } = input;
  let fingerprint: string | null = null;
  if (requestId) {
    assertProjectAccess(user, input.projectId);
    fingerprint = requestFingerprint(user.id, fields);
    await lockRequest(tx, 'site_cash_request', user.id, requestId);
    const [first] = await tx
      .select({ id: siteCashEntries.id, fingerprint: siteCashEntries.requestFingerprint, projectId: siteCashEntries.projectId })
      .from(siteCashEntries)
      .where(and(eq(siteCashEntries.createdBy, user.id), eq(siteCashEntries.requestId, requestId)));
    if (first) {
      if (first.fingerprint !== fingerprint) throw conflict('SITE_CASH_REQUEST_CHANGED');
      return { ...(await getSiteCash(tx, first.id)), cashShortPaise: await cashShortPaise(tx, first.projectId), replayed: true as boolean | undefined };
    }
  }
  await checkEntry(tx, input, user);
  const [row] = await tx
    .insert(siteCashEntries)
    .values({
      requestId: requestId ?? null,
      requestFingerprint: fingerprint,
      projectId: input.projectId,
      date: input.date,
      kind: input.kind,
      accountId: input.kind === 'spend' ? input.accountId! : null,
      labourPartyId: input.kind === 'kharchi' ? input.labourPartyId! : null,
      amountPaise: input.amountPaise,
      note: input.note || null,
      ...boughtFields(input),
      ...paidFields(input),
      createdBy: user.id,
    })
    .returning({ id: siteCashEntries.id });
  const after = await getSiteCash(tx, row!.id);
  await writeAudit(tx, { actor: user, ...audit, action: 'create', entity: 'site_cash_entries', entityId: row!.id, after });
  // Pass 11, 3.7: the spend saves as before; the answer says how short the site's cash is now.
  return { ...after, cashShortPaise: await cashShortPaise(tx, input.projectId), replayed: requestId ? false : undefined };
}

/**
 * Pass 12, 3.8: what posted cash spends bought on a project, by trade and item (read by the job's
 * money, 4.7), marked "Bought in cash, not in stock". It writes no stock movement and no journal
 * line: the spend's own entry is as it always was.
 */
export async function cashPurchasesByTrade(db: DbOrTx, projectId: string) {
  const rows = await db
    .select({
      trade: siteCashEntries.trade,
      itemId: siteCashEntries.itemId,
      itemName: items.name,
      uom: items.uom,
      qty: sql<string>`sum(${siteCashEntries.itemQty})::numeric(14,3)::text`,
      paise: sql<number>`sum(${siteCashEntries.amountPaise})::bigint`.mapWith(Number),
    })
    .from(siteCashEntries)
    .innerJoin(items, eq(items.id, siteCashEntries.itemId))
    .where(and(eq(siteCashEntries.projectId, projectId), eq(siteCashEntries.kind, 'spend'), eq(siteCashEntries.status, 'posted')))
    .groupBy(siteCashEntries.trade, siteCashEntries.itemId, items.name, items.uom)
    .orderBy(siteCashEntries.trade, items.name);
  return rows.map((r) => ({ ...r, label: r.trade ? TRADE_LABEL[r.trade as Trade] : 'Not assigned', note: 'Bought in cash, not in stock' as const }));
}

export async function updateSiteCash(tx: Tx, id: string, patch: SiteCashPatch, user: AuthUser, audit: AuditInfo = {}, expectedRevision?: string) {
  const [locked] = await tx.select().from(siteCashEntries).where(eq(siteCashEntries.id, id)).for('update');
  if (!locked || (user.role === 'supervisor' && !user.projectIds.includes(locked.projectId))) throw docNotFound();
  if (locked.status !== 'draft') throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} site cash entry cannot be edited`);
  if (locked.createdBy !== user.id) throw new DomainError('FORBIDDEN', 403, 'Only the person who recorded it can edit a draft');
  if (revisionChanged(expectedRevision, locked.updatedAt)) throw conflict('SITE_CASH_CHANGED');
  const merged = siteCashCreateSchema.parse({
    projectId: locked.projectId,
    date: locked.date,
    kind: locked.kind,
    accountId: locked.accountId,
    labourPartyId: locked.labourPartyId,
    amountPaise: locked.amountPaise,
    note: locked.note,
    itemId: locked.itemId,
    itemQty: locked.itemQty,
    trade: locked.trade,
    paidFrom: locked.paidFrom,
    upiRef: locked.upiRef,
    ...patch,
  });
  // Switching the kind drops the other kind's field.
  if (patch.kind === 'spend' && patch.labourPartyId === undefined) merged.labourPartyId = null;
  if (patch.kind === 'kharchi' && patch.accountId === undefined) merged.accountId = null;
  // Pass 12, 3.8: kharchi buys nothing, so switching to it drops what was bought.
  if (patch.kind === 'kharchi') {
    if (patch.itemId === undefined) merged.itemId = null;
    if (patch.itemQty === undefined) merged.itemQty = null;
    if (patch.trade === undefined) merged.trade = null;
  }
  await checkEntry(tx, merged, user);
  const before = await getSiteCash(tx, id);
  await tx
    .update(siteCashEntries)
    .set({
      projectId: merged.projectId,
      date: merged.date,
      kind: merged.kind,
      accountId: merged.accountId ?? null,
      labourPartyId: merged.labourPartyId ?? null,
      amountPaise: merged.amountPaise,
      note: merged.note || null,
      ...boughtFields(merged),
      ...paidFields(merged),
      updatedAt: nextRevision(siteCashEntries.updatedAt),
    })
    .where(eq(siteCashEntries.id, id));
  const after = await getSiteCash(tx, id);
  await writeAudit(tx, { actor: user, ...audit, action: 'update', entity: 'site_cash_entries', entityId: id, before, after });
  return after;
}

type SiteCashDoc = WorkflowDoc & { docNo: string | null };
const docColumns = {
  id: siteCashEntries.id,
  status: siteCashEntries.status,
  date: siteCashEntries.date,
  projectId: siteCashEntries.projectId,
  createdBy: siteCashEntries.createdBy,
  journalEntryId: siteCashEntries.journalEntryId,
  docNo: siteCashEntries.docNo,
};

const narrationSql = sql<string>`case when "site_cash_entries"."paid_from" = 'own_upi'
  then 'Own UPI spend at ' || ${projects.code} || ': ' || coalesce(${accounts.name}, '') || coalesce(' (' || "site_cash_entries"."note" || ')', '')
  when "site_cash_entries"."kind" = 'spend'
  then 'Site cash at ' || ${projects.code} || ': ' || coalesce(${accounts.name}, '') || coalesce(' (' || "site_cash_entries"."note" || ')', '')
  else 'Kharchi at ' || ${projects.code} || ' to ' || coalesce(${parties.name}, '') end`;

registerDocType<SiteCashDoc>(DOC_TYPE, {
  table: siteCashEntries as never,
  postsToLedger: true,
  versioned: true,
  async load(db, id) {
    const [r] = await db.select(docColumns).from(siteCashEntries).where(eq(siteCashEntries.id, id));
    return r ?? null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select(docColumns).from(siteCashEntries).where(eq(siteCashEntries.id, id)).for('update');
    return r ?? null;
  },
  /** A spend needs a photo of the bill or slip; kharchi to a labourer does not. */
  async beforeSubmit(tx, doc) {
    const [e] = await tx.select({ kind: siteCashEntries.kind }).from(siteCashEntries).where(eq(siteCashEntries.id, doc.id));
    if (e?.kind === 'spend' && !(await hasAttachment(tx, DOC_TYPE, doc.id))) throw new DomainError('PHOTO_REQUIRED', 422, ERROR_MESSAGES.SITE_CASH_PHOTO);
  },
  /** A spend: Dr the head, Cr 1160, both for the site. Kharchi: Dr 1150 for the labourer, Cr 1160. */
  async post(tx, doc, actor) {
    const [e] = await tx.select().from(siteCashEntries).where(eq(siteCashEntries.id, doc.id));
    const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, e!.projectId));
    // Pass 13, 1.2: an own-UPI spend is owed to the person who paid it (2175), not paid from the site's cash.
    const credit = e!.paidFrom === 'own_upi' ? await systemAccount(tx, OWN_SPENDS_ACCOUNT) : await systemAccount(tx, SITE_IMPREST_ACCOUNT);
    let debit: { accountId: string; partyId?: string; projectId: string; debitPaise: number };
    let narration: string;
    if (e!.kind === 'spend' && e!.paidFrom === 'own_upi') {
      const [head] = await tx.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, e!.accountId!));
      const [payer] = await tx.select({ name: users.name }).from(users).where(eq(users.id, e!.createdBy));
      debit = { accountId: e!.accountId!, projectId: e!.projectId, debitPaise: e!.amountPaise };
      narration = `Site spend at ${project!.code} paid by ${payer!.name} from own UPI (ref ${e!.upiRef}): ${head!.name}${e!.note ? ` (${e!.note})` : ''}`;
    } else if (e!.kind === 'spend') {
      const [head] = await tx.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, e!.accountId!));
      debit = { accountId: e!.accountId!, projectId: e!.projectId, debitPaise: e!.amountPaise };
      narration = `Site cash at ${project!.code}: ${head!.name}${e!.note ? ` (${e!.note})` : ''}`;
    } else {
      const [labour] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, e!.labourPartyId!));
      debit = { accountId: (await systemAccount(tx, LABOUR_ADVANCES_ACCOUNT)).id, partyId: e!.labourPartyId!, projectId: e!.projectId, debitPaise: e!.amountPaise };
      narration = `${SITE_CASH_KIND_LABEL.kharchi} at ${project!.code} to ${labour!.name}${e!.note ? ` (${e!.note})` : ''}`;
    }
    const posted = await postEntry(
      tx,
      {
        date: e!.date,
        prefix: SITE_CASH_PREFIX,
        sourceType: DOC_TYPE,
        sourceId: e!.id,
        narration: narration.slice(0, 500),
        lines: [debit, { accountId: credit.id, projectId: e!.projectId, creditPaise: e!.amountPaise }],
      },
      actor,
    );
    return posted;
  },
  canRead: () => true,
  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: siteCashEntries.id,
        status: siteCashEntries.status,
        date: siteCashEntries.date,
        amountPaise: siteCashEntries.amountPaise,
        narration: narrationSql,
        projectId: siteCashEntries.projectId,
        createdBy: siteCashEntries.createdBy,
        createdAt: siteCashEntries.createdAt,
      })
      .from(siteCashEntries)
      .innerJoin(projects, eq(projects.id, siteCashEntries.projectId))
      .leftJoin(accounts, eq(accounts.id, siteCashEntries.accountId))
      .leftJoin(parties, eq(parties.id, siteCashEntries.labourPartyId))
      .where(inArray(siteCashEntries.status, statuses));
  },
});

/** A supervisor off the site gets 404, so other sites' entries are not even confirmed to exist. */
function assertSeesSite(user: AuthUser, projectId: string) {
  if (user.role === 'supervisor' && !user.projectIds.includes(projectId)) throw docNotFound();
}

export async function siteCashRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('site_cash.record')];
  const view = (db: DbOrTx, id: string) => getSiteCash(db, id).then((d) => withPeople(db, d));

  app.get('/api/site-cash', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    return listSiteCash(app.db, { ...q, projectIds: req.user.role === 'supervisor' ? req.user.projectIds : undefined });
  });

  /** The site's entries, the cash held there and the heads a spend may go to (office, and the site's supervisors). */
  app.get('/api/projects/:id/site-cash', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    assertSeesSite(req.user, id);
    const [project] = await app.db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(eq(projects.id, id));
    if (!project) throw docNotFound();
    const body = {
      project,
      cashHeldPaise: await cashHeld(app.db, id),
      // Pass 11, 3.7: cash short once the entries waiting are approved, and whether the site has ever had a float.
      cashShortPaise: await cashShortPaise(app.db, id),
      floatGiven: await floatGiven(app.db, id),
      heads: await siteCashHeads(app.db),
      entries: await listSiteCash(app.db, { projectId: id }),
      // Pass 13, 1.2: whether the spend form offers "Paid from: My own UPI".
      ownUpiAllowed: await ownUpiAllowed(app.db),
    };
    if (req.user.role === 'supervisor') return body;
    // Review I-1: the office also sees cash on 1160 that names no site, to assign it with a journal.
    const imprest = await systemAccount(app.db, SITE_IMPREST_ACCOUNT);
    return { ...body, siteCashAccountId: imprest.id, unassignedPaise: await unassignedSiteCash(app.db, imprest.id) };
  });

  app.get('/api/site-cash/:id', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const doc = await getDocType(DOC_TYPE).load(app.db, id);
    if (!doc || !mayRead(getDocType(DOC_TYPE), req.user, doc)) throw docNotFound();
    const body = await view(app.db, id);
    if (req.user.role === 'supervisor') return body;
    return { ...body, cashDay: await siteCashDay(app.db, body) };
  });

  app.post('/api/site-cash', { preHandler: writers }, async (req, reply) => {
    const body = siteCashCreateSchema.parse(req.body);
    const created = await app.db.transaction(async (tx) => {
      const saved = await createSiteCash(tx, body, req.user, actorAndAudit(req).audit);
      return { ...(await view(tx, saved.id)), cashShortPaise: saved.cashShortPaise, ...(saved.replayed === undefined ? {} : { replayed: saved.replayed }) };
    });
    // Pass 13, 1.1: a resend from the outbox answers 200 with the first entry.
    return reply.status(created.replayed ? 200 : 201).send(created);
  });

  app.patch('/api/site-cash/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = siteCashPatchSchema.parse(req.body);
    const expected = req.headers['if-match'] === undefined ? undefined : ifMatchRevision.parse(req.headers['if-match']);
    return app.db.transaction(async (tx) => {
      await updateSiteCash(tx, id, patch, req.user, actorAndAudit(req).audit, expected);
      return view(tx, id);
    });
  });

  app.post('/api/site-cash/:id/:action', { preHandler: app.authenticate }, async (req) => {
    const { id, action } = actionParams.parse(req.params);
    const body = actionBody.parse(req.body ?? {});
    const def = getDocType(DOC_TYPE);
    const doc = await def.load(app.db, id);
    if (!doc || !mayRead(def, req.user, doc)) throw docNotFound();
    return app.db.transaction(async (tx) => {
      const { actor, audit } = actorAndAudit(req);
      await transition(tx, DOC_TYPE, id, action, actor, body.comment ?? undefined, { audit });
      return view(tx, id);
    });
  });
}
