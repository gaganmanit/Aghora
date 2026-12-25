import { eq } from 'drizzle-orm';
import { areaValuePaise, formatINR, JOB_MONEY_TEXT, TRADE_LABEL, TRADES, worksByTrade, type Trade } from '@aghora/shared';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { parties } from '../db/schema/masters.js';
import { bookings, worksFinalAccounts } from '../db/schema/sales.js';
import { seesCost } from '../sales/tiers.js';
import { jobBilling } from './bills.js';
import { jobCostByTrade } from './costs.js';
import { jobLinesOf, worksBooking } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 4.7 (research AN1): one job's money, by line and trade. Per line: quoted, measured
 * (verified, at the line's rate) and billed (posted works bills); for owner and manager the
 * estimated margin against our cost rate. Per trade: its own labour, contractor and material cost
 * from the books, and its margin so far (billed less cost). A Not assigned row and the ledger figure
 * close it, so the rows add up to the books. Cost per line is not invented.
 */
export interface JobMoneyLine {
  jobLineId: string;
  lineNo: number;
  description: string;
  unit: string;
  agreedQty: string;
  ratePaise: number;
  quotedPaise: number;
  measuredQty: string;
  measuredPaise: number;
  billedQty: string;
  billedPaise: number;
  costRatePaise?: number | null;
  marginPaise?: number | null;
  marginNote?: string | null;
}

export interface JobMoneyTrade {
  trade: Trade;
  label: string;
  lines: JobMoneyLine[];
  quotedPaise: number;
  measuredPaise: number;
  billedPaise: number;
  labourPaise: number | null;
  contractorPaise: number | null;
  materialPaise: number | null;
  costPaise: number | null;
  /** Billed value of its lines less its cost; "actual so far" while the job runs. */
  marginSoFarPaise: number | null;
  /** Why the cost is not shown (shared project, or tagged cost above the books), else null. */
  costNote: string | null;
}

export async function jobMoney(db: DbOrTx, user: Pick<AuthUser, 'role'>, bookingId: string) {
  const b = await worksBooking(db, bookingId);
  const [head] = await db
    .select({ projectCode: projects.code, projectName: projects.name, clientName: parties.name, finalStatus: worksFinalAccounts.status })
    .from(bookings)
    .leftJoin(projects, eq(projects.id, bookings.projectId))
    .leftJoin(parties, eq(parties.id, bookings.clientPartyId))
    .leftJoin(worksFinalAccounts, eq(worksFinalAccounts.bookingId, bookings.id))
    .where(eq(bookings.id, bookingId));
  const [lines, progress, billing, cost] = await Promise.all([jobLinesOf(db, bookingId), jobProgress(db, bookingId), jobBilling(db, bookingId), jobCostByTrade(db, bookingId)]);
  const withCost = seesCost(user.role);
  const measured = new Map(progress.map((p) => [p.jobLineId, p.measuredQty]));
  const billed = new Map(billing.lines.map((l) => [l.jobLineId, l]));

  const moneyLines = lines.map((l) => {
    const measuredQty = measured.get(l.id) ?? '0.000';
    const bill = billed.get(l.id);
    const quotedPaise = areaValuePaise(l.agreedQty, l.ratePaise);
    const line: JobMoneyLine & { trade: Trade; amountPaise: number } = {
      jobLineId: l.id,
      lineNo: l.lineNo,
      trade: l.trade,
      description: l.description,
      unit: l.unit,
      agreedQty: l.agreedQty,
      ratePaise: l.ratePaise,
      quotedPaise,
      amountPaise: quotedPaise,
      measuredQty,
      measuredPaise: areaValuePaise(measuredQty, l.ratePaise),
      billedQty: bill?.postedQty ?? '0.000',
      billedPaise: bill?.postedAmountPaise ?? 0,
    };
    if (withCost) {
      const known = l.costRatePaise !== null && l.costRatePaise !== undefined;
      line.costRatePaise = l.costRatePaise ?? null;
      line.marginPaise = known ? quotedPaise - areaValuePaise(l.agreedQty, l.costRatePaise!) : null;
      line.marginNote = known ? null : JOB_MONEY_TEXT.cannotCheck;
    }
    return line;
  });

  const overTagged = cost.notAssignedPaise < 0;
  const costNote = cost.shared ? JOB_MONEY_TEXT.shared : overTagged ? JOB_MONEY_TEXT.overTagged : null;
  const costs = new Map(cost.byTrade.map((c) => [c.trade, c]));
  const groups = worksByTrade(moneyLines);
  // A trade with cost but no line of the job still shows, after the job's own trades.
  for (const c of cost.byTrade) if (!groups.some((g) => g.trade === c.trade)) groups.push({ trade: c.trade, lines: [], subtotalPaise: 0 });
  const trades: JobMoneyTrade[] = groups.map((g) => {
    const c = costs.get(g.trade);
    const billedPaise = g.lines.reduce((s, l) => s + l.billedPaise, 0);
    const split = costNote === null;
    const labour = split ? (c?.labourPaise ?? 0) : null;
    const contractor = split ? (c?.contractorPaise ?? 0) : null;
    const material = split ? (c?.materialPaise ?? 0) : null;
    const costPaise = split ? labour! + contractor! + material! : null;
    return {
      trade: g.trade,
      label: TRADE_LABEL[g.trade],
      lines: g.lines.map(({ trade: _t, amountPaise: _a, ...l }) => l),
      quotedPaise: g.subtotalPaise,
      measuredPaise: g.lines.reduce((s, l) => s + l.measuredPaise, 0),
      billedPaise,
      labourPaise: labour,
      contractorPaise: contractor,
      materialPaise: material,
      costPaise,
      marginSoFarPaise: costPaise === null ? null : billedPaise - costPaise,
      costNote,
    };
  });
  trades.sort((x, y) => (x.lines.length === 0 ? 1 : 0) - (y.lines.length === 0 ? 1 : 0) || TRADES.indexOf(x.trade) - TRADES.indexOf(y.trade));
  const signed = head?.finalStatus === 'signed';
  return {
    bookingId,
    bookingNo: b.bookingNo,
    projectId: b.projectId,
    projectCode: head?.projectCode ?? null,
    projectName: head?.projectName ?? null,
    clientName: head?.clientName ?? null,
    /** While the final account is not signed, margins are "actual so far". */
    soFar: !signed,
    soFarText: signed ? null : JOB_MONEY_TEXT.soFar,
    shared: cost.shared,
    trades,
    notAssignedPaise: costNote === null ? cost.notAssignedPaise : null,
    notAssignedNote: costNote,
    ledgerPaise: cost.ledgerPaise,
    booksText: `${JOB_MONEY_TEXT.matchesBooks} ${formatINR(cost.ledgerPaise)}`,
    totals: {
      quotedPaise: trades.reduce((s, t) => s + t.quotedPaise, 0),
      measuredPaise: trades.reduce((s, t) => s + t.measuredPaise, 0),
      billedPaise: trades.reduce((s, t) => s + t.billedPaise, 0),
      costPaise: cost.ledgerPaise,
    },
  };
}
export type JobMoney = Awaited<ReturnType<typeof jobMoney>>;
