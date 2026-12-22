import { and, asc, between, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { ERROR_MESSAGES, WAGE_SHEET_PREFIX, wageAmount, type DocStatus, type VoucherLine, type WageSheetCreate, type WageSheetPay } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry, type Actor } from '../accounting/posting.js';
import {
  attachmentsOf,
  docNotFound,
  historyOf,
  registerDocType,
  todayIst,
  type DocSummary,
  type WorkflowDoc,
} from '../approvals/workflow.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { attendance, wageSheetLines, wageSheets } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { vouchers } from '../db/schema/vouchers.js';
import { createVoucher, getVoucher } from '../vouchers/service.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';

const DOC_TYPE = 'wage_sheet';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

/** OT hours (numeric(4,1) strings such as "2.5") as whole tenths. */
const tenths = (hours: string) => Math.round(Number(hours) * 10);
const fromTenths = (t: number) => `${Math.floor(t / 10)}.${t % 10}`;

interface LabourerTotals {
  partyId: string;
  present: number;
  half: number;
  otTenths: number;
}

/**
 * Creates a draft wage sheet from the project's unbilled attendance in the range: one line
 * per labourer with work (P/H or OT), at the labourer's current daily rate (snapshotted on
 * the line) and the current `labour.hours_per_day` / `labour.ot_multiplier`. Every unbilled
 * row in the range, absent days included, is then held by the sheet (`wage_sheet_id`), so
 * it cannot be edited or put on another sheet. The rows are locked first: of two sheets
 * built at once over the same days, the second finds them taken.
 * 422 UNKNOWN_REFERENCE (project), FUTURE_DATE (range ends after today), NO_ATTENDANCE
 * (nothing to pay), DAILY_RATE_MISSING.
 */
export async function createWageSheet(tx: Tx, input: WageSheetCreate, actor: Actor, audit: AuditInfo = {}) {
  const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (input.to > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'A wage sheet cannot end after today');

  const rows = await tx
    .select({ id: attendance.id, partyId: attendance.partyId, status: attendance.status, otHours: attendance.otHours })
    .from(attendance)
    .where(
      and(
        eq(attendance.projectId, input.projectId),
        between(attendance.date, input.from, input.to),
        isNull(attendance.wageSheetId),
      ),
    )
    .orderBy(asc(attendance.partyId), asc(attendance.date))
    .for('update');

  const byParty = new Map<string, LabourerTotals>();
  for (const r of rows) {
    const t = byParty.get(r.partyId) ?? { partyId: r.partyId, present: 0, half: 0, otTenths: 0 };
    if (r.status === 'P') t.present += 1;
    if (r.status === 'H') t.half += 1;
    t.otTenths += tenths(r.otHours);
    byParty.set(r.partyId, t);
  }
  const working = [...byParty.values()].filter((t) => t.present + t.half + t.otTenths > 0);
  if (working.length === 0) {
    throw new DomainError('NO_ATTENDANCE', 422, 'No unbilled attendance with work in this range');
  }

  const labourers = await tx
    .select({ id: parties.id, name: parties.name, dailyRatePaise: parties.dailyRatePaise })
    .from(parties)
    .where(inArray(parties.id, working.map((t) => t.partyId)))
    .orderBy(asc(parties.name), asc(parties.id));
  const missing = labourers.find((l) => !(l.dailyRatePaise !== null && l.dailyRatePaise > 0));
  if (missing) throw new DomainError('DAILY_RATE_MISSING', 422, `Set the daily rate of ${missing.name} first`);

  const hoursPerDay = String(await getSetting<number>(tx, 'labour.hours_per_day'));
  const otMultiplier = String(await getSetting<number>(tx, 'labour.ot_multiplier'));
  const lines = labourers.map((l, i) => {
    const t = byParty.get(l.id)!;
    const otHours = fromTenths(t.otTenths);
    const wage = wageAmount({ present: t.present, half: t.half, otHours, dailyRatePaise: l.dailyRatePaise!, hoursPerDay, otMultiplier });
    return {
      lineNo: i + 1,
      partyId: l.id,
      presentDays: t.present,
      halfDays: t.half,
      days: wage.days,
      otHours,
      dailyRatePaise: l.dailyRatePaise!,
      otPaise: wage.otPaise,
      amountPaise: wage.amountPaise,
    };
  });

  const [sheet] = await tx
    .insert(wageSheets)
    .values({
      projectId: input.projectId,
      fromDate: input.from,
      toDate: input.to,
      hoursPerDay,
      otMultiplier,
      totalPaise: lines.reduce((s, l) => s + l.amountPaise, 0),
      createdBy: actor.id,
    })
    .returning({ id: wageSheets.id });
  const id = sheet!.id;
  await tx.insert(wageSheetLines).values(lines.map((l) => ({ ...l, sheetId: id })));
  const held = await tx
    .update(attendance)
    .set({ wageSheetId: id })
    .where(and(inArray(attendance.id, rows.map((r) => r.id)), isNull(attendance.wageSheetId)))
    .returning({ id: attendance.id });
  if (held.length !== rows.length) throw new Error(`Wage sheet ${id}: attendance rows were taken while locked`);

  const after = await getWageSheet(tx, id);
  await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'wage_sheets', entityId: id, after: snapshot(after) });
  return after;
}

