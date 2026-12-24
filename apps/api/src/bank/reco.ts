import { createHash } from 'node:crypto';
import { aliasedTable, and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { detectPreset, BANK_PRESETS, mapStatement, parseCsv, voucherCreateSchema, type BankLineStatus, type ColumnMapping } from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { bankStatementLines, bankStatements } from '../db/schema/bank.js';
import { vouchers } from '../db/schema/vouchers.js';
import { auditLog } from '../db/schema/documents.js';
import { DomainError, conflict } from '../errors.js';
import { createVoucher } from '../vouchers/service.js';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText, rupeesText } from '../alerts/text.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;
export interface BankLineExpected {
  operatorId: string;
  accountId: string;
  status: BankLineStatus;
  voucherId: string | null;
  journalLineId: string | null;
}
const normalizedId = (id: string | null) => id?.toLowerCase() ?? null;
function assertBankOperator(actor: Actor, expectedId?: string) {
  if (expectedId && expectedId.toLowerCase() !== actor.id) throw conflict('BANK_OPERATOR_CHANGED');
}
const BANK_GROUP_CODE = '1120';

const lineNotFound = () => new DomainError('BANK_LINE_NOT_FOUND', 404, 'Statement line not found');

/** Bank ledgers (accounts under 1120 Bank Accounts) with their book balance and reconciliation state. */
export async function bankAccounts(db: DbOrTx) {
  const parent = aliasedTable(accounts, 'parent');
  const rows = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, active: accounts.active })
    .from(accounts)
    .innerJoin(parent, eq(parent.id, accounts.parentId))
    .where(and(eq(parent.systemKey, BANK_GROUP_CODE), eq(accounts.isGroup, false), eq(accounts.isCashBank, true)))
    .orderBy(asc(accounts.code));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const balances = await db
    .select({ accountId: journalLines.accountId, net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .where(inArray(journalLines.accountId, ids))
    .groupBy(journalLines.accountId);
  const stats = await db
    .select({
      accountId: bankStatementLines.accountId,
      lines: sql<number>`count(*)::int`,
      unmatched: sql<number>`(count(*) filter (where ${bankStatementLines.status} in ('unmatched', 'voucher_pending')))::int`,
      lastDate: sql<string | null>`max(${bankStatementLines.date})::text`,
    })
    .from(bankStatementLines)
    .where(inArray(bankStatementLines.accountId, ids))
    .groupBy(bankStatementLines.accountId);
  const bal = new Map(balances.map((b) => [b.accountId, b.net]));
  const st = new Map(stats.map((s) => [s.accountId, s]));
  return rows.map((r) => ({
    ...r,
    bookBalancePaise: bal.get(r.id) ?? 0,
    statementLines: st.get(r.id)?.lines ?? 0,
    unreconciledLines: st.get(r.id)?.unmatched ?? 0,
    lastStatementDate: st.get(r.id)?.lastDate ?? null,
  }));
}

async function assertBankAccount(db: DbOrTx, accountId: string) {
  const parent = aliasedTable(accounts, 'parent');
  const [row] = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .innerJoin(parent, eq(parent.id, accounts.parentId))
    .where(and(eq(accounts.id, accountId), eq(parent.systemKey, BANK_GROUP_CODE), eq(accounts.isGroup, false)));
  if (!row) throw new DomainError('NOT_A_BANK_ACCOUNT', 422, 'Choose a bank ledger (an account under 1120 Bank Accounts)');
  return row;
}

/** Parses a CSV with the given mapping (or the preset detected from its headers). */
export function previewStatement(content: string, mapping?: ColumnMapping) {
  const rows = parseCsv(content);
  const preset = detectPreset(rows);
  const used = mapping ?? (preset ? BANK_PRESETS[preset].mapping : null);
  const headerGuess = rows.find((r) => r.filter((c) => c.trim()).length >= 3) ?? [];
  if (!used) {
    return { preset: null, mapping: null, headers: headerGuess, lines: [], errors: [{ rowNo: 0, message: 'Bank layout not recognised: map the columns' }], ignored: 0, sample: rows.slice(0, 12) };
  }
  const m = mapStatement(rows, used);
  return {
    preset,
    mapping: used,
    headers: m.headerRow >= 0 ? rows[m.headerRow]! : headerGuess,
    lines: m.lines,
    errors: m.errors,
    ignored: m.ignored,
    sample: rows.slice(0, 12),
  };
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Imports a statement: every parsed line, except lines already imported for this account from
 * an overlapping statement (same date, amount, reference and narration; repeats within one
 * file are told apart by their order).
 */
export async function importStatement(tx: Tx, input: { accountId: string; content: string; mapping: ColumnMapping; fileName?: string }, actor: Actor, audit: AuditInfo = {}) {
  await assertBankAccount(tx, input.accountId);
  const m = mapStatement(parseCsv(input.content), input.mapping);
  if (m.headerRow < 0) throw new DomainError('STATEMENT_FORMAT', 422, m.errors[0]?.message ?? 'Could not read the statement');
  if (m.lines.length === 0) throw new DomainError('STATEMENT_EMPTY', 422, 'No transactions found in the file with this mapping');
  const seen = new Map<string, number>();
  const withPrint = m.lines.map((l) => {
    const base = `${l.date}|${l.amountPaise}|${norm(l.ref ?? '')}|${norm(l.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...l, fingerprint: createHash('sha256').update(`${base}#${n}`).digest('hex').slice(0, 40) };
  });
  const dates = m.lines.map((l) => l.date).sort();
  const descending = m.lines.length > 1 && m.lines[0]!.date > m.lines[m.lines.length - 1]!.date;
  const closing = descending ? m.lines[0]!.balancePaise : m.lines[m.lines.length - 1]!.balancePaise;
  const [st] = await tx
    .insert(bankStatements)
    .values({
      accountId: input.accountId,
      fileName: input.fileName ?? null,
      mapping: input.mapping,
      fromDate: dates[0]!,
      toDate: dates[dates.length - 1]!,
      lineCount: 0,
      closingBalancePaise: closing,
      importedBy: actor.id,
    })
    .returning();
  const inserted = await tx
    .insert(bankStatementLines)
    .values(
      withPrint.map((l) => ({
        statementId: st!.id,
        accountId: input.accountId,
        rowNo: l.rowNo,
        date: l.date,
        description: l.description,
        ref: l.ref,
        amountPaise: l.amountPaise,
        balancePaise: l.balancePaise,
        fingerprint: l.fingerprint,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: bankStatementLines.id });
  const duplicates = withPrint.length - inserted.length;
  const [saved] = await tx.update(bankStatements).set({ lineCount: inserted.length, duplicateCount: duplicates }).where(eq(bankStatements.id, st!.id)).returning();
  await writeAudit(tx, { actor, ...audit, action: 'import', entity: 'bank_statements', entityId: st!.id, after: { ...saved, errors: m.errors.length } });
  return { statement: saved!, imported: inserted.length, duplicates, errors: m.errors, ignored: m.ignored };
}

/** Journal lines of entries that were reversed, or that reverse another: they cancel out and never reach the bank. */
const notReversedPair = (je: typeof journalEntries) =>
  and(isNull(je.reversalOf), sql`not exists (select 1 from journal_entries r where r.reversal_of = ${je.id})`);

/** Book lines (journal lines on the bank ledger) with their entry and whether they are reconciled. */
export async function bookLines(db: DbOrTx, f: { accountId: string; from?: string; to?: string; unmatchedOnly?: boolean; amountPaise?: number; journalLineId?: string }) {
  const conds: Array<SQL | undefined> = [
    eq(journalLines.accountId, f.accountId),
    f.journalLineId ? eq(journalLines.id, f.journalLineId) : undefined,
    notReversedPair(journalEntries),
    f.from ? gte(journalEntries.date, f.from) : undefined,
    f.to ? lte(journalEntries.date, f.to) : undefined,
    f.amountPaise !== undefined ? sql`${journalLines.debitPaise} - ${journalLines.creditPaise} = ${f.amountPaise}` : undefined,
    f.unmatchedOnly ? sql`not exists (select 1 from bank_statement_lines b where b.journal_line_id = ${journalLines.id})` : undefined,
  ];
  return db
    .select({
      journalLineId: journalLines.id,
      entryId: journalEntries.id,
      entryNo: journalEntries.entryNo,
      date: journalEntries.date,
      narration: journalEntries.narration,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      /** Pass 8, 1.1: the voucher's cheque or UTR number, when the entry is a voucher's. */
      instrumentRef: sql<string | null>`(select v.instrument_ref from vouchers v where v.journal_entry_id = ${journalEntries.id})`,
      amountPaise: sql<number>`(${journalLines.debitPaise} - ${journalLines.creditPaise})::bigint`.mapWith(Number),
      counterparty: sql<string | null>`(select p.name from journal_lines o join parties p on p.id = o.party_id where o.entry_id = ${journalEntries.id} and o.id <> ${journalLines.id} limit 1)`,
      statementLineId: sql<string | null>`(select b.id from bank_statement_lines b where b.journal_line_id = ${journalLines.id})`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(...conds))
    .orderBy(asc(journalEntries.date), asc(journalEntries.entryNo));
}

/** Statement lines of an account with the book entry each is matched to and any voucher raised for it. */
export async function statementLines(db: DbOrTx, f: { accountId: string; status?: string; from?: string; to?: string }) {
  return db
    .select({
      id: bankStatementLines.id,
      statementId: bankStatementLines.statementId,
      date: bankStatementLines.date,
      description: bankStatementLines.description,
      ref: bankStatementLines.ref,
      amountPaise: bankStatementLines.amountPaise,
      balancePaise: bankStatementLines.balancePaise,
      status: bankStatementLines.status,
      matchMethod: bankStatementLines.matchMethod,
      matchedAt: bankStatementLines.matchedAt,
      journalLineId: bankStatementLines.journalLineId,
      entryNo: journalEntries.entryNo,
      entryDate: journalEntries.date,
      entryNarration: journalEntries.narration,
      voucherId: bankStatementLines.voucherId,
      voucherStatus: vouchers.status,
      ignoreReason: bankStatementLines.ignoreReason,
    })
    .from(bankStatementLines)
    .leftJoin(journalLines, eq(journalLines.id, bankStatementLines.journalLineId))
    .leftJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(vouchers, eq(vouchers.id, bankStatementLines.voucherId))
    .where(
      and(
        eq(bankStatementLines.accountId, f.accountId),
        f.status ? eq(bankStatementLines.status, f.status) : undefined,
        f.from ? gte(bankStatementLines.date, f.from) : undefined,
        f.to ? lte(bankStatementLines.date, f.to) : undefined,
      ),
    )
    .orderBy(desc(bankStatementLines.date), desc(bankStatementLines.rowNo));
}

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * Whether the statement reference (cheque / UTR number) shows up in the book entry: it equals
 * the voucher's cheque or UTR number (Pass 8, 1.1), or appears in the entry number or narration.
 */
function refHit(ref: string | null, description: string, book: { entryNo: string; narration: string; instrumentRef: string | null }): boolean {
  // Review M-13: a bank prints cheque 123456 as 0123456, so leading zeros are dropped on both sides.
  const noZeros = (s: string) => norm(s).replace(/^0+/, '');
  const instrument = noZeros(book.instrumentRef ?? '');
  if (instrument) {
    const words = [ref ?? '', ...(ref ?? '').split(/[\s/:-]+/), ...description.split(/[\s/:-]+/)].map(noZeros);
    if (noZeros(ref ?? '') === instrument || words.some((t) => t.length >= 5 && t === instrument)) return true;
  }
  const hay = norm(`${book.entryNo} ${book.narration}`);
  const tokens = [ref ?? '', ...description.split(/[\s/:-]+/)].map(norm).filter((t) => t.length >= 5 && /\d/.test(t));
  return tokens.some((t) => hay.includes(t.replace(/^0+/, '')));
}

/**
 * Matches statement lines to book lines of the same amount (same sign) within the date window.
 * A line with one candidate, or one clearly best candidate (its reference found in the entry,
 * or the closest date), is matched; ties are left for the user. Lines with a voucher raised for
 * them match that voucher's entry once it is approved.
 */
export async function autoMatch(tx: Tx, accountId: string, dateWindowDays: number, actor: Actor, audit: AuditInfo = {}, expectedOperatorId?: string) {
  assertBankOperator(actor, expectedOperatorId);
  await assertBankAccount(tx, accountId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bank:${accountId.toLowerCase()}`}))`);
  const open = await tx
    .select()
    .from(bankStatementLines)
    .where(and(eq(bankStatementLines.accountId, accountId), inArray(bankStatementLines.status, ['unmatched', 'voucher_pending'])))
    .orderBy(asc(bankStatementLines.date), asc(bankStatementLines.id)).for('update');
  const books = await bookLines(tx, { accountId, unmatchedOnly: true });
  const used = new Set<string>();
  const now = new Date();
  let matched = 0;
  let ambiguous = 0;
  for (const line of open) {
    let pick: (typeof books)[number] | undefined;
    if (line.voucherId) {
      pick = books.find((b) => !used.has(b.journalLineId) && b.sourceId === line.voucherId && b.amountPaise === line.amountPaise);
      if (!pick) continue;
    } else {
      const cands = books
        .filter((b) => !used.has(b.journalLineId) && b.amountPaise === line.amountPaise && dayDiff(b.date, line.date) <= dateWindowDays)
        .map((b) => ({ b, score: (refHit(line.ref, line.description, b) ? 100 : 0) - dayDiff(b.date, line.date) }))
        .sort((x, y) => y.score - x.score);
      if (cands.length === 0) continue;
      if (cands.length > 1 && cands[0]!.score === cands[1]!.score) {
        ambiguous++;
        continue;
      }
      pick = cands[0]!.b;
    }
    // Cancellation takes NO KEY UPDATE on the original entry. SHARE waits for
    // that decision, then a new read excludes a committed reversal. If matching
    // wins first, cancellation remains a later explicit correction/unmatch.
    const current = await lockBookCandidate(tx, accountId, pick);
    if (!current || current.statementLineId) continue;
    pick = current;
    used.add(pick.journalLineId);
    await tx
      .update(bankStatementLines)
      .set({ status: 'matched', journalLineId: pick.journalLineId, matchMethod: 'auto', matchedBy: actor.id, matchedAt: now })
      .where(eq(bankStatementLines.id, line.id));
    matched++;
  }
  await writeAudit(tx, { actor, ...audit, action: 'auto_match', entity: 'bank_statement_lines', entityId: accountId, after: { matched, ambiguous, dateWindowDays } });
  return { matched, ambiguous, remaining: open.length - matched };
}

async function lockLineRow(tx: Tx, id: string) {
  const [line] = await tx.select().from(bankStatementLines).where(eq(bankStatementLines.id, id)).for('update');
  if (!line) throw lineNotFound();
  return line;
}

/** Every reconciliation writer takes bank scope before any statement row. */
async function lockLine(tx: Tx, id: string, actor: Actor, expected?: BankLineExpected) {
  assertBankOperator(actor, expected?.operatorId);
  const [scope] = await tx.select({ account: bankStatementLines.accountId }).from(bankStatementLines).where(eq(bankStatementLines.id, id));
  if (!scope) throw lineNotFound();
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bank:${scope.account}`}))`);
  const line = await lockLineRow(tx, id);
  if (line.accountId !== scope.account || (expected && (normalizedId(expected.accountId) !== line.accountId || expected.status !== line.status
    || normalizedId(expected.voucherId) !== line.voucherId || normalizedId(expected.journalLineId) !== line.journalLineId))) {
    throw conflict('BANK_LINK_CHANGED');
  }
  return line;
}

async function lockBookCandidate(tx: Tx, accountId: string, candidate: Awaited<ReturnType<typeof bookLines>>[number]) {
  await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.id, candidate.entryId)).for('share');
  // A point read avoids rescanning the whole bank ledger for every batch candidate.
  const [current] = await bookLines(tx, { accountId, journalLineId: candidate.journalLineId });
  return current;
}

/** Reconciles a statement line with a book line by hand (same account and amount; neither already matched). */
export async function manualMatch(tx: Tx, id: string, journalLineId: string, actor: Actor, audit: AuditInfo = {}, expected?: BankLineExpected) {
  const line = await lockLine(tx, id, actor, expected);
  if (line.status === 'matched') throw new DomainError('ALREADY_MATCHED', 409, 'This line is already matched; unmatch it first');
  const [candidate] = await bookLines(tx, { accountId: line.accountId, journalLineId });
  if (!candidate) throw new DomainError('BOOK_LINE_NOT_FOUND', 422, 'That entry is not on this bank ledger');
  const book = await lockBookCandidate(tx, line.accountId, candidate);
  if (!book) throw conflict('BOOK_LINE_CHANGED');
  if (line.voucherId && book.sourceId !== line.voucherId) {
    throw new DomainError('BANK_VOUCHER_LINKED', 409, 'This statement line has its own voucher. Match that voucher, or cancel and release it before choosing another entry.');
  }
  if (book.statementLineId) throw new DomainError('BOOK_LINE_MATCHED', 409, 'That entry is already matched to another statement line');
  if (book.amountPaise !== line.amountPaise) {
    throw new DomainError('AMOUNT_MISMATCH', 422, 'The amounts differ; only an entry of the same amount and direction can be matched');
  }
  const [after] = await tx
    .update(bankStatementLines)
    .set({ status: 'matched', journalLineId, matchMethod: 'manual', matchedBy: actor.id, matchedAt: new Date(), ignoreReason: null })
    .where(eq(bankStatementLines.id, id))
    .returning();
  await writeAudit(tx, { actor, ...audit, action: 'match', entity: 'bank_statement_lines', entityId: id, before: line, after });
  return after!;
}

/** A cancelled bank voucher stays in the accounts. Release only the exact pending link shown to the reconciler. */
export async function releaseCancelledVoucher(
  tx: Tx, id: string, input: { voucherId: string; expectedOperatorId: string }, actor: Actor, audit: AuditInfo = {},
) {
  if (input.expectedOperatorId.toLowerCase() !== actor.id) {
    throw conflict('BANK_OPERATOR_CHANGED');
  }
  const [scope] = await tx.select({ account: bankStatementLines.accountId }).from(bankStatementLines).where(eq(bankStatementLines.id, id));
  if (!scope) throw lineNotFound();
  // Serialize against auto-match before locking a single statement line.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bank:${scope.account}`}))`);
  const line = await lockLineRow(tx, id);
  const voucherId = input.voucherId.toLowerCase();
  if (line.status === 'unmatched' && !line.voucherId && !line.journalLineId) {
    // A repeated request is safe only for this user's previous release of this voucher.
    const [prior] = await tx.select({ id: auditLog.id }).from(auditLog).where(and(
      eq(auditLog.entity, 'bank_statement_lines'), eq(auditLog.entityId, line.id), eq(auditLog.actorId, actor.id),
      eq(auditLog.action, 'release_cancelled_voucher'), sql`${auditLog.before}->>'voucherId' = ${voucherId}`,
    )).limit(1);
    if (prior) return line;
  }
  if (line.accountId !== scope.account || line.status !== 'voucher_pending' || line.voucherId !== voucherId || line.journalLineId) {
    throw conflict('BANK_LINK_CHANGED');
  }
  const [voucher] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, voucherId)).for('share');
  if (voucher?.status !== 'cancelled') {
    throw new DomainError('BANK_VOUCHER_ACTIVE', 409, 'Only a cancelled voucher can be released from this statement line.');
  }
  const [after] = await tx.update(bankStatementLines).set({ status: 'unmatched', voucherId: null })
    .where(eq(bankStatementLines.id, id)).returning();
  await writeAudit(tx, { actor, ...audit, action: 'release_cancelled_voucher', entity: 'bank_statement_lines', entityId: line.id, before: line, after });
  return after!;
}

