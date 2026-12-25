import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, formatINR, fyOf, RETENTION_PAYABLE_ACCOUNT, REVERSAL_PREFIX, SITE_IMPREST_ACCOUNT, siteCashRule, type Role } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { requiresProject } from './accounts.js';
import { nextNumber } from './numbering.js';
import { assertDate, assertPeriodOpen } from './periods.js';
import { assertRetentionCovered } from './retention.js';

/** One journal line. Amounts are integer paise; exactly one side is above zero. */
export type PostLine = {
  accountId: string;
  partyId?: string;
  projectId?: string;
  debitPaise?: number;
  creditPaise?: number;
};

export interface PostEntryInput {
  date: string;
  narration: string;
  /** The document that caused the posting, e.g. 'payment_voucher' + its id. */
  sourceType: string;
  sourceId: string;
  /** Document prefix (PV, RV, CV, JV, PB, SI, WS; reversals use REV); the entry number is `{prefix}/{FY}/{seq}`. */
  prefix: string;
  lines: PostLine[];
}

export interface Actor {
  id: string;
  role: Role;
}

export interface PostedEntry {
  entryId: string;
  entryNo: string;
}

interface Line {
  accountId: string;
  partyId: string | null;
  projectId: string | null;
  debitPaise: number;
  creditPaise: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalid = (code: string, message: string) => new DomainError(code, 422, message);

/** One side of a line: absent is 0; otherwise a whole, non-negative number of paise. */
function side(value: unknown, lineNo: number): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalid('BAD_LINE', `Line ${lineNo}: amounts must be whole paise above zero`);
  }
  return value > 0 ? value : 0; // folds -0 into 0
}

function normaliseLines(lines: readonly PostLine[]): Line[] {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw invalid('TOO_FEW_LINES', 'A journal entry needs at least two lines');
  }
  return lines.map((l, i) => {
    const debit = side(l.debitPaise, i + 1);
    const credit = side(l.creditPaise, i + 1);
    if ((debit > 0) === (credit > 0)) {
      throw invalid('BAD_LINE', `Line ${i + 1}: give either a debit or a credit amount above zero, not both`);
    }
    return {
      accountId: l.accountId,
      partyId: l.partyId ?? null,
      projectId: l.projectId ?? null,
      debitPaise: debit,
      creditPaise: credit,
    };
  });
}

function assertBalanced(lines: readonly Line[]): void {
  let debit = 0n;
  let credit = 0n;
  for (const l of lines) {
    debit += BigInt(l.debitPaise);
    credit += BigInt(l.creditPaise);
  }
  if (debit !== credit) {
    throw invalid('UNBALANCED', `Debits (${debit} paise) do not equal credits (${credit} paise)`);
  }
}

const uniq = (values: Array<string | null>): string[] => [...new Set(values.filter((v): v is string => v !== null))];

