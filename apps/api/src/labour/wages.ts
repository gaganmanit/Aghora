import { and, asc, between, desc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { ERROR_MESSAGES, WAGE_SHEET_PREFIX, wageAmount, type DocStatus, type LabourSkill, type MinDailyWage, type VoucherLine, type WageSheetCreate, type WageSheetPay } from '@aghora/shared';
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
import { clipShare, shareText, type ShareLang } from '../messages/shareTexts.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { attendance, attendanceShares, wageSheetLines, wageSheets } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { voucherLines, vouchers, type VoucherLineRow } from '../db/schema/vouchers.js';
import { createVoucher, getVoucher, registerVoucherGuard } from '../vouchers/service.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { dateText, rupeesText } from '../alerts/text.js';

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
 * (nothing to pay), LABOUR_RATE_MISSING (a labourer with no daily rate).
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
  // Pass 9, 4.1: a labourer added on site has no rate until the office sets it; the sheet waits.
  const missing = labourers.filter((l) => !(l.dailyRatePaise !== null && l.dailyRatePaise > 0));
  if (missing.length > 0) {
    throw new DomainError('LABOUR_RATE_MISSING', 422, ERROR_MESSAGES.LABOUR_RATE_MISSING(missing.length));
  }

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
  legacyPayment: wageSheets.legacyPayment,
  earlierPaymentsConfirmedBy: wageSheets.earlierPaymentsConfirmedBy,
  earlierPaymentsConfirmedAt: wageSheets.earlierPaymentsConfirmedAt,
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
      skill: parties.skill,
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
  const live = payment && payment.status !== 'cancelled';
  const split = live ? await paymentSplit(db, payment.id) : null;
  const minimum = await getSetting<MinDailyWage | null>(db, 'labour.min_daily_wage').catch(() => null);
  const [confirmer] = sheet.earlierPaymentsConfirmedBy
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, sheet.earlierPaymentsConfirmedBy))
    : [];
  return {
    ...sheet,
    /** Who confirmed the earlier payments of a sheet from before Pass 7 were checked (re-review N-2). */
    earlierPaymentsConfirmedByName: confirmer?.name ?? null,
    /**
     * Per line, from the sheet's own payment voucher (Pass 8, 4.1): the advance it sets off and
     * the cash it pays (Dr 2120 less Cr 1150). Null while the sheet has no live payment voucher.
     */
    lines: lines.map(({ skill, ...l }) => {
      const p = split?.get(l.partyId);
      return { ...l, belowMinimum: belowMinimum(minimum, skill, l.dailyRatePaise), setOffPaise: split ? (p?.setOffPaise ?? 0) : null, netPaidPaise: split ? (p ? p.paidPaise - p.setOffPaise : 0) : null };
    }),
    /** The voucher that pays the sheet, if one was made (Pass 7, 4.5). */
    paymentVoucher: payment ?? null,
    /** Posted, no payment voucher of its own, and nothing left to pay: earlier vouchers paid it. */
    paidEarlier: sheet.status === 'posted' && !live && (await sheetPayable(db, { ...sheet, lines })).payPaise === 0,
    attachments: await attachmentsOf(db, DOC_TYPE, id),
    history: await historyOf(db, DOC_TYPE, id),
  };
}

export type WageSheetDetail = Awaited<ReturnType<typeof getWageSheet>>;

/**
 * Pass 8, 4.2 (research L2): the minimum for the labourer's skill when their rate is below it, as
 * the owner entered it from the MP notification. A warning only; null without a skill or minimum.
 */
export function belowMinimum(minimum: MinDailyWage | null, skill: LabourSkill | null, ratePaise: number): { skill: LabourSkill; minimumPaise: number } | null {
  const floor = skill && minimum ? minimum[skill] : null;
  return floor != null && ratePaise < floor ? { skill: skill!, minimumPaise: floor } : null;
}