export async function unmatch(tx: Tx, id: string, actor: Actor, audit: AuditInfo = {}, expected?: BankLineExpected) {
  const line = await lockLine(tx, id, actor, expected);
  if (line.status !== 'matched' && line.status !== 'ignored') throw new DomainError('NOT_MATCHED', 409, 'This line is not matched');
  const [after] = await tx
    .update(bankStatementLines)
    .set({ status: line.voucherId ? 'voucher_pending' : 'unmatched', journalLineId: null, matchMethod: null, matchedBy: null, matchedAt: null, ignoreReason: null })
    .where(eq(bankStatementLines.id, id))
    .returning();
  await writeAudit(tx, { actor, ...audit, action: line.status === 'ignored' ? 'unignore' : 'unmatch', entity: 'bank_statement_lines', entityId: id, before: line, after });
  return after!;
}

/** Leaves a line out of the reconciliation (e.g. an opening-balance row) with a reason. */
export async function ignoreLine(tx: Tx, id: string, reason: string, actor: Actor, audit: AuditInfo = {}, expected?: BankLineExpected) {
  const line = await lockLine(tx, id, actor, expected);
  if (line.status !== 'unmatched') throw new DomainError('NOT_UNMATCHED', 409, 'Only an unmatched line can be set aside');
  const [after] = await tx.update(bankStatementLines).set({ status: 'ignored', ignoreReason: reason }).where(eq(bankStatementLines.id, id)).returning();
  await writeAudit(tx, { actor, ...audit, action: 'ignore', entity: 'bank_statement_lines', entityId: id, before: line, after });
  return after!;
}

