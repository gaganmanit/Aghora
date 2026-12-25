import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { areaValuePaise, JOB_STATUS_LABEL, qtyToMilli, tradesOf, type JobStatus, type Trade } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { userProjects, users } from '../db/schema/identity.js';
import { attendance } from '../db/schema/labour.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, quotations } from '../db/schema/sales.js';
import { dailyReports } from '../db/schema/site.js';
import { worksFinalAccount } from './finalAccount.js';
import { jobLinesOf } from './jobLines.js';
import { jobProgress } from './measurements.js';

/**
 * Pass 12, 4.8 (research AN3, U11): the list of trade works jobs by status. The status is read from
 * records, never set by hand; closing a project stays a deliberate act, so a settled job waits for it.
 */

export interface WorksJobRow {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  clientName: string;
  trades: Trade[];
  supervisors: Array<{ id: string; name: string }>;
  status: JobStatus;
  statusLabel: string;
  /** Days since the first attendance or daily report on the site (that day counts as 1), or null. */
  daysRunning: number | null;
  firstWorkedOn: string | null;
  /** Before GST: the job's lines at their agreed quantity. */
  quotedPaise: number;
  /** Before GST: verified measurement at the lines' rates. */
  measuredPaise: number;
  /** With GST: posted bills and demands less posted credit notes. */
  billedPaise: number;
  receivedPaise: number;
  /** Billed less received, never below zero. */
  toCollectPaise: number;
}

type Final = Awaited<ReturnType<typeof worksFinalAccount>>;

/** The status from what was read: the project, the final account and how far each line is measured. */
function statusOf(projectStatus: string, fa: Final, progress: Awaited<ReturnType<typeof jobProgress>>): JobStatus {
  if (projectStatus === 'closed') return 'closed';
  if (fa.status === 'signed') return fa.settled ? 'settled' : 'awaiting_payment';
  const allMeasured = progress.length > 0 && progress.every((p) => qtyToMilli(p.measuredQty) >= qtyToMilli(p.agreedQty));
  return allMeasured ? 'finished_not_billed' : 'running';
}

/** A works booking's status (4.8). */
export async function jobStatus(db: DbOrTx, bookingId: string): Promise<JobStatus> {
  const [b] = await db.select({ projectStatus: projects.status }).from(bookings).innerJoin(projects, eq(projects.id, bookings.projectId)).where(eq(bookings.id, bookingId));
  return statusOf(b?.projectStatus ?? 'active', await worksFinalAccount(db, bookingId), await jobProgress(db, bookingId));
}

const daysFrom = (first: string, today: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * The live works bookings (not cancelled) with their status, trades, supervisors and money. By
 * default every status but Closed; `status: 'all'` lists every one. `q` searches the client, the
 * booking number and the project code.
 */
export async function worksJobs(db: DbOrTx, _user: Pick<AuthUser, 'role'>, f: { status?: JobStatus | 'all'; trade?: Trade; supervisorId?: string; q?: string } = {}): Promise<WorksJobRow[]> {
  const q = f.q?.trim().toLowerCase();
  const rows = await db
    .select({ bookingId: bookings.id, bookingNo: bookings.bookingNo, projectId: projects.id, projectCode: projects.code, projectName: projects.name, projectStatus: projects.status, clientName: parties.name })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .innerJoin(projects, eq(projects.id, bookings.projectId))
    .innerJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(eq(quotations.kind, 'works'), ne(bookings.stage, 'cancelled')))
    .orderBy(bookings.bookingDate, bookings.createdAt);
  const picked = rows.filter((r) => !q || [r.clientName, r.bookingNo, r.projectCode].some((s) => s.toLowerCase().includes(q)));
  if (picked.length === 0) return [];
  const projectIds = [...new Set(picked.map((r) => r.projectId))];
  const sup = await db
    .select({ projectId: userProjects.projectId, id: users.id, name: users.name })
    .from(userProjects)
    .innerJoin(users, eq(users.id, userProjects.userId))
    .where(and(inArray(userProjects.projectId, projectIds), eq(users.role, 'supervisor'), eq(users.active, true)))
    .orderBy(users.name);
  const firstAtt = await db
    .select({ projectId: attendance.projectId, first: sql<string>`min(${attendance.date})::text` })
    .from(attendance)
    .where(inArray(attendance.projectId, projectIds))
    .groupBy(attendance.projectId);
  const firstDpr = await db
    .select({ projectId: dailyReports.projectId, first: sql<string>`min(${dailyReports.reportDate})::text` })
    .from(dailyReports)
    .where(and(inArray(dailyReports.projectId, projectIds), ne(dailyReports.status, 'cancelled')))
    .groupBy(dailyReports.projectId);
  const first = new Map<string, string>();
  for (const r of [...firstAtt, ...firstDpr]) if (r.first && (!first.has(r.projectId) || r.first < first.get(r.projectId)!)) first.set(r.projectId, r.first);
  const today = todayIst();

  const out: WorksJobRow[] = [];
  for (const r of picked) {
    const supervisors = sup.filter((s) => s.projectId === r.projectId).map(({ id, name }) => ({ id, name }));
    if (f.supervisorId && !supervisors.some((s) => s.id === f.supervisorId)) continue;
    const lines = await jobLinesOf(db, r.bookingId);
    const trades = tradesOf(lines);
    if (f.trade && !trades.includes(f.trade)) continue;
    const progress = await jobProgress(db, r.bookingId);
    const fa = await worksFinalAccount(db, r.bookingId);
    const status = statusOf(r.projectStatus, fa, progress);
    if (f.status === undefined ? status === 'closed' : f.status !== 'all' && f.status !== status) continue;
    const measured = new Map(progress.map((p) => [p.jobLineId, p.measuredQty]));
    const billedPaise = fa.current.billedPaise;
    const receivedPaise = fa.current.receivedPaise;
    const firstWorkedOn = first.get(r.projectId) ?? null;
    out.push({
      bookingId: r.bookingId,
      bookingNo: r.bookingNo,
      projectId: r.projectId,
      projectCode: r.projectCode,
      projectName: r.projectName,
      clientName: r.clientName,
      trades,
      supervisors,
      status,
      statusLabel: JOB_STATUS_LABEL[status],
      daysRunning: firstWorkedOn ? daysFrom(firstWorkedOn, today) : null,
      firstWorkedOn,
      quotedPaise: lines.reduce((s, l) => s + areaValuePaise(l.agreedQty, l.ratePaise), 0),
      measuredPaise: lines.reduce((s, l) => s + areaValuePaise(measured.get(l.id) ?? '0', l.ratePaise), 0),
      billedPaise,
      receivedPaise,
      toCollectPaise: Math.max(0, billedPaise - receivedPaise),
    });
  }
  return out;
}