/** Every account, party and project exists, and each line obeys its account's rules. */
async function checkLines(tx: Tx, lines: readonly Line[]) {
  const accountIds = uniq(lines.map((l) => l.accountId));
  const partyIds = uniq(lines.map((l) => l.partyId));
  const projectIds = uniq(lines.map((l) => l.projectId));
  for (const id of [...accountIds, ...partyIds, ...projectIds]) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw invalid('UNKNOWN_REFERENCE', `Unknown account, party or project: ${String(id)}`);
    }
  }

  const accountById = new Map(
    (await tx.select().from(accounts).where(inArray(accounts.id, accountIds))).map((a) => [a.id, a]),
  );
  const partyTypeById = new Map(
    partyIds.length === 0
      ? []
      : (await tx.select({ id: parties.id, type: parties.type }).from(parties).where(inArray(parties.id, partyIds))).map(
          (p) => [p.id, p.type],
        ),
  );
  const knownProjects = new Set(
    projectIds.length === 0
      ? []
      : (await tx.select({ id: projects.id }).from(projects).where(inArray(projects.id, projectIds))).map((p) => p.id),
  );

  lines.forEach((l, i) => {
    const n = i + 1;
    const account = accountById.get(l.accountId);
    if (!account) throw invalid('UNKNOWN_REFERENCE', `Line ${n}: unknown account`);
    if (l.partyId && !partyTypeById.has(l.partyId)) throw invalid('UNKNOWN_REFERENCE', `Line ${n}: unknown party`);
    if (l.projectId && !knownProjects.has(l.projectId)) throw invalid('UNKNOWN_REFERENCE', `Line ${n}: unknown project`);
    const name = `${account.code} ${account.name}`;
    if (account.isGroup) throw invalid('GROUP_ACCOUNT', `Line ${n}: ${name} is a group; post to one of its ledgers`);
    if (!account.active) throw invalid('INACTIVE_ACCOUNT', `Line ${n}: ${name} is inactive`);
    if (account.controlPartyType) {
      if (!l.partyId) throw invalid('PARTY_REQUIRED', `Line ${n}: ${name} needs a party`);
      const allowed = account.controlPartyType.split(',');
      if (!allowed.includes(partyTypeById.get(l.partyId)!)) {
        throw invalid('PARTY_TYPE_MISMATCH', `Line ${n}: ${name} takes only ${allowed.join(' or ')} parties`);
      }
    }
    if (requiresProject(account) && !l.projectId) {
      throw invalid('PROJECT_REQUIRED', `Line ${n}: ${name} needs a project`);
    }
  });
  const siteCash = [...accountById.values()].find((a) => a.systemKey === SITE_IMPREST_ACCOUNT);
  if (siteCash) {
    const rule = siteCashRule(lines.map((l) => ({ ...l, onSiteCash: l.accountId === siteCash.id })));
    if (rule.problem) throw invalid('SITE_CASH_NEEDS_SITE', ERROR_MESSAGES.SITE_CASH_NEEDS_SITE);
    if (rule.unassignedCreditPaise > 0) {
      // Re-review N-1: two assignments approved at once must not both spend the same unassigned
      // cash. The second waits here until the first commits, then reads what is left.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('site_cash_unassigned'))`);
      const unassigned = await unassignedSiteCash(tx, siteCash.id);
      if (rule.unassignedCreditPaise > unassigned) throw invalid('SITE_CASH_ASSIGN_MORE', ERROR_MESSAGES.SITE_CASH_ASSIGN_MORE(formatINR(Math.max(unassigned, 0))));
    }
  }
  return [...accountById.values()].find((a) => a.systemKey === RETENTION_PAYABLE_ACCOUNT);
}

