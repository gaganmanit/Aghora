import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  areaValuePaise,
  jobLineProgressText,
  milliToQty,
  qtyToMilli,
  TRADE_LABEL,
  WORKS_BOARD_TEXT,
  WORKS_NEXT_LABEL,
  type JobStatus,
  type Trade,
  type WorksNext,
} from '@aghora/shared';
import type { AuthUser } from '../auth/guard.js';
import { openPayables, type OpenPayable } from '../bills/payables.js';
import type { DbOrTx } from '../db/client.js';
import { bookings, quotations } from '../db/schema/sales.js';
import { unpaidWageSheets } from '../labour/wages.js';
import { readyToDemand, type ReadyToDemandRow } from '../sales/readyToDemand.js';
import { seesCost } from '../sales/tiers.js';
import { jobBilling } from '../works/bills.js';
import { jobCostByTrade } from '../works/costs.js';
import { worksFinalAccount } from '../works/finalAccount.js';
import { jobLinesOf } from '../works/jobLines.js';
import { worksJobs, type WorksJobRow } from '../works/list.js';
import { jobProgress } from '../works/measurements.js';

/**
 * Pass 12, 4.9: design 12, "Works jobs" (docs/research/dashboards/pass-12.md). For each small job:
 * quoted, measured, billed and received, what labour is owed, whether it makes money, and the next
 * thing to do. Every figure is read from records inside its own guard, so one failure reads Cannot
 * check (with Retry) in that cell and the counter it feeds leaves that job out. A supervisor's body
 * is built from a field list with no money in it.
 */

export type CellState = 'ok' | 'not_yet' | 'cannot';
export interface Cell {
  state: CellState;
  paise: number | null;
  /** Not yet, Cannot check with its reason, or a word beside the figure (estimate). */
  text: string | null;
  pct?: number | null;
  note?: string | null;
}
export interface MarginCell extends Cell {
  kind: 'estimate' | 'actual';
}
export interface WorksBoardJob {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientName: string;
  trades: Trade[];
  tradesText: string;
  supervisors: Array<{ id: string; name: string }>;
  status: JobStatus;
  statusLabel: string;
  daysRunning: number | null;
  quoted: Cell;
  measured: Cell;
  billed: Cell;
  received: Cell;
  toCollect: Cell;
  toBill: Cell;
  labourDue: Cell;
  /** Ledger cost, 5100 to 5699, of the job's project. */
  cost: Cell;
  /** Owner and manager only. */
  margin?: MarginCell;
  next: { id: WorksNext; label: string; link: string };
  /** The job's money page (4.7). */
  link: string;
}
export interface Counter {
  paise: number;
  jobs: number;
  leftOut: number;
  leftOutText: string | null;
}
export interface WorksBoardOffice {
  view: 'office';
  date: string;
  title: string;
  jobs: WorksBoardJob[];
  counters: { running: { count: number }; toBill: Counter; toCollect: Counter; toPayLabour: Counter };
  waitingQuotations: number;
  waitingText: string | null;
  limits: string[];
  empty: { text: string; link: string | null } | null;
}

/** The supervisor's body: names, quantities and his three buttons, no money (the fields are listed, not stripped). */
export interface WorksBoardSupervisor {
  view: 'supervisor';
  date: string;
  title: string;
  jobs: Array<{
    bookingId: string;
    bookingNo: string;
    projectId: string;
    projectCode: string;
    clientName: string;
    trades: Trade[];
    tradesText: string;
    statusLabel: string;
    lines: Array<{ lineNo: number; text: string; over: boolean }>;
    buttons: Array<{ label: string; link: string }>;
    link: string;
  }>;
  empty: { text: string; ask: string } | null;
}

export interface WorksBoardFilters {
  status?: JobStatus | 'all';
  trade?: Trade;
  supervisorId?: string;
  q?: string;
}

const ok = (paise: number, extra: Partial<Cell> = {}): Cell => ({ state: 'ok', paise, text: null, ...extra });
const cannot = (text: string = WORKS_BOARD_TEXT.failed): Cell => ({ state: 'cannot', paise: null, text });
const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part * 100) / whole) : null);
const minusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** Runs one figure; a failure reads Cannot check with Retry and leaves the rest. */
async function guard<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch {
    return null;
  }
}