const headerColumns = {
  id: wageSheets.id,
  projectId: wageSheets.projectId,
  projectCode: projects.code,
  projectName: projects.name,
  fromDate: wageSheets.fromDate,
  toDate: wageSheets.toDate,
  hoursPerDay: wageSheets.hoursPerDay,
  otMultiplier: wageSheets.otMultiplier,
  totalPaise: wageSheets.totalPaise,
  status: wageSheets.status,
  docNo: wageSheets.docNo,
  journalEntryId: wageSheets.journalEntryId,
  createdBy: wageSheets.createdBy,
  createdAt: wageSheets.createdAt,
  updatedAt: wageSheets.updatedAt,
};

/** A wage sheet with its lines (labourer names), attachments and workflow history; 404 DOC_NOT_FOUND. */
export async function getWageSheet(db: DbOrTx, id: string) {
  const [sheet] = await db
    .select(headerColumns)
    .from(wageSheets)
    .innerJoin(projects, eq(projects.id, wageSheets.projectId))
    .where(eq(wageSheets.id, id));
  if (!sheet) throw docNotFound();
  const lines = await db
    .select({
      lineNo: wageSheetLines.lineNo,
      partyId: wageSheetLines.partyId,
      partyName: parties.name,
      presentDays: wageSheetLines.presentDays,
      halfDays: wageSheetLines.halfDays,
      days: wageSheetLines.days,
      otHours: wageSheetLines.otHours,
      dailyRatePaise: wageSheetLines.dailyRatePaise,
      otPaise: wageSheetLines.otPaise,
      amountPaise: wageSheetLines.amountPaise,
    })
    .from(wageSheetLines)
    .innerJoin(parties, eq(parties.id, wageSheetLines.partyId))
    .where(eq(wageSheetLines.sheetId, id))
    .orderBy(asc(wageSheetLines.lineNo));
  const [payment] = await db
    .select({ id: vouchers.id, docNo: vouchers.docNo, status: vouchers.status })
    .from(wageSheets)
    .innerJoin(vouchers, eq(vouchers.id, wageSheets.paymentVoucherId))
    .where(eq(wageSheets.id, id));
  return {
    ...sheet,
    lines,
    /** The voucher that pays the sheet, if one was made (Pass 7, 4.5). */
    paymentVoucher: payment ?? null,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}

export type WageSheetDetail = Awaited<ReturnType<typeof getWageSheet>>;

function snapshot(sheet: WageSheetDetail) {
  const { attachments: _files, history: _history, ...rest } = sheet;
  return rest;
}

/** Wage sheets (without lines), newest first. */
export async function listWageSheets(db: DbOrTx, filter: { status?: DocStatus; projectId?: string }) {
  const conds: Array<SQL | undefined> = [
    filter.status ? eq(wageSheets.status, filter.status) : undefined,
    filter.projectId ? eq(wageSheets.projectId, filter.projectId) : undefined,
  ];
  return db
    .select(headerColumns)
    .from(wageSheets)
    .innerJoin(projects, eq(projects.id, wageSheets.projectId))
    .where(and(...conds))
    .orderBy(desc(wageSheets.toDate), desc(wageSheets.createdAt));
}

export interface LabourBalance {
  /** Wages credited to 2120 (net of reversed wage postings). */
  wagesPostedPaise: number;
  /** Payments debited to 2120, e.g. kharchi (net of reversed payments). */
  paidPaise: number;
  /** Net debit on 1150 Labour Advances. */
  advancesPaise: number;
  /** wages − paid − advances: what the company still owes the labourer. */
  balancePaise: number;
}

/**
 * A labourer's position from the ledger (every journal entry is posted): 2120 Wages
 * Payable and 1150 Labour Advances lines tagged with the party. A reversal entry counts
 * against the side it undoes, so a cancelled wage sheet lowers wages rather than raising
 * payments. 404 PARTY_NOT_FOUND; 422 BAD_PARTY if not a labour party.
 */
export async function labourBalance(db: DbOrTx, partyId: string): Promise<LabourBalance> {
  const [party] = await db.select({ name: parties.name, type: parties.type }).from(parties).where(eq(parties.id, partyId));
  if (!party) throw new DomainError('PARTY_NOT_FOUND', 404, 'Party not found');
  if (party.type !== 'labour') throw new DomainError('BAD_PARTY', 422, `${party.name} is not a labour party`);

  const sum = (expr: SQL) => sql<number>`coalesce(sum(${expr}), 0)::bigint`.mapWith(Number);
  const isReversal = sql`${journalEntries.reversalOf} is not null`;
  const rows = await db
    .select({
      code: accounts.systemKey,
      debit: sum(sql`case when not (${isReversal}) then ${journalLines.debitPaise} else 0 end`),
      credit: sum(sql`case when not (${isReversal}) then ${journalLines.creditPaise} else 0 end`),
      reversedDebit: sum(sql`case when ${isReversal} then ${journalLines.debitPaise} else 0 end`),
      reversedCredit: sum(sql`case when ${isReversal} then ${journalLines.creditPaise} else 0 end`),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.partyId, partyId), inArray(accounts.systemKey, ['2120', '1150'])))
    .groupBy(accounts.systemKey);
  const zero = { debit: 0, credit: 0, reversedDebit: 0, reversedCredit: 0 };
  const payable = rows.find((r) => r.code === '2120') ?? zero;
  const advances = rows.find((r) => r.code === '1150') ?? zero;

  const wagesPostedPaise = payable.credit - payable.reversedDebit;
  const paidPaise = payable.debit - payable.reversedCredit;
  const advancesPaise = advances.debit + advances.reversedDebit - advances.credit - advances.reversedCredit;
  return { wagesPostedPaise, paidPaise, advancesPaise, balancePaise: wagesPostedPaise - paidPaise - advancesPaise };
}