/** Per labourer on a payment voucher: wages paid (Dr 2120) and advance set off (Cr 1150). */
async function paymentSplit(db: DbOrTx, voucherId: string) {
  const payable = (await systemAccount(db, '2120')).id;
  const advances = (await systemAccount(db, '1150')).id;
  const rows = await db
    .select({ partyId: voucherLines.partyId, accountId: voucherLines.accountId, debitPaise: voucherLines.debitPaise, creditPaise: voucherLines.creditPaise })
    .from(voucherLines)
    .where(and(eq(voucherLines.voucherId, voucherId), inArray(voucherLines.accountId, [payable, advances])));
  const out = new Map<string, { paidPaise: number; setOffPaise: number }>();
  for (const r of rows) {
    if (!r.partyId) continue;
    const p = out.get(r.partyId) ?? { paidPaise: 0, setOffPaise: 0 };
    if (r.accountId === payable) p.paidPaise += r.debitPaise - r.creditPaise;
    else p.setOffPaise += r.creditPaise - r.debitPaise;
    out.set(r.partyId, p);
  }
  return out;
}

/**
 * Pass 8, 4.1 (research L1): one labourer's wage slip as plain text for WhatsApp, with their own
 * figures only, and their phone. 404 when the labourer is not on the sheet.
 */