/** Accepted works quotations with no booking yet (a cancelled booking was booked, so it is not waiting). */
async function waitingToBeBooked(db: DbOrTx): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(quotations)
    .leftJoin(bookings, eq(bookings.quotationId, quotations.id))
    .where(and(eq(quotations.kind, 'works'), eq(quotations.outcome, 'accepted'), isNull(bookings.id)));
  return r?.n ?? 0;
}

const tradesText = (trades: readonly Trade[]) => trades.map((t) => TRADE_LABEL[t]).join(', ');

async function officeJob(
  db: DbOrTx,
  r: WorksJobRow,
  ctx: { today: string; withCost: boolean; payables: OpenPayable[] | null; ready: ReadyToDemandRow[] | null },
): Promise<WorksBoardJob> {
  const id = r.bookingId;
  const [lines, progress, fa, billing, mode] = await Promise.all([
    guard(() => jobLinesOf(db, id)),
    guard(() => jobProgress(db, id)),
    guard(() => worksFinalAccount(db, id)),
    guard(() => jobBilling(db, id)),
    guard(async () => (await db.select({ mode: bookings.billingMode }).from(bookings).where(eq(bookings.id, id)))[0]?.mode ?? 'stages'),
  ]);

  const quotedPaise = lines ? lines.reduce((s, l) => s + areaValuePaise(l.agreedQty, l.ratePaise), 0) : null;
  const quoted = quotedPaise === null ? cannot() : ok(quotedPaise);

  // Measured: verified quantity at each line's rate; "Not yet" when nothing is measured, never 0%.
  let measured: Cell = cannot();
  const measuredQty = new Map((progress ?? []).map((p) => [p.jobLineId, p.measuredQty]));
  if (lines && progress) {
    const any = progress.some((p) => qtyToMilli(p.measuredQty) > 0n);
    const paise = lines.reduce((s, l) => s + areaValuePaise(measuredQty.get(l.id) ?? '0', l.ratePaise), 0);
    const over = progress.some((p) => qtyToMilli(p.overQty) > 0n);
    measured = any ? ok(paise, { pct: pctOf(paise, quotedPaise ?? 0), note: over ? WORKS_BOARD_TEXT.overQuoted : null }) : { state: 'not_yet', paise: null, text: WORKS_BOARD_TEXT.notYet, pct: null, note: null };
  }

  const billed = fa ? ok(fa.current.billedTaxablePaise, { pct: quotedPaise ? pctOf(fa.current.billedTaxablePaise, quotedPaise) : null }) : cannot();
  const received = fa ? ok(fa.current.receivedPaise) : cannot();
  const toCollect = fa ? ok(Math.max(0, fa.current.billedPaise - fa.current.receivedPaise)) : cannot();

  // To bill: by measurement, verified quantity (up to agreed) not on a live bill; by stages, stages ready to demand.
  const toBill = await (async (): Promise<Cell> => {
    if (mode === null) return cannot();
    if (mode === 'measurement') {
      if (!lines || !progress || !billing) return cannot();
      const live = new Map(billing.lines.map((l) => [l.jobLineId, qtyToMilli(l.liveQty)]));
      let paise = 0;
      for (const l of lines) {
        const m = qtyToMilli(measuredQty.get(l.id) ?? '0');
        const agreed = qtyToMilli(l.agreedQty);
        const due = (m < agreed ? m : agreed) - (live.get(l.id) ?? 0n);
        if (due > 0n) paise += areaValuePaise(milliToQty(due), l.ratePaise);
      }
      return ok(paise);
    }
    if (!ctx.ready) return cannot();
    return ok(ctx.ready.filter((x) => x.bookingId === id).reduce((s, x) => s + x.amountPaise, 0));
  })();

  // Labour due: open RA bills of the project and its unpaid posted wage sheets.
  const wages = await guard(() => unpaidWageSheets(db, { projectId: r.projectId }));
  const raOpen = ctx.payables ? ctx.payables.filter((p) => p.kind === 'ra_bill' && p.projectId === r.projectId && p.outstandingPaise > 0) : null;
  const labourDue = wages && raOpen ? ok(raOpen.reduce((s, p) => s + p.outstandingPaise, 0) + wages.reduce((s, x) => s + x.totalPaise, 0)) : cannot();

  const costRead = await guard(() => jobCostByTrade(db, id));
  const cost = !costRead ? cannot() : costRead.shared ? cannot(WORKS_BOARD_TEXT.shared) : ok(costRead.ledgerPaise);

  let margin: MarginCell | undefined;
  if (ctx.withCost) {
    const signed = fa?.status === 'signed';
    if (signed) {
      margin = fa && cost.state === 'ok' ? { ...ok(fa.current.billedTaxablePaise - cost.paise!, { pct: pctOf(fa.current.billedTaxablePaise - cost.paise!, fa.current.billedTaxablePaise), text: WORKS_BOARD_TEXT.actual }), kind: 'actual' } : { ...cannot(cost.text ?? WORKS_BOARD_TEXT.failed), kind: 'actual' };
    } else if (!lines) {
      margin = { ...cannot(), kind: 'estimate' };
    } else if (lines.some((l) => l.costRatePaise === null || l.costRatePaise === undefined)) {
      margin = { ...cannot(WORKS_BOARD_TEXT.noCostRate), kind: 'estimate' };
    } else {
      const est = lines.reduce((s, l) => s + areaValuePaise(l.agreedQty, l.ratePaise) - areaValuePaise(l.agreedQty, l.costRatePaise!), 0);
      margin = { ...ok(est, { pct: pctOf(est, quotedPaise ?? 0), text: WORKS_BOARD_TEXT.estimate }), kind: 'estimate' };
    }
  }

  // Next: the first that applies. A figure that could not be read does not decide it.
  const next = ((): { id: WorksNext; link: string } => {
    if (r.supervisors.length === 0) return { id: 'assign_supervisor', link: '/users' };
    if (progress && lines) {
      const last = progress.reduce<string | null>((m, p) => (p.lastMeasuredOn && (!m || p.lastMeasuredOn > m) ? p.lastMeasuredOn : m), null);
      const short = progress.some((p) => qtyToMilli(p.measuredQty) < qtyToMilli(p.agreedQty));
      if (!last || (short && last < minusDays(ctx.today, 7))) return { id: 'measure', link: `/jobs/${id}/measure` };
    }
    if (toBill.state === 'ok' && toBill.paise! > 0) return { id: 'bill', link: mode === 'measurement' ? `/bookings/${id}/running-bill` : `/bookings/${id}` };
    if (toCollect.state === 'ok' && toCollect.paise! > 0) return { id: 'collect', link: `/bookings/${id}` };
    if (labourDue.state === 'ok' && labourDue.paise! > 0) {
      const contractor = raOpen?.[0]?.partyId;
      return { id: 'pay_labour', link: contractor ? `/contractors/${contractor}` : '/labour/wage-sheets' };
    }
    if (progress && progress.length > 0 && fa && fa.status !== 'signed' && progress.every((p) => qtyToMilli(p.measuredQty) >= qtyToMilli(p.agreedQty))) return { id: 'final_account', link: `/bookings/${id}` };
    if (r.status === 'settled') return { id: 'close_project', link: '/masters' };
    return { id: 'nothing_due', link: `/jobs/${id}/money` };
  })();

  return {
    bookingId: id,
    bookingNo: r.bookingNo,
    projectId: r.projectId,
    projectCode: r.projectCode,
    clientName: r.clientName,
    trades: r.trades,
    tradesText: tradesText(r.trades),
    supervisors: r.supervisors,
    status: r.status,
    statusLabel: r.statusLabel,
    daysRunning: r.daysRunning,
    quoted,
    measured,
    billed,
    received,
    toCollect,
    toBill,
    labourDue,
    cost,
    ...(margin ? { margin } : {}),
    next: { ...next, label: WORKS_NEXT_LABEL[next.id] },
    link: `/jobs/${id}/money`,
  };
}