/** Review I-1: what is on Site Imprest (1160) with no site, from postings made before every 1160 line had to name one. */
export async function unassignedSiteCash(tx: Pick<Tx, 'select'>, siteCashAccountId: string): Promise<number> {
  const [row] = await tx
    .select({ paise: sql<string>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::text` })
    .from(journalLines)
    .where(and(eq(journalLines.accountId, siteCashAccountId), isNull(journalLines.projectId)));
  return Number(row?.paise ?? 0);
}

/** Numbers and writes an already validated entry, its lines and an audit row. */
async function insertEntry(
  tx: Tx,
  e: Omit<PostEntryInput, 'lines' | 'sourceId'> & { sourceId: string | null; lines: Line[]; reversalOf: string | null },
  actor: Actor,
  action: 'post' | 'reverse',
): Promise<PostedEntry> {
  const fy = fyOf(e.date);
  // Taken last: the series row stays locked until the caller's transaction ends.
  const entryNo = await nextNumber(tx, e.prefix, fy);
  const [row] = await tx
    .insert(journalEntries)
    .values({
      entryNo,
      fy,
      date: e.date,
      narration: e.narration,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversalOf: e.reversalOf,
      createdBy: actor.id,
    })
    .returning({ id: journalEntries.id });
  const entryId = row!.id;
  await tx.insert(journalLines).values(e.lines.map((l) => ({ entryId, ...l })));
  await writeAudit(tx, {
    actor,
    action,
    entity: 'journal_entries',
    entityId: entryId,
    after: {
      entryNo,
      fy,
      date: e.date,
      narration: e.narration,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      reversalOf: e.reversalOf,
      lines: e.lines,
    },
  });
  return { entryId, entryNo };
}

/**
 * Posts a balanced journal entry in the caller's transaction (READ COMMITTED). Every
 * rule is checked before anything is written; a failure throws a 422 DomainError
 * (UNBALANCED, TOO_FEW_LINES, BAD_LINE, BAD_DATE, UNKNOWN_REFERENCE, GROUP_ACCOUNT,
 * INACTIVE_ACCOUNT, PARTY_REQUIRED, PARTY_TYPE_MISMATCH, PROJECT_REQUIRED, PERIOD_LOCKED, and BEFORE_OPENING before the posted opening's start day).
 * The entry number is the next gapless `{prefix}/{FY of date}/{seq}`.
 */
export async function postEntry(tx: Tx, input: PostEntryInput, actor: Actor): Promise<PostedEntry> {
  if (!UUID_RE.test(input.sourceId)) throw new Error(`postEntry: sourceId must be a uuid, got "${input.sourceId}"`);
  if (input.prefix === REVERSAL_PREFIX) throw new Error(`postEntry: the ${REVERSAL_PREFIX} series is for reversals only`);
  assertDate(input.date);
  const lines = normaliseLines(input.lines);
  assertBalanced(lines);
  const retention = await checkLines(tx, lines);
  await assertPeriodOpen(tx, input.date, { sourceType: input.sourceType });
  if (retention) await assertRetentionCovered(tx, retention.id, lines, input.date, 'post');
  return insertEntry(tx, { ...input, lines, reversalOf: null }, actor, 'post');
}

const alreadyReversed = () => new DomainError('ALREADY_REVERSED', 409, 'This entry has already been reversed');

/**
 * Posts the mirror image of an entry (debits and credits swapped) dated `date`, numbered in
 * the reversal series (REV/{FY}/{seq}, never the original's series), with the original's
 * source and party/project tags, and `reversal_of` set. An entry can
 * be reversed once (409 ALREADY_REVERSED), never dated before it (422 BAD_DATE). Account
 * rules are not re-checked, so an entry stays reversible after one of its accounts is
 * deactivated; the period must be open.
 */
export async function reverseEntry(
  tx: Tx,
  entryId: string,
  opts: { date: string; reason: string },
  actor: Actor,
): Promise<PostedEntry> {
  const notFound = new DomainError('ENTRY_NOT_FOUND', 404, 'Journal entry not found');
  if (typeof entryId !== 'string' || !UUID_RE.test(entryId)) throw notFound;
  const reason = typeof opts.reason === 'string' ? opts.reason.trim() : '';
  if (!reason) throw invalid('REASON_REQUIRED', 'Give a reason for the reversal');
  assertDate(opts.date);

  // Row lock: concurrent reversals of the same entry queue here, and the loser then
  // sees the winner's reversal below.
  const [original] = await tx
    .select()
    .from(journalEntries)
    .where(eq(journalEntries.id, entryId))
    .for('no key update');
  if (!original) throw notFound;
  if (opts.date < original.date) {
    throw invalid('BAD_DATE', `A reversal cannot be dated before the entry it reverses (${original.date})`);
  }
  const [existing] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(eq(journalEntries.reversalOf, entryId));
  if (existing) throw alreadyReversed();
  await assertPeriodOpen(tx, opts.date, { sourceType: original.sourceType });

  const originals = await tx
    .select({ line: journalLines, systemKey: accounts.systemKey })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, entryId));
  const lines: Line[] = originals.map(({ line }) => ({
    accountId: line.accountId,
    partyId: line.partyId,
    projectId: line.projectId,
    debitPaise: line.creditPaise,
    creditPaise: line.debitPaise,
  }));
  const retention = originals.find((l) => l.systemKey === RETENTION_PAYABLE_ACCOUNT);
  if (retention) await assertRetentionCovered(tx, retention.line.accountId, lines, opts.date, 'reverse');

  try {
    return await insertEntry(
      tx,
      {
        date: opts.date,
        narration: `Reversal of ${original.entryNo}: ${reason}`,
        sourceType: original.sourceType,
        sourceId: original.sourceId,
        prefix: REVERSAL_PREFIX,
        lines,
        reversalOf: entryId,
      },
      actor,
      'reverse',
    );
  } catch (err) {
    if (isUniqueViolation(err, 'journal_entries_reversal_of_unique')) throw alreadyReversed();
    throw err;
  }
}