export async function wageSlip(
  db: DbOrTx,
  sheetId: string,
  partyId: string,
  asked?: ShareLang,
): Promise<{ text: string; phone: string | null; lang: ShareLang }> {
  const sheet = await getWageSheet(db, sheetId);
  const line = sheet.lines.find((l) => l.partyId === partyId);
  if (!line) throw new DomainError('NOT_ON_WAGE_SHEET', 404, ERROR_MESSAGES.NOT_ON_WAGE_SHEET);
  const [party] = await db.select({ phone: parties.phone, language: parties.language }).from(parties).where(eq(parties.id, partyId));
  // Pass 13, 1.7: in the labourer's language unless the screen asks for the other one.
  const lang: ShareLang = asked ?? (party?.language === 'hi' ? 'hi' : 'en');
  const paid = line.netPaidPaise === null
    ? shareText(lang, 'wage_unpaid')
    : shareText(lang, 'wage_paid', {
      setOff: rupeesText(line.setOffPaise ?? 0),
      paid: rupeesText(line.netPaidPaise),
      awaiting: sheet.paymentVoucher?.status === 'posted' ? '' : shareText(lang, 'wage_awaiting'),
    });
  const text = shareText(lang, 'wage_slip', {
    from: dateText(sheet.fromDate),
    to: dateText(sheet.toDate),
    site: sheet.projectName,
    days: Number(line.days),
    ot: line.otHours,
    wages: rupeesText(line.amountPaise),
    paid,
  });
  return { text: clipShare(text, lang), phone: party?.phone ?? null, lang };
}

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
export async function labourBalance(db: DbOrTx, partyId: string, asOf?: string): Promise<LabourBalance> {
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
    // Pass 10, 3.7: `asOf` gives the position at the end of that day (the labour register).
    .where(and(eq(journalLines.partyId, partyId), inArray(accounts.systemKey, ['2120', '1150']), asOf ? sql`${journalEntries.date} <= ${asOf}` : undefined))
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
  postsToLedger: true,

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
    // Pass 12, 3.4: a day worked half here and half on another job is paid once on this sheet;
    // half that day's wage is costed on the other job's project. The totals do not change.
    const rate = new Map(sheet.lines.map((l) => [l.partyId, l.dailyRatePaise]));
    const halves = await tx
      .select({ partyId: attendance.partyId, projectId: attendanceShares.projectId })
      .from(attendanceShares)
      .innerJoin(attendance, eq(attendance.id, attendanceShares.attendanceId))
      .where(eq(attendance.wageSheetId, sheet.id));
    const elsewhere = new Map<string, number>();
    for (const h of halves) elsewhere.set(h.projectId, (elsewhere.get(h.projectId) ?? 0) + Math.round((rate.get(h.partyId) ?? 0) / 2));
    const movedPaise = [...elsewhere.values()].reduce((s, x) => s + x, 0);
    const wageLines = [
      { accountId: wages.id, projectId: sheet.projectId, debitPaise: sheet.totalPaise - movedPaise },
      ...[...elsewhere].filter(([, paise]) => paise > 0).map(([projectId, paise]) => ({ accountId: wages.id, projectId, debitPaise: paise })),
    ].filter((l) => l.debitPaise > 0);
    return postEntry(
      tx,
      {
        date: sheet.toDate,
        narration: `Wages ${sheet.projectCode} ${sheet.fromDate} to ${sheet.toDate}`,
        sourceType: DOC_TYPE,
        sourceId: sheet.id,
        prefix: WAGE_SHEET_PREFIX,
        lines: [
          ...wageLines,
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

const LIVE: DocStatus[] = ['draft', 'submitted', 'verified'];
const AHEAD: DocStatus[] = ['submitted', 'verified'];

/**
 * Per labourer, from the ledger and the vouchers still waiting: 2120 owed (credit minus debit,
 * posted) and 1150 advance (debit minus credit, posted), less what waiting vouchers in
 * `statuses` (other than `excludeVoucherId`) already pay or set off.
 */
async function openPerParty(db: DbOrTx, partyIds: string[], statuses: DocStatus[], excludeVoucherId?: string) {
  const payable = (await systemAccount(db, '2120')).id;
  const advances = (await systemAccount(db, '1150')).id;
  const out = new Map(partyIds.map((p) => [p, { owedPaise: 0, advancePaise: 0, waitingPaidPaise: 0, waitingSetOffPaise: 0 }]));
  if (partyIds.length === 0) return out;
  const posted = await db
    .select({
      partyId: journalLines.partyId,
      owed: sql<number>`coalesce(sum(case when ${journalLines.accountId} = ${payable} then ${journalLines.creditPaise} - ${journalLines.debitPaise} else 0 end), 0)::bigint`.mapWith(Number),
      advance: sql<number>`coalesce(sum(case when ${journalLines.accountId} = ${advances} then ${journalLines.debitPaise} - ${journalLines.creditPaise} else 0 end), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .where(and(inArray(journalLines.partyId, partyIds), inArray(journalLines.accountId, [payable, advances])))
    .groupBy(journalLines.partyId);
  for (const r of posted) Object.assign(out.get(r.partyId!)!, { owedPaise: r.owed, advancePaise: r.advance });
  if (statuses.length > 0) {
    const waiting = await db
      .select({
        partyId: voucherLines.partyId,
        paid: sql<number>`coalesce(sum(case when ${voucherLines.accountId} = ${payable} then ${voucherLines.debitPaise} - ${voucherLines.creditPaise} else 0 end), 0)::bigint`.mapWith(Number),
        setOff: sql<number>`coalesce(sum(case when ${voucherLines.accountId} = ${advances} then ${voucherLines.creditPaise} - ${voucherLines.debitPaise} else 0 end), 0)::bigint`.mapWith(Number),
      })
      .from(voucherLines)
      .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
      .where(and(
        inArray(voucherLines.partyId, partyIds),
        inArray(voucherLines.accountId, [payable, advances]),
        inArray(vouchers.status, statuses),
        excludeVoucherId ? ne(vouchers.id, excludeVoucherId) : undefined,
      ))
      .groupBy(voucherLines.partyId);
    for (const r of waiting) Object.assign(out.get(r.partyId!)!, { waitingPaidPaise: r.paid, waitingSetOffPaise: r.setOff });
  }
  return out;
}

export interface EarlierPayment {
  voucherId: string;
  docNo: string | null;
  date: string;
  status: DocStatus;
  partyId: string;
  partyName: string;
  amountPaise: number;
}

/** Vouchers (not cancelled) dated from `fromDate` that debit 2120 for any of the labourers: the earlier payments of a pre-Pass 7 sheet. */
async function earlierPaymentsTo(db: DbOrTx, partyIds: string[], fromDate: string): Promise<EarlierPayment[]> {
  if (partyIds.length === 0) return [];
  const payable = (await systemAccount(db, '2120')).id;
  return db
    .select({
      voucherId: vouchers.id,
      docNo: vouchers.docNo,
      date: vouchers.date,
      status: vouchers.status,
      partyId: sql<string>`${voucherLines.partyId}`,
      partyName: parties.name,
      amountPaise: sql<number>`sum(${voucherLines.debitPaise})::bigint`.mapWith(Number),
    })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .innerJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(and(
      inArray(voucherLines.partyId, partyIds),
      eq(voucherLines.accountId, payable),
      sql`${voucherLines.debitPaise} > 0`,
      ne(vouchers.status, 'cancelled'),
      sql`${vouchers.date} >= ${fromDate}`,
    ))
    .groupBy(vouchers.id, vouchers.docNo, vouchers.date, vouchers.status, voucherLines.partyId, parties.name)
    .orderBy(asc(vouchers.date), asc(parties.name));
}

/**
 * What "Pay" would pay on a sheet (Pass 7 review I-5, I-6). Per labourer it pays the sheet's
 * wage, but never more than is still owed on 2120: posted wages less posted payments (kharchi,
 * hand payments) less what other waiting vouchers already pay. Of the part not paid,
 * `paidPaise` is what posted payments already paid and `waitingPaise` what waiting vouchers
 * (draft, submitted, verified) are paying. It sets off the posted advance less what other
 * waiting vouchers already set off, never more than it pays. For a sheet from before Pass 7
 * (`legacy`) it also lists the vouchers that paid its labourers from the sheet's first day, for
 * the owner to check, and who confirmed them and when.
 */
export async function sheetPayable(
  db: DbOrTx,
  sheet: {
    id: string;
    fromDate: string;
    legacyPayment: boolean;
    earlierPaymentsConfirmedBy?: string | null;
    earlierPaymentsConfirmedAt?: Date | null;
    lines: Array<{ partyId: string; partyName: string; amountPaise: number }>;
  },
) {
  const partyIds = [...new Set(sheet.lines.map((l) => l.partyId))];
  const open = await openPerParty(db, partyIds, LIVE);
  const left = new Map(
    [...open].map(([p, o]) => [p, { posted: Math.max(0, o.owedPaise), owed: Math.max(0, o.owedPaise - o.waitingPaidPaise), advance: Math.max(0, o.advancePaise - o.waitingSetOffPaise) }]),
  );
  const lines = sheet.lines.map((l) => {
    const room = left.get(l.partyId)!;
    const postedPaise = Math.min(l.amountPaise, room.posted);
    const payPaise = Math.min(l.amountPaise, room.owed);
    const setOffPaise = Math.min(payPaise, room.advance);
    room.posted -= postedPaise;
    room.owed -= payPaise;
    room.advance -= setOffPaise;
    return {
      partyId: l.partyId,
      partyName: l.partyName,
      wagePaise: l.amountPaise,
      paidPaise: l.amountPaise - postedPaise,
      waitingPaise: postedPaise - payPaise,
      payPaise,
      advancePaise: setOffPaise,
    };
  });
  const payPaise = lines.reduce((t, l) => t + l.payPaise, 0);
  const earlierPayments = sheet.legacyPayment ? await earlierPaymentsTo(db, partyIds, sheet.fromDate) : [];
  return {
    legacy: sheet.legacyPayment,
    confirmedBy: sheet.earlierPaymentsConfirmedBy ?? null,
    confirmedAt: sheet.earlierPaymentsConfirmedAt ?? null,
    payPaise,
    setOffPaise: lines.reduce((t, l) => t + l.advancePaise, 0),
    paidEarlier: payPaise === 0,
    lines,
    earlierPayments,
  };
}

/**
 * The owner's one-time "earlier payments checked" on a posted wage sheet from before Pass 7
 * (re-review N-2). Records who and when on the sheet and writes an audit row listing the earlier
 * vouchers the owner was shown. After it, whoever makes payment vouchers (normally the
 * accountant) presses Pay, and the owner approves that voucher as checker. A second press
 * changes nothing. 403 FORBIDDEN unless the owner; 409 NOT_LEGACY_WAGE_SHEET unless the sheet is
 * posted and from before Pass 7.
 */
export async function confirmEarlierPayments(tx: Tx, id: string, actor: Actor, audit: AuditInfo = {}) {
  if (actor.role !== 'owner') throw new DomainError('FORBIDDEN', 403, 'Only the owner confirms the earlier payments of a wage sheet');
  const [sheet] = await tx.select().from(wageSheets).where(eq(wageSheets.id, id)).for('update');
  if (!sheet) throw docNotFound();
  if (sheet.status !== 'posted' || !sheet.legacyPayment) {
    throw new DomainError('NOT_LEGACY_WAGE_SHEET', 409, ERROR_MESSAGES.NOT_LEGACY_WAGE_SHEET);
  }
  if (!sheet.earlierPaymentsConfirmedAt) {
    const partyIds = (await tx.selectDistinct({ partyId: wageSheetLines.partyId }).from(wageSheetLines).where(eq(wageSheetLines.sheetId, id))).map((r) => r.partyId);
    const earlier = await earlierPaymentsTo(tx, partyIds, sheet.fromDate);
    const [row] = await tx
      .update(wageSheets)
      .set({ earlierPaymentsConfirmedBy: actor.id, earlierPaymentsConfirmedAt: new Date() })
      .where(eq(wageSheets.id, id))
      .returning({ at: wageSheets.earlierPaymentsConfirmedAt });
    await writeAudit(tx, {
      actor, ...audit, action: 'confirm_earlier_payments', entity: 'wage_sheets', entityId: id,
      after: {
        earlierPaymentsConfirmedBy: actor.id,
        earlierPaymentsConfirmedAt: row!.at,
        earlierPayments: earlier.map((e) => ({ voucherId: e.voucherId, docNo: e.docNo, date: e.date, status: e.status, partyId: e.partyId, amountPaise: e.amountPaise })),
      },
    });
  }
  return getWageSheet(tx, id);
}

/**
 * Locks the labourers' party rows in one order, so Pay and the wage voucher checks take turns per
 * labourer. NO KEY UPDATE, not UPDATE (re-review N-1): it still makes two of these wait for each
 * other, but lets the foreign-key check of a journal or voucher line for the labourer (KEY SHARE)
 * through, so an ordinary payment that holds the PV series is not deadlocked against a wage voucher.
 */
async function lockLabourers(tx: Tx, partyIds: string[]): Promise<void> {
  if (partyIds.length === 0) return;
  await tx.select({ id: parties.id }).from(parties).where(inArray(parties.id, partyIds)).orderBy(asc(parties.id)).for('no key update');
}

/**
 * Pays a posted wage sheet (409 NOT_POSTED otherwise) in one draft payment voucher: Dr 2120
 * per labourer for what is still owed on the sheet (`sheetPayable`; 409 WAGES_ALREADY_PAID when
 * nothing is); with `setOffAdvances`, Cr 1150 per labourer for the advance not already set off
 * by another waiting voucher, up to the wage; Cr the cash or bank account for the rest (a
 * journal voucher when advances cover it all). A sheet from before Pass 7 needs the owner's
 * `confirmEarlierPayments` first (409 WAGES_OWNER_CONFIRM); then anyone who makes payment
 * vouchers presses Pay, so the owner can approve as checker (re-review N-2). The 2120 cap
 * applies either way. The labourers are locked first, so two
 * presses take turns. The voucher then goes through the normal approval, numbering and period
 * lock. Pressing pay again returns the same voucher (`created: false`) unless it was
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
    .select({ partyId: wageSheetLines.partyId, partyName: parties.name, amountPaise: wageSheetLines.amountPaise })
    .from(wageSheetLines)
    .innerJoin(parties, eq(parties.id, wageSheetLines.partyId))
    .where(eq(wageSheetLines.sheetId, id))
    .orderBy(asc(wageSheetLines.lineNo));
  await lockLabourers(tx, [...new Set(wages.map((l) => l.partyId))]);
  const plan = await sheetPayable(tx, { ...sheet, lines: wages });
  if (plan.payPaise === 0) throw new DomainError('WAGES_ALREADY_PAID', 409, ERROR_MESSAGES.WAGES_ALREADY_PAID);
  if (sheet.legacyPayment && !sheet.earlierPaymentsConfirmedAt) {
    throw new DomainError('WAGES_OWNER_CONFIRM', 409, ERROR_MESSAGES.WAGES_OWNER_CONFIRM);
  }
  const lines: VoucherLine[] = [];
  let setOff = 0;
  for (const l of plan.lines) {
    if (l.payPaise > 0) lines.push({ accountId: payable, partyId: l.partyId, debitPaise: l.payPaise, narration: `Wages: ${l.partyName}` });
  }
  if (input.setOffAdvances) {
    for (const l of plan.lines) {
      if (l.advancePaise > 0) {
        setOff += l.advancePaise;
        lines.push({ accountId: advances, partyId: l.partyId, creditPaise: l.advancePaise, narration: `Advance set off: ${l.partyName}` });
      }
    }
  }
  const cashPaise = plan.payPaise - setOff;
  if (cashPaise > 0) lines.push({ accountId: cash.id, creditPaise: cashPaise });
  const voucher = await createVoucher(
    tx,
    {
      type: cashPaise > 0 ? 'payment' : 'journal',
      date: todayIst(),
      instrumentRef: cashPaise > 0 ? (input.instrumentRef ?? null) : null,
      narration: `Wages ${sheet.docNo} (${sheet.fromDate} to ${sheet.toDate})${setOff > 0 ? ', advances set off' : ''}`,
      projectId: sheet.projectId,
      lines,
    },
    actor,
    audit,
  );
  await tx.update(wageSheets).set({ paymentVoucherId: voucher.id }).where(eq(wageSheets.id, id));
  await writeAudit(tx, {
    actor, ...audit, action: 'pay', entity: 'wage_sheets', entityId: id,
    after: { paymentVoucherId: voucher.id, payPaise: plan.payPaise, setOffPaise: setOff, ...(sheet.legacyPayment ? { earlierPaymentsConfirmedBy: sheet.earlierPaymentsConfirmedBy } : {}) },
  });
  return { voucher, created: true };
}

/**
 * A wage sheet's payment voucher, when it is submitted and approved (Pass 7 review I-5, I-6):
 * with its labourers locked, each one's Dr 2120 must not be more than is still owed, and its
 * Cr 1150 not more than the open advance. At submit, vouchers already submitted or verified
 * count against both; at approval only what is posted does, so the first approved wins and a
 * voucher whose wage or advance was taken meanwhile is refused (WAGES_ALREADY_PAID,
 * ADVANCE_ALREADY_SET_OFF).
 */
async function assertWageVoucher(tx: Tx, doc: { id: string }, lines: VoucherLineRow[], step: 'submit' | 'approve') {
  const [sheet] = await tx.select({ id: wageSheets.id }).from(wageSheets).where(eq(wageSheets.paymentVoucherId, doc.id));
  if (!sheet) return;
  const payable = (await systemAccount(tx, '2120')).id;
  const advances = (await systemAccount(tx, '1150')).id;
  const claims = new Map<string, { paid: number; setOff: number }>();
  for (const l of lines) {
    if (!l.partyId || (l.accountId !== payable && l.accountId !== advances)) continue;
    const c = claims.get(l.partyId) ?? { paid: 0, setOff: 0 };
    if (l.accountId === payable) c.paid += l.debitPaise - l.creditPaise;
    else c.setOff += l.creditPaise - l.debitPaise;
    claims.set(l.partyId, c);
  }
  const partyIds = [...claims.keys()];
  if (partyIds.length === 0) return;
  await lockLabourers(tx, partyIds);
  const open = await openPerParty(tx, partyIds, step === 'submit' ? AHEAD : [], doc.id);
  const names = new Map((await tx.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, partyIds))).map((p) => [p.id, p.name]));
  for (const [partyId, c] of claims) {
    const o = open.get(partyId)!;
    if (c.paid > o.owedPaise - o.waitingPaidPaise) throw new DomainError('WAGES_ALREADY_PAID', 409, ERROR_MESSAGES.WAGES_PAID_ELSEWHERE(names.get(partyId)!));
    if (c.setOff > 0 && c.setOff > o.advancePaise - o.waitingSetOffPaise) {
      throw new DomainError('ADVANCE_ALREADY_SET_OFF', 409, ERROR_MESSAGES.ADVANCE_ALREADY_SET_OFF(names.get(partyId)!));
    }
  }
}

registerVoucherGuard({
  beforeSubmit: (tx, doc, lines) => assertWageVoucher(tx, doc, lines, 'submit'),
  beforeApprove: (tx, doc, lines) => assertWageVoucher(tx, doc, lines, 'approve'),
});

/** A posted wage sheet not yet paid (Pass 10, 3.6 and 3.8). */
export interface UnpaidWageSheet {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  fromDate: string;
  toDate: string;
  totalPaise: number;
  labourers: number;
}

/**
 * Posted wage sheets not paid, by the paid rule of labour balances: no posted payment voucher,
 * and not a sheet from before Pass 7 (`legacy_payment`) whose earlier payments the owner confirmed.
 */
export async function unpaidWageSheets(db: DbOrTx, f: { projectId?: string } = {}): Promise<UnpaidWageSheet[]> {
  const rows = await db.execute<{ id: string; doc_no: string | null; project_id: string; project_code: string; from_date: string; to_date: string; total_paise: string; labourers: number }>(sql`
    select ws.id, ws.doc_no, ws.project_id, p.code as project_code, ws.from_date::text as from_date, ws.to_date::text as to_date,
      ws.total_paise::text as total_paise,
      (select count(distinct l.party_id)::int from wage_sheet_lines l where l.sheet_id = ws.id) as labourers
    from wage_sheets ws
    join projects p on p.id = ws.project_id
    where ws.status = 'posted'
      ${f.projectId ? sql`and ws.project_id = ${f.projectId}` : sql``}
      and not exists (select 1 from vouchers v where v.id = ws.payment_voucher_id and v.status = 'posted')
      and not (ws.legacy_payment and ws.earlier_payments_confirmed_by is not null)
    order by ws.to_date, ws.doc_no`);
  return rows.rows.map((r) => ({
    id: r.id, docNo: r.doc_no, projectId: r.project_id, projectCode: r.project_code, fromDate: r.from_date, toDate: r.to_date,
    totalPaise: Number(r.total_paise), labourers: Number(r.labourers),
  }));
}

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Pass 10, 3.8 (research L2): the last day to pay a wage sheet, read from its dates (Code on
 * Wages 2019, section 17; CA to confirm). A sheet of up to 16 days is a weekly or fortnightly
 * period: two days after it ends. A longer one is monthly: the 7th of the month after it ends.
 */
export function wagePaymentDue(sheet: { fromDate: string; toDate: string }): string {
  const days = Math.round((Date.parse(`${sheet.toDate}T00:00:00Z`) - Date.parse(`${sheet.fromDate}T00:00:00Z`)) / 86_400_000) + 1;
  if (days <= 16) return addDays(sheet.toDate, 2);
  const y = Number(sheet.toDate.slice(0, 4));
  const m = Number(sheet.toDate.slice(5, 7));
  return m === 12 ? `${y + 1}-01-07` : `${y}-${String(m + 1).padStart(2, '0')}-07`;
}