function counter(jobs: WorksBoardJob[], pick: (j: WorksBoardJob) => Cell): Counter {
  let paise = 0;
  let n = 0;
  let leftOut = 0;
  for (const j of jobs) {
    const c = pick(j);
    if (c.state === 'cannot') leftOut++;
    else if ((c.paise ?? 0) > 0) {
      paise += c.paise!;
      n++;
    }
  }
  return { paise, jobs: n, leftOut, leftOutText: leftOut > 0 ? WORKS_BOARD_TEXT.leavesOut(leftOut) : null };
}

/** The office's board: owner and manager with the margin, the accountant without cost rate or estimate. */
async function officeBoard(db: DbOrTx, user: Pick<AuthUser, 'role'>, today: string, f: WorksBoardFilters): Promise<WorksBoardOffice> {
  const rows = await worksJobs(db, user, f);
  const payables = rows.length ? await guard(() => openPayables(db)) : [];
  const ready = rows.length ? await guard(() => readyToDemand(db)) : [];
  const jobs: WorksBoardJob[] = [];
  for (const r of rows) jobs.push(await officeJob(db, r, { today, withCost: seesCost(user.role), payables, ready }));
  const waiting = await waitingToBeBooked(db);
  return {
    view: 'office',
    date: today,
    title: WORKS_BOARD_TEXT.title,
    jobs,
    counters: {
      running: { count: jobs.filter((j) => j.status === 'running').length },
      toBill: counter(jobs, (j) => j.toBill),
      toCollect: counter(jobs, (j) => j.toCollect),
      toPayLabour: counter(jobs, (j) => j.labourDue),
    },
    waitingQuotations: waiting,
    waitingText: waiting > 0 ? WORKS_BOARD_TEXT.waiting(waiting) : null,
    limits: [...WORKS_BOARD_TEXT.limits],
    empty: jobs.length === 0 ? { text: WORKS_BOARD_TEXT.empty, link: '/quotations' } : null,
  };
}

