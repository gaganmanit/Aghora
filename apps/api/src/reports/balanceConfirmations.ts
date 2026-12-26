import { and, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, type BalanceConfirmationInput } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { Actor } from '../accounting/posting.js';
import { dateText, rupeesText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { journalEntries, journalLines } from '../db/schema/accounting.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { parties } from '../db/schema/masters.js';
import { balanceConfirmations as confirmations } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import type { AuditInfo } from '../procurement/common.js';
import { STATEMENT_LEDGERS } from './partyStatement.js';

type PartyType = keyof typeof STATEMENT_LEDGERS;
const TYPES = Object.keys(STATEMENT_LEDGERS) as PartyType[];
const CONTROL_CODES = ['1130', '2160', '2110', '1140', '2150'] as const;

export interface BalanceConfirmationRow {
  partyId: string;
  name: string;
  type: PartyType;
  phone: string | null;
  /** As on the statement: what we owe a supplier or contractor, what a client owes us. */
  balancePaise: number;
  /** Of a supplier's or contractor's balance, the retention held on 2150. */
  retentionPaise: number;
  /** pending: nothing recorded; changed_since: the books moved after the reply was recorded. */
  state: 'pending' | 'confirmed' | 'differs' | 'changed_since';
  confirmation: { id: string; status: 'confirmed' | 'differs'; balancePaise: number; retentionPaise: number; replyDocumentId: string | null; note: string | null; recordedAt: Date } | null;
}

export interface BalanceConfirmations {
  asOf: string;
  rows: BalanceConfirmationRow[];
  controls: {
    /** Each control ledger's balance as on the date, debit positive. */
    ledgers: Array<{ code: string; name: string; balancePaise: number }>;
    /** Suppliers' and contractors' rows against 2110 + 2150 − 1140 (credit). */
    payable: { rowsPaise: number; ledgerPaise: number };
    /** Clients' rows against 1130 − 2160 (debit). */
    receivable: { rowsPaise: number; ledgerPaise: number };
  };
}

/** Each party's balance on its statement ledgers as on `asOf` (sign as on the statement), and retention. */
async function partyBalances(db: DbOrTx, asOf: string, partyId?: string) {
  const keys = [...new Set(TYPES.flatMap((t) => STATEMENT_LEDGERS[t]))];
  const ledger = new Map((await Promise.all(keys.map((k) => systemAccount(db, k)))).map((a) => [a.systemKey!, a.id]));
  const rows = await db
    .select({
      partyId: parties.id,
      name: parties.name,
      type: parties.type,
      phone: parties.phone,
      accountId: journalLines.accountId,
      net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(isNotNull(journalLines.partyId), inArray(parties.type, TYPES), inArray(journalLines.accountId, [...ledger.values()]), lte(journalEntries.date, asOf), partyId ? eq(parties.id, partyId) : undefined))
    .groupBy(parties.id, parties.name, parties.type, parties.phone, journalLines.accountId);
  const byParty = new Map<string, { partyId: string; name: string; type: PartyType; phone: string | null; balancePaise: number; retentionPaise: number }>();
  for (const r of rows) {
    const type = r.type as PartyType;
    if (!(STATEMENT_LEDGERS[type] as readonly string[]).some((k) => ledger.get(k) === r.accountId)) continue;
    const p = byParty.get(r.partyId) ?? { partyId: r.partyId, name: r.name, type, phone: r.phone, balancePaise: 0, retentionPaise: 0 };
    p.balancePaise += type === 'client' ? r.net : -r.net;
    if (type !== 'client' && r.accountId === ledger.get('2150')) p.retentionPaise += -r.net;
    byParty.set(r.partyId, p);
  }
  return [...byParty.values()].map((p) => ({ ...p, retentionPaise: Math.max(0, p.retentionPaise) }));
}

/**
 * Pass 10, 1.8: every supplier, contractor and client whose balance on its statement ledgers
 * (posted lines on or before `asOf`) is not zero, with the reply recorded as on that date. A reply
 * whose stored figure no longer equals the books (a later back-dated entry) reads changed_since.
 * The control ledgers' balances are given against the rows so the totals can be tied.
 */
export async function balanceConfirmations(db: DbOrTx, asOf: string): Promise<BalanceConfirmations> {
  const balances = (await partyBalances(db, asOf)).filter((p) => p.balancePaise !== 0);
  const recorded = await db.select().from(confirmations).where(eq(confirmations.asOf, asOf));
  const replyOf = new Map(recorded.map((c) => [c.partyId, c]));
  const rows = balances
    .map((p): BalanceConfirmationRow => {
      const c = replyOf.get(p.partyId);
      const confirmation = c
        ? { id: c.id, status: c.status, balancePaise: c.balancePaise, retentionPaise: c.retentionPaise, replyDocumentId: c.replyDocumentId, note: c.note, recordedAt: c.recordedAt }
        : null;
      const state = !c ? 'pending' : c.balancePaise !== p.balancePaise || c.retentionPaise !== p.retentionPaise ? 'changed_since' : c.status;
      return { ...p, state, confirmation };
    })
    .sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.name.localeCompare(b.name));

  const controls = await Promise.all(CONTROL_CODES.map((k) => systemAccount(db, k)));
  const nets = await db
    .select({ accountId: journalLines.accountId, net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(inArray(journalLines.accountId, controls.map((a) => a.id)), lte(journalEntries.date, asOf)))
    .groupBy(journalLines.accountId);
  const net = (code: string) => nets.find((n) => n.accountId === controls[CONTROL_CODES.indexOf(code as (typeof CONTROL_CODES)[number])]!.id)?.net ?? 0;
  const sum = (types: PartyType[]) => rows.filter((r) => types.includes(r.type)).reduce((s, r) => s + r.balancePaise, 0);
  return {
    asOf,
    rows,
    controls: {
      ledgers: controls.map((a, i) => ({ code: a.code, name: a.name, balancePaise: ['2160', '2110', '2150'].includes(CONTROL_CODES[i]!) ? -net(CONTROL_CODES[i]!) : net(CONTROL_CODES[i]!) })),
      payable: { rowsPaise: sum(['vendor', 'contractor']), ledgerPaise: -(net('2110') + net('2150') + net('1140')) },
      receivable: { rowsPaise: sum(['client']), ledgerPaise: net('1130') + net('2160') },
    },
  };
}

/** The WhatsApp text asking a party to confirm its balance as on `asOf`. Nothing is sent by itself. */
export async function confirmationShareText(db: DbOrTx, partyId: string, asOf: string): Promise<{ phone: string | null; text: string }> {
  const [party] = await db.select({ name: parties.name, type: parties.type, phone: parties.phone }).from(parties).where(eq(parties.id, partyId));
  if (!party) throw new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
  if (!TYPES.includes(party.type as PartyType)) throw new DomainError('STATEMENT_PARTY_TYPE', 422, ERROR_MESSAGES.STATEMENT_PARTY_TYPE);
  const [b] = await partyBalances(db, asOf, partyId);
  const balance = b?.balancePaise ?? 0;
  const company = (await getSetting<string | null>(db, 'company.name').catch(() => null)) || 'Aghora Buildcon';
  const owing =
    party.type === 'client'
      ? balance >= 0
        ? `you owe us ${rupeesText(balance)}.`
        : `we hold your advance of ${rupeesText(-balance)}.`
      : balance >= 0
        ? `we owe you ${rupeesText(balance)} (retention held ${rupeesText(b?.retentionPaise ?? 0)}).`
        : `you owe us ${rupeesText(-balance)}.`;
  return { phone: party.phone, text: `Dear ${party.name}, as per our books on ${dateText(asOf)} ${owing} Please confirm, or send your statement. – ${company}` };
}

/**
 * Records a party's reply as on `asOf` with the books' figure at this moment (one per party and
 * date; recording again replaces it). Confirmed needs the reply filed in Documents under the same party, not archived (422
 * CONFIRMATION_NEEDS_REPLY); differs needs a note of 3 characters (422 DIFFERS_NEEDS_NOTE). Audited.
 */
export async function recordConfirmation(tx: Tx, input: BalanceConfirmationInput, actor: Actor, audit: AuditInfo = {}) {
  const [party] = await tx.select({ type: parties.type }).from(parties).where(eq(parties.id, input.partyId));
  if (!party) throw new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
  if (!TYPES.includes(party.type as PartyType)) throw new DomainError('STATEMENT_PARTY_TYPE', 422, ERROR_MESSAGES.STATEMENT_PARTY_TYPE);
  const note = input.note?.trim() || null;
  if (input.status === 'confirmed') {
    const [doc] = input.replyDocumentId ? await tx.select({ id: dmsDocuments.id }).from(dmsDocuments).where(and(eq(dmsDocuments.id, input.replyDocumentId), eq(dmsDocuments.partyId, input.partyId), isNull(dmsDocuments.archivedAt))) : [];
    if (!doc) throw new DomainError('CONFIRMATION_NEEDS_REPLY', 422, ERROR_MESSAGES.CONFIRMATION_NEEDS_REPLY);
  } else if (!note || note.length < 3) {
    throw new DomainError('DIFFERS_NEEDS_NOTE', 422, ERROR_MESSAGES.DIFFERS_NEEDS_NOTE);
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`balance-confirmation:${input.partyId}:${input.asOf}`}))`);
  const [b] = await partyBalances(tx, input.asOf, input.partyId);
  const values = {
    balancePaise: b?.balancePaise ?? 0,
    retentionPaise: b?.retentionPaise ?? 0,
    status: input.status,
    replyDocumentId: input.replyDocumentId ?? null,
    note,
    recordedBy: actor.id,
    recordedAt: new Date(),
  };
  const [before] = await tx.select().from(confirmations).where(and(eq(confirmations.partyId, input.partyId), eq(confirmations.asOf, input.asOf)));
  const [row] = await tx
    .insert(confirmations)
    .values({ partyId: input.partyId, asOf: input.asOf, ...values })
    .onConflictDoUpdate({ target: [confirmations.partyId, confirmations.asOf], set: values })
    .returning();
  await writeAudit(tx, { actor, ...audit, action: before ? 'update' : 'create', entity: 'balance_confirmations', entityId: row!.id, before: before ?? undefined, after: row });
  return row!;
}
