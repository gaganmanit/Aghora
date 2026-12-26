import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  SITE_IMPREST_ACCOUNT,
  VOUCHER_PREFIX,
  can,
  formatINR,
  siteCashRule,
  voucherAmountPaise,
  voucherCreateSchema,
  type DocStatus,
  type VoucherCreate,
  type VoucherLine,
  type VoucherPatch,
  type VoucherType,
} from '@aghora/shared';
import { postEntry, unassignedSiteCash, type Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { voucherLines, vouchers, type Voucher, type VoucherLineRow } from '../db/schema/vouchers.js';
import { DomainError, conflict } from '../errors.js';
import {
  attachmentsOf,
  hasAttachment,
  historyOf,
  registerDocType,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { nextRevision, revisionChanged } from '../db/revision.js';

const DOC_TYPE = 'voucher';

export interface VoucherEditExpectation {
  revision?: string;
  operatorId?: string;
}

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

const shapeError = (message: string) => new DomainError('VOUCHER_SHAPE', 422, message);
const unknownRef = (message: string) => new DomainError('UNKNOWN_REFERENCE', 422, message);
export const voucherNotFound = () => new DomainError('VOUCHER_NOT_FOUND', 404, 'Voucher not found');

type ShapeLine = Pick<VoucherLine, 'accountId' | 'partyId' | 'projectId' | 'debitPaise' | 'creditPaise'>;

/**
 * Checks references and the cash/bank shape of a voucher type: payment credits exactly one
 * cash/bank line (and debits none), receipt debits exactly one (and credits none), contra
 * is all cash/bank, journal has no cash/bank line. 422 VOUCHER_SHAPE / UNKNOWN_REFERENCE.
 */
export async function assertVoucherShape(
  db: DbOrTx,
  v: { type: VoucherType; projectId?: string | null; lines: readonly ShapeLine[] },
): Promise<void> {
  const accountIds = [...new Set(v.lines.map((l) => l.accountId))];
  const found = await db
    .select({ id: accounts.id, isCashBank: accounts.isCashBank, systemKey: accounts.systemKey })
    .from(accounts)
    .where(inArray(accounts.id, accountIds));
  const cashBank = new Map(found.map((a) => [a.id, a.isCashBank]));
  const siteCashId = found.find((a) => a.systemKey === SITE_IMPREST_ACCOUNT)?.id;
  v.lines.forEach((l, i) => {
    if (!cashBank.has(l.accountId)) throw unknownRef(`Line ${i + 1}: unknown account`);
  });
  const partyIds = [...new Set(v.lines.map((l) => l.partyId).filter((p): p is string => !!p))];
  if (partyIds.length > 0) {
    const n = (await db.select({ id: parties.id }).from(parties).where(inArray(parties.id, partyIds))).length;
    if (n !== partyIds.length) throw unknownRef('Unknown party');
  }
  const projectIds = [
    ...new Set([v.projectId, ...v.lines.map((l) => l.projectId)].filter((p): p is string => !!p)),
  ];
  if (projectIds.length > 0) {
    const n = (await db.select({ id: projects.id }).from(projects).where(inArray(projects.id, projectIds))).length;
    if (n !== projectIds.length) throw unknownRef('Unknown project');
  }

  const cash = v.lines.filter((l) => cashBank.get(l.accountId));
  const cashDebits = cash.filter((l) => (l.debitPaise ?? 0) > 0).length;
  const cashCredits = cash.length - cashDebits;
  switch (v.type) {
    case 'payment':
      if (cashCredits !== 1 || cashDebits !== 0) {
        throw shapeError('A payment credits exactly one cash or bank account and debits none');
      }
      break;
    case 'receipt':
      if (cashDebits !== 1 || cashCredits !== 0) {
        throw shapeError('A receipt debits exactly one cash or bank account and credits none');
      }
      break;
    case 'contra':
      if (cash.length !== v.lines.length) throw shapeError('Every line of a contra voucher is a cash or bank account');
      break;
    case 'journal':
      // The one journal with cash lines moves site cash between sites, or onto a site (I-1).
      if (cash.length > 0 && !(siteCashId && v.lines.every((l) => l.accountId === siteCashId))) {
        throw shapeError('A journal voucher has no cash or bank lines; use payment, receipt or contra');
      }
      break;
  }
  if (siteCashId) {
    // Review I-1: every line on site cash (1160) names a site, so each site's cash adds up.
    const rule = siteCashRule(v.lines.map((l) => ({ ...l, onSiteCash: l.accountId === siteCashId })), v.projectId);
    if (rule.problem) throw new DomainError('SITE_CASH_NEEDS_SITE', 422, ERROR_MESSAGES.SITE_CASH_NEEDS_SITE);
    if (rule.unassignedCreditPaise > 0) {
      const unassigned = await unassignedSiteCash(db, siteCashId);
      if (rule.unassignedCreditPaise > unassigned) {
        throw new DomainError('SITE_CASH_ASSIGN_MORE', 422, ERROR_MESSAGES.SITE_CASH_ASSIGN_MORE(formatINR(Math.max(unassigned, 0))));
      }
    }
  }
}

function lineDto(l: VoucherLineRow) {
  return {
    accountId: l.accountId,
    partyId: l.partyId,
    projectId: l.projectId,
    debitPaise: l.debitPaise,
    creditPaise: l.creditPaise,
    narration: l.narration,
  };
}

async function linesOf(db: DbOrTx, voucherId: string): Promise<VoucherLineRow[]> {
  return db.select().from(voucherLines).where(eq(voucherLines.voucherId, voucherId)).orderBy(asc(voucherLines.lineNo));
}

/** A voucher with its lines, attachments and workflow history. */
export async function getVoucher(db: DbOrTx, id: string) {
  const [v] = await db.select().from(vouchers).where(eq(vouchers.id, id));
  if (!v) throw voucherNotFound();
  const lines = await linesOf(db, id);
  const files = await attachmentsOf(db, DOC_TYPE, id);
  const history = await historyOf(db, DOC_TYPE, id);
  return { ...v, amountPaise: voucherAmountPaise(lines), lines: lines.map(lineDto), attachments: files, history };
}

export type VoucherDetail = Awaited<ReturnType<typeof getVoucher>>;

// Spelled out: drizzle drops table qualifiers in single-table selects, which would bind
// "id" inside the subquery to voucher_lines.id.
const amountSql = sql<number>`coalesce((select sum(vl.debit_paise) from voucher_lines vl where vl.voucher_id = "vouchers"."id"), 0)::bigint`.mapWith(
  Number,
);

/** Vouchers (without lines), newest first. */
export async function listVouchers(db: DbOrTx, filter: { status?: DocStatus; type?: VoucherType }) {
  const conds: Array<SQL | undefined> = [
    filter.status ? eq(vouchers.status, filter.status) : undefined,
    filter.type ? eq(vouchers.type, filter.type) : undefined,
  ];
  return db
    .select({
      id: vouchers.id,
      type: vouchers.type,
      date: vouchers.date,
      narration: vouchers.narration,
      projectId: vouchers.projectId,
      instrumentRef: vouchers.instrumentRef,
      status: vouchers.status,
      docNo: vouchers.docNo,
      journalEntryId: vouchers.journalEntryId,
      createdBy: vouchers.createdBy,
      createdAt: vouchers.createdAt,
      updatedAt: vouchers.updatedAt,
      amountPaise: amountSql,
    })
    .from(vouchers)
    .where(and(...conds))
    .orderBy(desc(vouchers.date), desc(vouchers.createdAt));
}

async function insertLines(tx: Tx, voucherId: string, lines: readonly VoucherLine[]): Promise<void> {
  await tx.insert(voucherLines).values(
    lines.map((l, i) => ({
      voucherId,
      lineNo: i + 1,
      accountId: l.accountId,
      partyId: l.partyId ?? null,
      projectId: l.projectId ?? null,
      debitPaise: l.debitPaise ?? 0,
      creditPaise: l.creditPaise ?? 0,
      narration: l.narration ?? null,
    })),
  );
}

/** Pass 8, 1.1: a cheque or UTR number belongs on money moving through cash or bank only. */
function assertInstrument(v: { type: VoucherType; instrumentRef?: string | null }): void {
  if (v.type === 'journal' && v.instrumentRef) {
    throw new DomainError('INSTRUMENT_NOT_FOR_JOURNAL', 422, ERROR_MESSAGES.INSTRUMENT_NOT_FOR_JOURNAL);
  }
}

/** Creates a draft voucher (already parsed with voucherCreateSchema) after checking its shape. */
/**
 * Review M-1: a payment to suppliers or contractors (Dr Sundry Creditors, 2110) takes each party's
 * row lock first, as Pay on a bill does, so the two queue and the second sees the first waiting.
 * NO KEY UPDATE, so foreign-key checks of other journal lines for the party still pass.
 */
async function lockCreditorParties(tx: Tx, input: Pick<VoucherCreate, 'type' | 'lines'>): Promise<void> {
  if (input.type !== 'payment') return;
  const partyIds = [...new Set(input.lines.filter((l) => l.partyId && (l.debitPaise ?? 0) > 0).map((l) => l.partyId!.toLowerCase()))].sort();
  if (partyIds.length === 0) return;
  const [creditors] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '2110'));
  if (!creditors || !input.lines.some((l) => l.accountId === creditors.id && l.partyId)) return;
  await tx.select({ id: parties.id }).from(parties).where(inArray(parties.id, partyIds)).orderBy(asc(parties.id)).for('no key update');
}