/**
 * Raises a draft payment (money out) or receipt (money in) voucher for a line the books do not
 * have yet (bank charges, interest, a direct credit). It goes through maker-checker like any
 * voucher; once approved, auto-match pairs it with the line.
 */
export async function voucherFromLine(
  tx: Tx,
  id: string,
  input: { accountId: string; partyId?: string | null; projectId?: string | null; narration: string; expected?: BankLineExpected },
  actor: Actor,
  audit: AuditInfo = {},
) {
  const line = await lockLine(tx, id, actor, input.expected);
  if (line.status !== 'unmatched') throw new DomainError('NOT_UNMATCHED', 409, 'A voucher can only be raised for an unmatched line');
  const [other] = await tx.select({ isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.accountId));
  if (!other) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown account');
  if (other.isCashBank) throw new DomainError('USE_CONTRA', 422, 'For a transfer between cash and bank accounts, raise a contra voucher from Vouchers');
  const amount = Math.abs(line.amountPaise);
  const bank = { accountId: line.accountId, ...(line.amountPaise > 0 ? { debitPaise: amount } : { creditPaise: amount }) };
  const counter = {
    accountId: input.accountId,
    partyId: input.partyId ?? null,
    projectId: input.projectId ?? null,
    ...(line.amountPaise > 0 ? { creditPaise: amount } : { debitPaise: amount }),
  };
  const v = await createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: line.amountPaise > 0 ? 'receipt' : 'payment',
      date: line.date,
      narration: input.narration,
      projectId: input.projectId ?? null,
      lines: line.amountPaise > 0 ? [bank, counter] : [counter, bank],
    }),
    actor,
    audit,
  );
  const [after] = await tx.update(bankStatementLines).set({ status: 'voucher_pending', voucherId: v.id }).where(eq(bankStatementLines.id, id)).returning();
  await writeAudit(tx, { actor, ...audit, action: 'raise_voucher', entity: 'bank_statement_lines', entityId: id, before: line, after });
  return { line: after!, voucherId: v.id };
}

