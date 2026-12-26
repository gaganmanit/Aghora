import { and, asc, between, eq, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { accounts, journalEntries, journalLines } from '../db/schema/accounting.js';
import { projects } from '../db/schema/masters.js';

export interface ProjectCostRow {
  projectId: string;
  projectCode: string;
  projectName: string;
  /** Net debit per cost account 5100-5699. */
  costs: Array<{ code: string; name: string; paise: number }>;
  totalCostPaise: number;
  /** Net credit on 4100. */
  revenuePaise: number;
  marginPaise: number;
  /** round(margin x 10000 / revenue); null when revenue is zero. */
  marginBps: number | null;
}

export interface ProjectCostReport {
  from: string;
  to: string;
  projects: ProjectCostRow[];
}

/** Cost (5100-5699), revenue (4100) and margin per project from journal lines tagged with it. */
export async function projectCost(
  db: DbOrTx,
  q: { projectId?: string; from: string; to: string },
): Promise<ProjectCostReport> {
  const conds: SQL[] = [
    isNotNull(journalLines.projectId),
    between(journalEntries.date, q.from, q.to),
    sql`(${accounts.code} between '5100' and '5699' or ${accounts.code} = '4100')`,
  ];
  if (q.projectId) conds.push(eq(journalLines.projectId, q.projectId));

  const rows = await db
    .select({
      projectId: projects.id,
      projectCode: projects.code,
      projectName: projects.name,
      code: accounts.code,
      name: accounts.name,
      net: sql<number>`coalesce(sum(${journalLines.debitPaise} - ${journalLines.creditPaise}), 0)::bigint`.mapWith(Number),
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .innerJoin(projects, eq(projects.id, journalLines.projectId))
    .where(and(...conds))
    .groupBy(projects.id, projects.code, projects.name, accounts.code, accounts.name)
    .orderBy(asc(projects.code), asc(accounts.code));

  const byProject = new Map<string, ProjectCostRow>();
  for (const r of rows) {
    let p = byProject.get(r.projectId);
    if (!p) {
      p = {
        projectId: r.projectId,
        projectCode: r.projectCode,
        projectName: r.projectName,
        costs: [],
        totalCostPaise: 0,
        revenuePaise: 0,
        marginPaise: 0,
        marginBps: null,
      };
      byProject.set(r.projectId, p);
    }
    if (r.code === '4100') p.revenuePaise += -r.net;
    else if (r.net !== 0) {
      p.costs.push({ code: r.code, name: r.name, paise: r.net });
      p.totalCostPaise += r.net;
    }
  }
  const list = [...byProject.values()];
  for (const p of list) {
    p.marginPaise = p.revenuePaise - p.totalCostPaise;
    p.marginBps = p.revenuePaise === 0 ? null : Math.round((p.marginPaise * 10000) / p.revenuePaise);
  }
  return { from: q.from, to: q.to, projects: list };
}