/** Dr on 2110 for the party on payment vouchers not yet approved (draft, submitted or verified), less `excludeId`'s. */
export async function waitingPayments(db: DbOrTx, partyId: string, excludeId?: string): Promise<number> {
  const [creditors] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.systemKey, '2110'));
  if (!creditors) return 0;
  const [row] = await db
    .select({ paise: sql<number>`coalesce(sum(${voucherLines.debitPaise} - ${voucherLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .where(
      and(
        eq(vouchers.type, 'payment'),
        inArray(vouchers.status, ['draft', 'submitted', 'verified']),
        eq(voucherLines.accountId, creditors.id),
        eq(voucherLines.partyId, partyId),
        excludeId ? sql`${vouchers.id} <> ${excludeId}` : undefined,
      ),
    );
  return Math.max(0, row?.paise ?? 0);
}

export async function createVoucher(
  tx: Tx,
  input: VoucherCreate,
  actor: Actor,
  audit: AuditInfo = {},
  payable?: { kind: 'purchase_bill' | 'ra_bill' | 'work_order_advance'; id: string },
): Promise<VoucherDetail> {
  assertInstrument(input);
  await assertVoucherShape(tx, input);
  await lockCreditorParties(tx, input);
  const [row] = await tx
    .insert(vouchers)
    .values({
      type: input.type,
      date: input.date,
      narration: input.narration,
      projectId: input.projectId ?? null,
      instrumentRef: input.instrumentRef ?? null,
      payableKind: payable?.kind ?? null,
      payableId: payable?.id ?? null,
      createdBy: actor.id,
    })
    .returning();
  await insertLines(tx, row!.id, input.lines);
  const after = await getVoucher(tx, row!.id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'vouchers', entityId: row!.id, after: snapshot(after) });
  return after;
}

function snapshot(v: VoucherDetail) {
  const { attachments: _files, history: _history, ...rest } = v;
  return rest;
}

/** Edits a draft voucher (creator only; 409 NOT_EDITABLE once submitted). `lines` replaces all lines. */
export async function updateVoucher(
  tx: Tx,
  id: string,
  patch: VoucherPatch,
  actor: Actor,
  audit: AuditInfo = {},
  expected: VoucherEditExpectation = {},
): Promise<VoucherDetail> {
  const [locked] = await tx.select().from(vouchers).where(eq(vouchers.id, id)).for('update');
  if (!locked) throw voucherNotFound();
  if (locked.status !== 'draft') {
    throw new DomainError('NOT_EDITABLE', 409, `A ${locked.status} voucher cannot be edited`);
  }
  if (expected.operatorId !== undefined && expected.operatorId.toLowerCase() !== actor.id.toLowerCase()) {
    throw conflict('VOUCHER_OPERATOR_CHANGED');
  }
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (!can(current.role, 'vouchers.create')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to edit vouchers.');
  if (locked.createdBy !== actor.id) {
    throw new DomainError('FORBIDDEN', 403, 'Only the creator can edit a draft voucher');
  }
  if (revisionChanged(expected.revision, locked.updatedAt)) {
    throw conflict('VOUCHER_CHANGED');
  }
  actor = { id: actor.id, role: current.role };
  const before = await getVoucher(tx, id);
  const merged = voucherCreateSchema.parse({
    type: before.type,
    date: before.date,
    narration: before.narration,
    projectId: before.projectId,
    instrumentRef: before.instrumentRef,
    lines: before.lines.map((l) => ({
      accountId: l.accountId,
      partyId: l.partyId,
      projectId: l.projectId,
      ...(l.debitPaise > 0 ? { debitPaise: l.debitPaise } : { creditPaise: l.creditPaise }),
      narration: l.narration,
    })),
    ...patch,
  });
  assertInstrument(merged);
  await assertVoucherShape(tx, merged);
  await tx
    .update(vouchers)
    .set({
      type: merged.type,
      date: merged.date,
      narration: merged.narration,
      projectId: merged.projectId ?? null,
      instrumentRef: merged.instrumentRef ?? null,
      updatedAt: nextRevision(vouchers.updatedAt),
    })
    .where(eq(vouchers.id, id));
  if (patch.lines) {
    await tx.delete(voucherLines).where(eq(voucherLines.voucherId, id));
    await insertLines(tx, id, merged.lines);
  }
  const after = await getVoucher(tx, id);
  await writeAudit(tx, {
    actor,
    ...audit,
    action: 'update',
    entity: 'vouchers',
    entityId: id,
    before: snapshot(before),
    after: snapshot(after),
  });
  return after;
}

export type VoucherDoc = WorkflowDoc & Pick<Voucher, 'type' | 'narration'>;

/**
 * Checks other modules hang on vouchers (registered when they load), e.g. retention held for
 * a defects liability period, a commission's payment, an advance's GST. Each may throw a
 * DomainError to refuse the step.
 */
export interface VoucherGuard {
  /**
   * Runs before a workflow step locks the voucher's row, so a module can lock other rows first
   * and keep one lock order (e.g. a work-in-progress journal before its reversal, review N-1).
   */
  lockBefore?(tx: Tx, voucherId: string): Promise<void>;
  beforeSubmit?(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]): Promise<void>;
  beforeApprove?(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[]): Promise<void>;
  beforeCancel?(tx: Tx, doc: VoucherDoc, lines: VoucherLineRow[], actor: Actor): Promise<void>;
  /** Once the voucher is cancelled (a posted one reversed) or discarded (a draft); may throw to refuse. */
  onCancelled?(tx: Tx, doc: VoucherDoc, actor: Actor): Promise<void>;
}
const voucherGuards: VoucherGuard[] = [];
export function registerVoucherGuard(guard: VoucherGuard): void {
  voucherGuards.push(guard);
}

const docColumns = {
  id: vouchers.id,
  status: vouchers.status,
  date: vouchers.date,
  projectId: vouchers.projectId,
  createdBy: vouchers.createdBy,
  journalEntryId: vouchers.journalEntryId,
  type: vouchers.type,
  narration: vouchers.narration,
};

const ATTACHMENT_TYPES: readonly VoucherType[] = ['payment', 'receipt'];

registerDocType<VoucherDoc>(DOC_TYPE, {
  table: vouchers,
  postsToLedger: true,
  versioned: true,

  async load(db, id) {
    const [row] = await db.select(docColumns).from(vouchers).where(eq(vouchers.id, id));
    return row ?? null;
  },

  async loadForUpdate(tx, id) {
    for (const g of voucherGuards) await g.lockBefore?.(tx, id);
    const [row] = await tx.select(docColumns).from(vouchers).where(eq(vouchers.id, id)).for('update');
    return row ?? null;
  },

  async beforeSubmit(tx, doc) {
    const lines = await linesOf(tx, doc.id);
    await assertVoucherShape(tx, { type: doc.type, projectId: doc.projectId, lines });
    if (ATTACHMENT_TYPES.includes(doc.type) && !(await hasAttachment(tx, DOC_TYPE, doc.id))) {
      throw new DomainError('ATTACHMENT_REQUIRED', 422, `Attach the bill or receipt before submitting a ${doc.type} voucher`);
    }
    for (const g of voucherGuards) await g.beforeSubmit?.(tx, doc, lines);
  },

  async beforeApprove(tx, doc) {
    const lines = await linesOf(tx, doc.id);
    for (const g of voucherGuards) await g.beforeApprove?.(tx, doc, lines);
  },

  async beforeCancel(tx, doc, actor) {
    const lines = await linesOf(tx, doc.id);
    for (const g of voucherGuards) await g.beforeCancel?.(tx, doc, lines, actor);
  },

  async onCancelled(tx, doc, actor) {
    for (const g of voucherGuards) await g.onCancelled?.(tx, doc, actor);
  },

  async post(tx, doc, actor) {
    const lines = await linesOf(tx, doc.id);
    return postEntry(
      tx,
      {
        date: doc.date,
        narration: doc.narration,
        sourceType: `${doc.type}_voucher`,
        sourceId: doc.id,
        prefix: VOUCHER_PREFIX[doc.type],
        lines: lines.map((l) => {
          // A line without its own project takes the voucher's.
          const projectId = l.projectId ?? doc.projectId;
          return {
            accountId: l.accountId,
            ...(l.partyId ? { partyId: l.partyId } : {}),
            ...(projectId ? { projectId } : {}),
            debitPaise: l.debitPaise,
            creditPaise: l.creditPaise,
          };
        }),
      },
      actor,
    );
  },

  // Supervisors never see vouchers in Release 1.
  canRead: (user) => user.role !== 'supervisor',

  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: vouchers.id,
        status: vouchers.status,
        date: vouchers.date,
        amountPaise: amountSql,
        narration: vouchers.narration,
        projectId: vouchers.projectId,
        createdBy: vouchers.createdBy,
        createdAt: vouchers.createdAt,
      })
      .from(vouchers)
      .where(inArray(vouchers.status, statuses));
  },
});
