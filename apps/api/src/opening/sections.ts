import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  ERROR_MESSAGES,
  OPENING_DUE,
  OPENING_DUE_KINDS,
  OPENING_PARTNER_LEDGERS,
  OPENING_SECTION_LABEL,
  SITE_IMPREST_ACCOUNT,
  type OpeningSection,
} from '@aghora/shared';
import { requiresProject, systemAccount } from '../accounting/accounts.js';
import type { PostLine } from '../accounting/posting.js';
import type { DbOrTx } from '../db/client.js';
import { accounts, type Account } from '../db/schema/accounting.js';
import { parties } from '../db/schema/masters.js';
import { DomainError } from '../errors.js';
import { partnerLedgers } from '../reports/partnersYearEnd.js';
import { registerOpeningSection, type OpeningRowRecord } from './openingBalances.js';

/**
 * Pass 11, 1.1: Group 1's four sections of the opening: cash and bank, old dues, partners and
 * every other ledger. Each checks its rows and returns the journal lines they make; a row with
 * both sides zero makes none.
 */

const bad = (code: string, message: string) => new DomainError(code, 422, message);
/** A row's place in its section, as the screen numbers it. */
const rowNo = (r: OpeningRowRecord) => ((r.lineNo - 1) % 1000) + 1;
const amountOf = (r: OpeningRowRecord) => r.debitPaise + r.creditPaise;

function line(r: OpeningRowRecord, accountId: string, extra: { partyId?: string | null; projectId?: string | null } = {}): PostLine {
  const partyId = 'partyId' in extra ? extra.partyId : r.partyId;
  const projectId = 'projectId' in extra ? extra.projectId : r.projectId;
  return {
    accountId,
    ...(partyId ? { partyId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(r.debitPaise > 0 ? { debitPaise: r.debitPaise } : { creditPaise: r.creditPaise }),
  };
}

async function accountsById(db: DbOrTx, rows: OpeningRowRecord[]): Promise<Map<string, Account>> {
  const ids = [...new Set(rows.map((r) => r.accountId).filter((a): a is string => !!a))];
  if (ids.length === 0) return new Map();
  return new Map((await db.select().from(accounts).where(inArray(accounts.id, ids))).map((a) => [a.id, a]));
}

async function partyTypes(db: DbOrTx, rows: OpeningRowRecord[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.partyId).filter((p): p is string => !!p))];
  if (ids.length === 0) return new Map();
  return new Map((await db.select({ id: parties.id, type: parties.type }).from(parties).where(inArray(parties.id, ids))).map((p) => [p.id, p.type]));
}

const noRef = z.object({}).strict();

/** Cash in hand, each bank account and site cash (1160, per site): debit, or credit for an overdraft. */
registerOpeningSection({
  key: 'cash_bank',
  refSchema: noRef,
  async lines(db, rows) {
    const byId = await accountsById(db, rows);
    const out: PostLine[] = [];
    for (const r of rows) {
      const a = r.accountId ? byId.get(r.accountId) : undefined;
      if (!a || !a.isCashBank || a.isGroup || !a.active) throw bad('OPENING_ROW_CASH_BANK', ERROR_MESSAGES.OPENING_ROW_CASH_BANK(rowNo(r)));
      if (a.systemKey === SITE_IMPREST_ACCOUNT && !r.projectId) throw bad('OPENING_ROW_SITE', ERROR_MESSAGES.OPENING_ROW_SITE(rowNo(r)));
      if (amountOf(r) > 0) out.push(line(r, a.id, { partyId: null, projectId: a.systemKey === SITE_IMPREST_ACCOUNT ? r.projectId : null }));
    }
    return out;
  },
});

const PARTY_TYPES_OF: Record<(typeof OPENING_DUE_KINDS)[number], readonly string[]> = {
  bill: ['vendor', 'contractor'],
  invoice: ['client'],
  advance_paid: ['vendor', 'contractor'],
  advance_received: ['client'],
  wages_due: ['labour'],
  labour_advance: ['labour'],
  retention_held: ['contractor'],
};

/**
 * Old dues, one row per bill, invoice or advance still open on the start date. A bill or invoice
 * keeps its own number and date (on or before the start date), so it is listed and aged from it.
 * It claims no input tax, adds nothing to GSTR-1 and carries no TDS.
 */