/** A supervisor's jobs on his own sites: lines as quantities and his three buttons. */
async function supervisorBoard(db: DbOrTx, user: Pick<AuthUser, 'id' | 'role'>, today: string): Promise<WorksBoardSupervisor> {
  const rows = await worksJobs(db, user, { supervisorId: user.id });
  const jobs: WorksBoardSupervisor['jobs'] = [];
  for (const r of rows) {
    const lines = await jobLinesOf(db, r.bookingId);
    const progress = new Map((await jobProgress(db, r.bookingId)).map((p) => [p.jobLineId, p]));
    jobs.push({
      bookingId: r.bookingId,
      bookingNo: r.bookingNo,
      projectId: r.projectId,
      projectCode: r.projectCode,
      clientName: r.clientName,
      trades: r.trades,
      tradesText: tradesText(r.trades),
      statusLabel: r.statusLabel,
      lines: lines.map((l) => {
        const p = progress.get(l.id);
        const measuredQty = p?.measuredQty ?? '0';
        return { lineNo: l.lineNo, text: jobLineProgressText({ description: l.description, measuredQty, agreedQty: l.agreedQty, unit: l.unit }), over: qtyToMilli(p?.overQty ?? '0') > 0n };
      }),
      buttons: [
        { label: 'Measure', link: `/jobs/${r.bookingId}/measure` },
        { label: 'Attendance', link: '/labour' },
        { label: 'Report', link: `/dpr/new?projectId=${r.projectId}` },
      ],
      link: `/jobs/${r.bookingId}`,
    });
  }
  return { view: 'supervisor', date: today, title: WORKS_BOARD_TEXT.myJobs, jobs, empty: jobs.length === 0 ? { text: WORKS_BOARD_TEXT.empty, ask: WORKS_BOARD_TEXT.askOffice } : null };
}

export async function worksJobsBoard(db: DbOrTx, user: Pick<AuthUser, 'id' | 'role'>, today: string, f: WorksBoardFilters = {}): Promise<WorksBoardOffice | WorksBoardSupervisor> {
  return user.role === 'supervisor' ? supervisorBoard(db, user, today) : officeBoard(db, user, today, f);
}
