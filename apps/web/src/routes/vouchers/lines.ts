import { RETENTION_PAYABLE_ACCOUNT } from '@aghora/shared';
import type { PartyType, VoucherLine, VoucherType } from '@aghora/shared';
import type { Account, Party } from '../masters/types';
import type { VoucherDetail } from './types';

/**
 * Pure helpers that turn the simple voucher forms into the `lines` the API expects, and back
 * (to edit a draft). All amounts are integer paise.
 */

export type SimpleKind = 'payment' | 'receipt';

/** Project-cost ledgers (5100-5699) and ledgers flagged requiresProject need a project on the line. */
export const needsProject = (a: Pick<Account, 'code' | 'requiresProject'>) => a.requiresProject || /^5[1-6]\d{2}$/.test(a.code);

/** Party types a payment can go to / a receipt can come from. */
export const COUNTERPARTY_TYPES: Record<SimpleKind, readonly PartyType[]> = {
  payment: ['vendor', 'contractor', 'labour', 'client'],
  receipt: ['client', 'vendor', 'contractor', 'labour'],
};

/** Whether the "Advance" choice applies: an advance to labour, or an advance from a client. */
export const advanceApplies = (kind: SimpleKind, partyType: PartyType) =>
  (kind === 'payment' && partyType === 'labour') || (kind === 'receipt' && partyType === 'client');

/** Code of the control account a party's line posts to. */
export function partyAccountCode(kind: SimpleKind, partyType: PartyType, advance: boolean): string | null {
  if (kind === 'payment') {
    if (partyType === 'vendor' || partyType === 'contractor') return '2110'; // Sundry Creditors
    if (partyType === 'labour') return advance ? '1150' : '2120'; // Labour Advances / Wages Payable
    if (partyType === 'client') return '2160'; // refund of a Client Advance
    return null;
  }
  if (partyType === 'client') return advance ? '2160' : '1130'; // Client Advances / Sundry Debtors
  if (partyType === 'vendor' || partyType === 'contractor') return '2110'; // refund from a creditor
  if (partyType === 'labour') return '1150'; // advance returned
  return null;
}

/** Payment / receipt form state. */
export interface SimpleValues {
  date: string;
  narration: string;
  cashAccountId: string;
  counter: 'party' | 'account';
  partyId: string;
  advance: boolean;
  releaseRetention?: boolean;
  accountId: string;
  projectId: string;
  amountPaise: number | null;
  /** Cheque or UTR number; blank for none. */
  instrumentRef?: string;
}

export interface ContraValues {
  date: string;
  narration: string;
  fromAccountId: string;
  toAccountId: string;
  /** The site of a site cash (1160) side (I-1); blank for other accounts. */
  fromProjectId?: string;
  toProjectId?: string;
  amountPaise: number | null;
  instrumentRef?: string;
}

/** One row of the free lines grid. */
export interface GridLine {
  narration?: string | null;
  accountId: string;
  partyId: string;
  projectId: string;
  debitPaise: number | null;
  creditPaise: number | null;
}

export interface VoucherPayload {
  type: VoucherType;
  date: string;
  narration: string;
  projectId: string | null;
  /** Payment, receipt and contra only. */
  instrumentRef?: string | null;
  lines: VoucherLine[];
}

/** The account a payment's debit (a receipt's credit) posts to: the chosen ledger, or the party's control account. */
export function counterAccount(kind: SimpleKind, v: SimpleValues, accounts: Account[], parties: Party[]): Account | undefined {
  if (v.counter === 'account') return accounts.find((a) => a.id === v.accountId);
  const party = parties.find((p) => p.id === v.partyId);
  if (!party) return undefined;
  if (kind === 'payment' && party.type === 'contractor' && v.releaseRetention) {
    return accounts.find((a) => a.systemKey === RETENTION_PAYABLE_ACCOUNT);
  }
  const code = partyAccountCode(kind, party.type, v.advance && advanceApplies(kind, party.type));
  return code ? accounts.find((a) => a.systemKey === code) : undefined;
}

/** Exactly one cash/bank line (credit for a payment, debit for a receipt) and one line on `target`. */
export function buildSimpleLines(kind: SimpleKind, v: SimpleValues, target: Account): VoucherLine[] {
  const amount = v.amountPaise ?? 0;
  const partyId = v.counter === 'party' ? v.partyId : '';
  const other: VoucherLine = {
    accountId: target.id,
    ...(partyId ? { partyId } : {}),
    ...(v.projectId ? { projectId: v.projectId } : {}),
    ...(kind === 'payment' ? { debitPaise: amount } : { creditPaise: amount }),
  };
  const cash: VoucherLine = {
    accountId: v.cashAccountId,
    ...(kind === 'payment' ? { creditPaise: amount } : { debitPaise: amount }),
  };
  return kind === 'payment' ? [other, cash] : [cash, other];
}

export function buildContraLines(v: ContraValues, siteCashId?: string): VoucherLine[] {
  const amount = v.amountPaise ?? 0;
  // Only a site cash side carries its site.
  const site = (accountId: string, projectId?: string) => (siteCashId && accountId === siteCashId && projectId ? { projectId } : {});
  return [
    { accountId: v.toAccountId, ...site(v.toAccountId, v.toProjectId), debitPaise: amount },
    { accountId: v.fromAccountId, ...site(v.fromAccountId, v.fromProjectId), creditPaise: amount },
  ];
}