type WageSheetDoc = WorkflowDoc & { fromDate: string; toDate: string };

const docColumns = {
  id: wageSheets.id,
  status: wageSheets.status,
  date: wageSheets.toDate,
  projectId: wageSheets.projectId,
  createdBy: wageSheets.createdBy,
  journalEntryId: wageSheets.journalEntryId,
  fromDate: wageSheets.fromDate,
  toDate: wageSheets.toDate,
};

registerDocType<WageSheetDoc>(DOC_TYPE, {
  table: wageSheets,

  async load(db, id) {
    const [row] = await db.select(docColumns).from(wageSheets).where(eq(wageSheets.id, id));
    return row ?? null;
  },

  async loadForUpdate(tx, id) {
    const [row] = await tx.select(docColumns).from(wageSheets).where(eq(wageSheets.id, id)).for('update');
    return row ?? null;
  },

  // Dated the last day of the sheet: Dr 5200 Direct Labour Wages (project) with the total,
  // Cr 2120 Wages Payable for each labourer.
  async post(tx, doc, actor) {
    const sheet = await getWageSheet(tx, doc.id);
    const wages = await systemAccount(tx, '5200');
    const payable = await systemAccount(tx, '2120');
    return postEntry(
      tx,
      {
        date: sheet.toDate,
        narration: `Wages ${sheet.projectCode} ${sheet.fromDate} to ${sheet.toDate}`,
        sourceType: DOC_TYPE,
        sourceId: sheet.id,
        prefix: WAGE_SHEET_PREFIX,
        lines: [
          { accountId: wages.id, projectId: sheet.projectId, debitPaise: sheet.totalPaise },
          ...sheet.lines.map((l) => ({ accountId: payable.id, partyId: l.partyId, creditPaise: l.amountPaise })),
        ],
      },
      actor,
    );
  },

  // A sheet with a live payment voucher stays: discard or cancel the voucher first.
  async beforeCancel(tx, doc) {
    const [paid] = await tx
      .select({ docNo: vouchers.docNo })
      .from(wageSheets)
      .innerJoin(vouchers, eq(vouchers.id, wageSheets.paymentVoucherId))
      .where(and(eq(wageSheets.id, doc.id), ne(vouchers.status, 'cancelled')));
    if (paid) throw new DomainError('WAGE_SHEET_PAID', 409, ERROR_MESSAGES.WAGE_SHEET_PAID(paid.docNo));
  },

  // A cancelled (reversed) or discarded sheet lets go of its attendance: it can be edited
  // and billed again.
  async onCancelled(tx, doc) {
    await tx.update(attendance).set({ wageSheetId: null }).where(eq(attendance.wageSheetId, doc.id));
  },

  // The office only: supervisors never see wage sheets (rates and amounts).
  canRead: (user) => user.role !== 'supervisor',

  async listByStatus(db, statuses): Promise<DocSummary[]> {
    return db
      .select({
        id: wageSheets.id,
        status: wageSheets.status,
        date: wageSheets.toDate,
        amountPaise: wageSheets.totalPaise,
        narration: sql<string>`'Wages ' || ${projects.code} || ' ' || ${wageSheets.fromDate} || ' to ' || ${wageSheets.toDate}`,
        projectId: wageSheets.projectId,
        createdBy: wageSheets.createdBy,
        createdAt: wageSheets.createdAt,
      })
      .from(wageSheets)
      .innerJoin(projects, eq(projects.id, wageSheets.projectId))
      .where(inArray(wageSheets.status, statuses));
  },
});