registerOpeningSection({
  key: 'party_dues',
  refSchema: z.object({ kind: z.enum(OPENING_DUE_KINDS) }).strict(),
  async lines(db, rows, ctx) {
    const types = await partyTypes(db, rows);
    const out: PostLine[] = [];
    for (const r of rows) {
      const kind = r.ref.kind as (typeof OPENING_DUE_KINDS)[number];
      const due = OPENING_DUE[kind];
      const n = rowNo(r);
      if (!r.partyId || !PARTY_TYPES_OF[kind].includes(types.get(r.partyId) ?? '')) throw bad('OPENING_ROW_PARTY', ERROR_MESSAGES.OPENING_ROW_PARTY(n, due.parties));
      if ((kind === 'bill' || kind === 'invoice') && (!r.docNo || !r.docDate || r.docDate > ctx.asOf)) {
        throw bad('OPENING_DUE_NEEDS_DOCUMENT', ERROR_MESSAGES.OPENING_DUE_NEEDS_DOCUMENT(n));
      }
      if ((due.side === 'debit' && r.creditPaise > 0) || (due.side === 'credit' && r.debitPaise > 0)) {
        throw bad('OPENING_DUE_SIDE', ERROR_MESSAGES.OPENING_DUE_SIDE(n, due.side));
      }
      const account = await systemAccount(db, due.ledger);
      // Retention is held per contractor and site, and released from there (review M-5).
      if (kind === 'retention_held' && !r.projectId) throw bad('OPENING_ROW_PROJECT', ERROR_MESSAGES.OPENING_ROW_PROJECT(n, `${account.code} ${account.name}`));
      if (amountOf(r) > 0) out.push(line(r, account.id));
    }
    return out;
  },
});

/** Each partner's capital and current account, on the partner's own ledgers (3100 and 3200 children). */
registerOpeningSection({
  key: 'partners',
  refSchema: z.object({ ledger: z.enum(OPENING_PARTNER_LEDGERS) }).strict(),
  async lines(db, rows) {
    const ledgers = new Map((await partnerLedgers(db)).map((p) => [p.partyId, p]));
    const out: PostLine[] = [];
    for (const r of rows) {
      const p = r.partyId ? ledgers.get(r.partyId) : undefined;
      const accountId = r.ref.ledger === 'capital' ? p?.capitalId : p?.currentId;
      if (!accountId) throw bad('OPENING_ROW_PARTNER', ERROR_MESSAGES.OPENING_ROW_PARTNER(rowNo(r)));
      if (amountOf(r) > 0) out.push(line(r, accountId, { partyId: null, projectId: null }));
    }
    return out;
  },
});

/**
 * Ledgers another section owns: opening stock (3.1), tools and machines (3.2), land payments (2.6),
 * and retention held, which needs its contractor (review M-5).
 */
const OWNED_BY: Record<string, OpeningSection> = { '2150': 'party_dues', '1195': 'site_stock', '1210': 'assets', '1220': 'assets', '1400': 'jv_tranches', '1410': 'jv_tranches' };

/**
 * Any other ledger in use that is not a group: GST credit (1170 to 1172), TDS receivable, retention,
 * loans and the like. Cash and bank, the parties' control ledgers and the partners' own ledgers have
 * their own sections, and so do the ledgers of later sections (422 OPENING_USE_SECTION).
 */
registerOpeningSection({
  key: 'ledgers',
  refSchema: noRef,
  async lines(db, rows) {
    const byId = await accountsById(db, rows);
    const out: PostLine[] = [];
    for (const r of rows) {
      const n = rowNo(r);
      const a = r.accountId ? byId.get(r.accountId) : undefined;
      if (!a || a.isGroup || !a.active) throw bad('OPENING_ROW_LEDGER', ERROR_MESSAGES.OPENING_ROW_LEDGER(n));
      const name = `${a.code} ${a.name}`;
      const section: OpeningSection | undefined = a.isCashBank
        ? 'cash_bank'
        : a.controlPartyType
          ? 'party_dues'
          : a.partyId
            ? 'partners'
            : a.systemKey
              ? OWNED_BY[a.systemKey]
              : undefined;
      if (section) throw bad('OPENING_USE_SECTION', ERROR_MESSAGES.OPENING_USE_SECTION(n, name, OPENING_SECTION_LABEL[section]));
      if (requiresProject(a) && !r.projectId) throw bad('OPENING_ROW_PROJECT', ERROR_MESSAGES.OPENING_ROW_PROJECT(n, name));
      if (amountOf(r) > 0) out.push(line(r, a.id, { partyId: null }));
    }
    return out;
  },
});