/** Grid rows with an account, as API lines (blank rows dropped). */
export function buildGridLines(rows: GridLine[]): VoucherLine[] {
  return rows
    .filter((r) => r.accountId)
    .map((r) => ({
      accountId: r.accountId,
      ...(r.narration ? { narration: r.narration } : {}),
      ...(r.partyId ? { partyId: r.partyId } : {}),
      ...(r.projectId ? { projectId: r.projectId } : {}),
      ...((r.debitPaise ?? 0) > 0 ? { debitPaise: r.debitPaise! } : { creditPaise: r.creditPaise ?? 0 }),
    }));
}

/** Debit and credit totals of the grid rows that have an account; blank or invalid amounts count as zero. */
export function gridTotals(rows: GridLine[]): { debit: number; credit: number } {
  const n = (x: number | null) => (x != null && Number.isFinite(x) ? x : 0);
  return rows
    .filter((r) => r.accountId)
    .reduce((t, r) => ({ debit: t.debit + n(r.debitPaise), credit: t.credit + n(r.creditPaise) }), { debit: 0, credit: 0 });
}

/** Whether a row has something typed in its debit or credit (an invalid amount counts). */
const hasAmount = (r: GridLine) => [r.debitPaise, r.creditPaise].some((x) => x != null && x !== 0);

/** Message for an amount on a row without an account (it would be dropped from the voucher), or null. */
export const orphanAmountError = (r: GridLine): string | null => (!r.accountId && hasAmount(r) ? 'Choose an account for this amount' : null);

/** What is wrong with a grid row, or null. A blank row (no account, no amount) is ignored. */
export function gridRowError(r: GridLine, accounts: Account[], parties: Party[]): string | null {
  if (!r.accountId) return orphanAmountError(r);
  if (Number.isNaN(r.debitPaise) || Number.isNaN(r.creditPaise)) return 'Enter a valid amount';
  const dr = r.debitPaise ?? 0;
  const cr = r.creditPaise ?? 0;
  if ((dr > 0) === (cr > 0)) return 'Enter a debit or a credit, not both';
  const account = accounts.find((a) => a.id === r.accountId);
  if (!account) return null;
  if (account.controlPartyType) {
    const party = parties.find((p) => p.id === r.partyId);
    if (!party) return `${account.name} needs a party`;
    if (!account.controlPartyType.split(',').includes(party.type)) return `${account.name} takes only ${account.controlPartyType.replace(',', ' or ')} parties`;
  }
  if (needsProject(account) && !r.projectId) return `${account.name} needs a project`;
  return null;
}

/** A draft's lines as grid rows. */
export function gridFromVoucher(v: VoucherDetail): GridLine[] {
  return v.lines.map((l) => ({
    accountId: l.accountId,
    narration: l.narration,
    partyId: l.partyId ?? '',
    projectId: l.projectId ?? '',
    debitPaise: l.debitPaise > 0 ? l.debitPaise : null,
    creditPaise: l.creditPaise > 0 ? l.creditPaise : null,
  }));
}

/**
 * A payment/receipt draft as simple form state, or null when its lines are not the
 * two-line shape the form builds (it is then edited in the lines grid).
 */
export function simpleFromVoucher(kind: SimpleKind, v: VoucherDetail, accounts: Account[], parties: Party[]): SimpleValues | null {
  if (v.lines.length !== 2) return null;
  const isCash = (id: string) => accounts.find((a) => a.id === id)?.isCashBank === true;
  const cash = v.lines.find((l) => isCash(l.accountId));
  const other = v.lines.find((l) => l !== cash);
  if (!cash || !other || isCash(other.accountId)) return null;
  if (kind === 'payment' ? cash.creditPaise === 0 : cash.debitPaise === 0) return null;
  // The simple form sets a single header and counterparty project and leaves the
  // cash line untagged. A different shape or line notes must stay in the grid.
  if (cash.projectId || cash.partyId || cash.narration || other.narration || other.projectId !== v.projectId) return null;
  const code = accounts.find((a) => a.id === other.accountId)?.systemKey;
  const values: SimpleValues = {
    date: v.date,
    narration: v.narration,
    cashAccountId: cash.accountId,
    counter: other.partyId ? 'party' : 'account',
    partyId: other.partyId ?? '',
    releaseRetention: !!other.partyId && kind === 'payment' && code === RETENTION_PAYABLE_ACCOUNT,
    advance: other.partyId !== null && code === (kind === 'payment' ? '1150' : '2160'),
    accountId: other.partyId ? '' : other.accountId,
    projectId: other.projectId ?? v.projectId ?? '',
    amountPaise: v.amountPaise,
    instrumentRef: v.instrumentRef ?? '',
  };
  // Only if the form would rebuild the same lines.
  return counterAccount(kind, values, accounts, parties)?.id === other.accountId ? values : null;
}

export function contraFromVoucher(v: VoucherDetail, siteCashId?: string): ContraValues | null {
  const to = v.lines.find((l) => l.debitPaise > 0);
  const from = v.lines.find((l) => l.creditPaise > 0);
  if (v.lines.length !== 2 || !to || !from) return null;
  if (v.projectId || v.lines.some((l) => l.partyId || l.narration || (l.projectId && l.accountId !== siteCashId))) return null;
  return {
    date: v.date,
    narration: v.narration,
    fromAccountId: from.accountId,
    toAccountId: to.accountId,
    fromProjectId: from.projectId ?? '',
    toProjectId: to.projectId ?? '',
    amountPaise: v.amountPaise,
    instrumentRef: v.instrumentRef ?? '',
  };
}
