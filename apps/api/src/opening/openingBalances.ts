import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { ERROR_MESSAGES, OPENING_SECTIONS, type DocStatus, type OpeningSection } from '@aghora/shared';
import { lockOpeningExclusive, OPENING_SOURCE_TYPE } from '../accounting/periods.js';
import { postEntry, reverseEntry, type Actor, type PostLine } from '../accounting/posting.js';
import { rupeesText } from '../alerts/text.js';
import { historyOf, registerDocType, type DocSummary, type WorkflowDoc } from '../approvals/workflow.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { journalEntries, openingBalanceRows, openingBalances } from '../db/schema/accounting.js';
import { DomainError } from '../errors.js';
import { assertOpeningBillsNotInApp } from './documents.js';

/**
 * Pass 11, 1.1: the firm's one opening document. Every amount that exists on the day the books
 * start is a row of a section; the sections are registered here by the module that owns them
 * (Group 1: cash and bank, old dues, partners, other ledgers; later groups: client stages, JV
 * tranches, site stock, assets). On approval the rows post as one journal dated the start day,
 * numbered OB/{fy}/{seq} inside the posting transaction. Debits must equal credits: there is no
 * "opening balance difference" ledger.
 */

export const DOC_TYPE = OPENING_SOURCE_TYPE;

export interface OpeningRowRecord {
  id: string;
  lineNo: number;
  accountId: string | null;
  partyId: string | null;
  projectId: string | null;
  debitPaise: number;
  creditPaise: number;
  docNo: string | null;
  docDate: string | null;
  ref: Record<string, unknown>;
  note: string | null;
}
export interface OpeningContext {
  openingId: string;
  asOf: string;
}
export interface OpeningSectionDef {
  key: OpeningSection;
  /** Shape of a row's `ref` (and any other rule on its own fields). */
  refSchema: z.ZodType;
  /**
   * In the save transaction, after the opening's row is locked and before `lines` checks the rows:
   * locks what that check reads, in the order its other writers lock it (re-review N-3).
   */
  lockForSave?(tx: Tx, rows: OpeningRowRecord[]): Promise<void>;
  /** Checks the rows without writing, and returns the journal lines they make (none for a row that moves no money). */
  lines(db: DbOrTx, rows: OpeningRowRecord[], ctx: OpeningContext): Promise<PostLine[]>;
  /** In the approval transaction, after postEntry (e.g. stock movements, the asset register). */
  onPosted?(tx: Tx, rows: OpeningRowRecord[], ctx: OpeningContext & { entryId: string; entryNo: string; actor: Actor }): Promise<void>;
  /** In the cancel transaction, after the reversal. May throw to refuse. */
  onCancelled?(tx: Tx, rows: OpeningRowRecord[], ctx: OpeningContext & { actor: Actor }): Promise<void>;
}

const sections = new Map<OpeningSection, OpeningSectionDef>();

/** Registers (or replaces) a section of the opening document. */
export function registerOpeningSection(def: OpeningSectionDef): void {
  sections.set(def.key, def);
}

/** The registered sections, in the order of OPENING_SECTIONS. */
export function openingSections(): OpeningSectionDef[] {
  return OPENING_SECTIONS.map((k) => sections.get(k)).filter((d): d is OpeningSectionDef => d !== undefined);
}

export function openingSection(key: string): OpeningSectionDef {
  const def = sections.get(key as OpeningSection);
  if (!def) throw new DomainError('OPENING_SECTION_UNKNOWN', 404, ERROR_MESSAGES.OPENING_SECTION_UNKNOWN);
  return def;
}

/** line_no keeps each section's rows apart: section index × 1000 + the row's place (1-based). */
export const lineNoOf = (section: OpeningSection, index: number) => OPENING_SECTIONS.indexOf(section) * 1000 + index + 1;

/** The rows of one opening, by section, in order. */
export async function openingRows(db: DbOrTx, openingId: string): Promise<Map<OpeningSection, OpeningRowRecord[]>> {
  const rows = await db.select().from(openingBalanceRows).where(eq(openingBalanceRows.openingId, openingId)).orderBy(asc(openingBalanceRows.lineNo));
  const out = new Map<OpeningSection, OpeningRowRecord[]>();
  for (const r of rows) {
    const key = r.section as OpeningSection;
    const list = out.get(key) ?? [];
    list.push({
      id: r.id,
      lineNo: r.lineNo,
      accountId: r.accountId,
      partyId: r.partyId,
      projectId: r.projectId,
      debitPaise: r.debitPaise,
      creditPaise: r.creditPaise,
      docNo: r.docNo,
      docDate: r.docDate,
      ref: r.ref ?? {},
      note: r.note,
    });
    out.set(key, list);
  }
  return out;
}

/** Every registered section's lines (each section checks its own rows). */
export async function openingLines(db: DbOrTx, openingId: string, asOf: string): Promise<PostLine[]> {
  const rows = await openingRows(db, openingId);
  const lines: PostLine[] = [];
  for (const def of openingSections()) lines.push(...(await def.lines(db, rows.get(def.key) ?? [], { openingId, asOf })));
  return lines;
}

/** 422 OPENING_EMPTY without a line; 422 OPENING_NOT_BALANCED, naming the difference, when debits and credits differ. */
export function assertOpeningBalanced(lines: PostLine[]): void {
  if (lines.length === 0) throw new DomainError('OPENING_EMPTY', 422, ERROR_MESSAGES.OPENING_EMPTY);
  const debit = lines.reduce((s, l) => s + (l.debitPaise ?? 0), 0);
  const credit = lines.reduce((s, l) => s + (l.creditPaise ?? 0), 0);
  if (debit !== credit) throw new DomainError('OPENING_NOT_BALANCED', 422, ERROR_MESSAGES.OPENING_NOT_BALANCED(rupeesText(Math.abs(debit - credit))));
}