/**
 * Bank reconciliation statement as of a date: balance as per books, less entries not yet
 * through the bank (cheques issued not presented, deposits not credited), plus bank-only
 * items (charges, interest, direct credits) = balance as per bank, compared with the
 * statement's own running balance on that date.
 */
export async function reconciliationStatement(db: DbOrTx, accountId: string, asOf: string) {
  const account = await assertBankAccount(db, accountId);
  const [bal] = await db
    .select({ net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.accountId, accountId), lte(journalEntries.date, asOf)));
  const bookBalance = bal?.net ?? 0;

  const books = await bookLines(db, { accountId, to: asOf });
  const stmt = await statementLines(db, { accountId, to: asOf });
  const stmtDateOf = new Map((await statementLines(db, { accountId })).map((s) => [s.id, s.date]));
  // A book line is "through the bank" by asOf only if matched to a statement line dated by asOf.
  const bookOnly = books.filter((b) => !b.statementLineId || (stmtDateOf.get(b.statementLineId) ?? '9999') > asOf);
  const bankOnly = stmt.filter((s) => (s.status === 'unmatched' || s.status === 'voucher_pending') || (s.status === 'matched' && (s.entryDate ?? '') > asOf));

  const unpresented = bookOnly.filter((b) => b.amountPaise < 0);
  const uncredited = bookOnly.filter((b) => b.amountPaise > 0);
  const bankDebits = bankOnly.filter((s) => s.amountPaise < 0);
  const bankCredits = bankOnly.filter((s) => s.amountPaise > 0);
  const sum = (rows: Array<{ amountPaise: number }>) => rows.reduce((t, r) => t + r.amountPaise, 0);
  const computedBank = bookBalance - sum(bookOnly) + sum(bankOnly);

  const lastWithBalance = stmt.find((s) => s.balancePaise !== null);
  const statementBalance = lastWithBalance?.balancePaise ?? null;
  return {
    account,
    asOf,
    bookBalancePaise: bookBalance,
    unpresentedPayments: { totalPaise: -sum(unpresented), items: unpresented },
    uncreditedReceipts: { totalPaise: sum(uncredited), items: uncredited },
    bankDebitsNotInBooks: { totalPaise: -sum(bankDebits), items: bankDebits },
    bankCreditsNotInBooks: { totalPaise: sum(bankCredits), items: bankCredits },
    computedBankBalancePaise: computedBank,
    statementBalancePaise: statementBalance,
    statementBalanceDate: lastWithBalance?.date ?? null,
    differencePaise: statementBalance === null ? null : statementBalance - computedBank,
    ignoredCount: stmt.filter((s) => s.status === 'ignored').length,
  };
}

registerEscalationSource('bank_unreconciled', {
  label: 'Bank statement line not reconciled',
  async list(db) {
    const rows = await db
      .select({
        id: bankStatementLines.id,
        accountId: bankStatementLines.accountId,
        date: bankStatementLines.date,
        description: bankStatementLines.description,
        amountPaise: bankStatementLines.amountPaise,
        account: accounts.name,
      })
      .from(bankStatementLines)
      .innerJoin(accounts, eq(accounts.id, bankStatementLines.accountId))
      .where(inArray(bankStatementLines.status, ['unmatched', 'voucher_pending']));
    return rows.map((r) => ({
      entityType: 'bank_statement_line',
      entityId: r.id,
      title: `${r.account}: ${r.amountPaise > 0 ? 'credit' : 'debit'} of ${rupeesText(Math.abs(r.amountPaise))} on ${dateText(r.date)} (${r.description.slice(0, 60)})`,
      link: `/bank-reco?accountId=${r.accountId}`,
      projectId: null,
      since: new Date(`${r.date}T00:00:00+05:30`),
    }));
  },
});