/**
 * Pays a posted wage sheet (409 NOT_POSTED otherwise) in one draft payment voucher: Dr 2120
 * per labourer for the sheet's wage; with `setOffAdvances`, Cr 1150 per labourer for the open
 * advance up to the wage; Cr the cash or bank account for the rest (a journal voucher when
 * advances cover it all). The voucher then goes through the normal approval, numbering and
 * period lock. Pressing pay again returns the same voucher (`created: false`) unless it was
 * discarded or cancelled.
 */
export async function payWageSheet(tx: Tx, id: string, input: WageSheetPay, actor: Actor, audit: AuditInfo = {}) {
  const [sheet] = await tx.select().from(wageSheets).where(eq(wageSheets.id, id)).for('update');
  if (!sheet) throw docNotFound();
  if (sheet.status !== 'posted') throw new DomainError('NOT_POSTED', 409, ERROR_MESSAGES.NOT_POSTED);
  if (sheet.paymentVoucherId) {
    const [v] = await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, sheet.paymentVoucherId));
    if (v && v.status !== 'cancelled') return { voucher: await getVoucher(tx, sheet.paymentVoucherId), created: false };
  }
  const [cash] = await tx.select({ id: accounts.id, isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.cashBankAccountId));
  if (!cash?.isCashBank) throw new DomainError('WAGE_PAYMENT_ACCOUNT', 422, ERROR_MESSAGES.WAGE_PAYMENT_ACCOUNT);

  const payable = (await systemAccount(tx, '2120')).id;
  const advances = (await systemAccount(tx, '1150')).id;
  const wages = await tx
    .select({ partyId: wageSheetLines.partyId, name: parties.name, amountPaise: wageSheetLines.amountPaise })
    .from(wageSheetLines)
    .innerJoin(parties, eq(parties.id, wageSheetLines.partyId))
    .where(eq(wageSheetLines.sheetId, id))
    .orderBy(asc(wageSheetLines.lineNo));
  const lines: VoucherLine[] = [];
  let setOff = 0;
  for (const l of wages) lines.push({ accountId: payable, partyId: l.partyId, debitPaise: l.amountPaise, narration: `Wages: ${l.name}` });
  if (input.setOffAdvances) {
    for (const l of wages) {
      const open = Math.max(0, (await labourBalance(tx, l.partyId)).advancesPaise);
      const amount = Math.min(open, l.amountPaise);
      if (amount > 0) {
        setOff += amount;
        lines.push({ accountId: advances, partyId: l.partyId, creditPaise: amount, narration: `Advance set off: ${l.name}` });
      }
    }
  }
  const cashPaise = sheet.totalPaise - setOff;
  if (cashPaise > 0) lines.push({ accountId: cash.id, creditPaise: cashPaise });
  const voucher = await createVoucher(
    tx,
    {
      type: cashPaise > 0 ? 'payment' : 'journal',
      date: todayIst(),
      narration: `Wages ${sheet.docNo} (${sheet.fromDate} to ${sheet.toDate})${setOff > 0 ? ', advances set off' : ''}`,
      projectId: sheet.projectId,
      lines,
    },
    actor,
    audit,
  );
  await tx.update(wageSheets).set({ paymentVoucherId: voucher.id }).where(eq(wageSheets.id, id));
  await writeAudit(tx, { actor, ...audit, action: 'pay', entity: 'wage_sheets', entityId: id, after: { paymentVoucherId: voucher.id, setOffPaise: setOff } });
  return { voucher, created: true };
}