/** 422 OPENING_AFTER_ENTRIES when a journal entry other than the opening's own is dated before `asOf`. */
export async function assertNoEarlierEntries(db: DbOrTx, asOf: string, ownEntryId?: string | null): Promise<void> {
  const [row] = await db
    .select({ first: sql<string | null>`min(${journalEntries.date})::text` })
    .from(journalEntries)
    .where(ownEntryId ? ne(journalEntries.id, ownEntryId) : undefined);
  if (row?.first && row.first < asOf) throw new DomainError('OPENING_AFTER_ENTRIES', 422, ERROR_MESSAGES.OPENING_AFTER_ENTRIES(dateText(row.first)));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-12-01 → 1 Dec 2026. */
export const dateText = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export type OpeningDoc = WorkflowDoc & { asOf: string };

const docColumns = {
  id: openingBalances.id,
  status: openingBalances.status,
  date: openingBalances.asOf,
  asOf: openingBalances.asOf,
  createdBy: openingBalances.createdBy,
  journalEntryId: openingBalances.journalEntryId,
};

const withProject = <T extends Omit<OpeningDoc, 'projectId'>>(row: T | undefined): (T & { projectId: null }) | null =>
  row ? { ...row, projectId: null } : null;

const amountSql = sql<number>`coalesce((select sum(r.debit_paise) from opening_balance_rows r where r.opening_id = "opening_balances"."id"), 0)::bigint`.mapWith(Number);

registerDocType<OpeningDoc>(DOC_TYPE, {
  table: openingBalances,
  postsToLedger: true,
  versioned: true,

  async load(db, id) {
    const [row] = await db.select(docColumns).from(openingBalances).where(eq(openingBalances.id, id));
    return withProject(row);
  },

  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(openingBalances).where(eq(openingBalances.id, id)).for('update');
    return withProject(row);
  },

  async beforeSubmit(tx, doc) {
    assertOpeningBalanced(await openingLines(tx, doc.id, doc.asOf));
  },

  async beforeApprove(tx, doc) {
    // Review C-1: postings in flight finish first and are seen here; later ones see the posted opening.
    await lockOpeningExclusive(tx);
    await assertNoEarlierEntries(tx, doc.asOf);
    // Re-review N-1: an old bill also in the app (posted, in approval or a draft) would count twice.
    await assertOpeningBillsNotInApp(tx, doc.id);
    assertOpeningBalanced(await openingLines(tx, doc.id, doc.asOf));
  },

  async post(tx, doc, actor) {
    const lines = await openingLines(tx, doc.id, doc.asOf);
    assertOpeningBalanced(lines);
    const posted = await postEntry(
      tx,
      { date: doc.asOf, narration: `Opening balances as on ${dateText(doc.asOf)}`, sourceType: DOC_TYPE, sourceId: doc.id, prefix: 'OB', lines },
      actor,
    );
    await tx.update(openingBalances).set({ postedAt: new Date() }).where(eq(openingBalances.id, doc.id));
    const rows = await openingRows(tx, doc.id);
    for (const def of openingSections()) {
      await def.onPosted?.(tx, rows.get(def.key) ?? [], { openingId: doc.id, asOf: doc.asOf, entryId: posted.entryId, entryNo: posted.entryNo, actor });
    }
    return posted;
  },

  /**
   * The owner cancels a posted opening only until something else posts (409 OPENING_IN_USE); then it
   * is corrected with a voucher. The reversal is dated the start day, and its month must be open.
   */
  async cancel(tx, doc, actor, reason) {
    if (!doc.journalEntryId) throw new Error(`Posted opening ${doc.id} has no journal entry`);
    const [own] = await tx.select({ createdAt: journalEntries.createdAt }).from(journalEntries).where(eq(journalEntries.id, doc.journalEntryId));
    const [later] = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(and(ne(journalEntries.id, doc.journalEntryId), gt(journalEntries.createdAt, own!.createdAt)))
      .limit(1);
    if (later) throw new DomainError('OPENING_IN_USE', 409, ERROR_MESSAGES.OPENING_IN_USE);
    await reverseEntry(tx, doc.journalEntryId, { date: doc.asOf, reason }, actor);
    const rows = await openingRows(tx, doc.id);
    for (const def of openingSections()) await def.onCancelled?.(tx, rows.get(def.key) ?? [], { openingId: doc.id, asOf: doc.asOf, actor });
  },

  // Supervisors never see an opening balance.
  canRead: (user) => user.role !== 'supervisor',

  async listByStatus(db, statuses): Promise<DocSummary[]> {
    const rows = await db
      .select({
        id: openingBalances.id,
        status: openingBalances.status,
        date: openingBalances.asOf,
        amountPaise: amountSql,
        createdBy: openingBalances.createdBy,
        createdAt: openingBalances.createdAt,
      })
      .from(openingBalances)
      .where(inArray(openingBalances.status, statuses));
    return rows.map((r) => ({ ...r, status: r.status as DocStatus, projectId: null, narration: `Opening balances as on ${dateText(r.date)}` }));
  },
});

/** The opening that is not cancelled (there is at most one), with its history, or null. */
export async function liveOpening(db: DbOrTx) {
  const [row] = await db.select().from(openingBalances).where(ne(openingBalances.status, 'cancelled')).orderBy(asc(openingBalances.createdAt)).limit(1);
  if (!row) return null;
  return { ...row, history: await historyOf(db, DOC_TYPE, row.id) };
}

/** The old bills and invoices of a posted opening (kept in documents.ts, which the dues readers import without the workflow). */
export { openingDocuments, type OpeningDocumentRow } from './documents.js';
