import { and, eq, lte } from 'drizzle-orm';
import { aggregateQtyToMilli, qtyToMilli } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { dateText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { indentLines, indents } from '../db/schema/procurement.js';
import { orderedByIndentLine } from './indentAllocation.js';

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * Pass 8, 1.6: an approved indent with a line not fully ordered by the day before it is needed,
 * timed from the start of that day (IST). Orders count as the indent page counts them (every
 * order not cancelled; a short-closed one for what it received). It is resolved once every line
 * is fully ordered or the indent is cancelled. It names no money, so the site's supervisor sees it.
 */
registerEscalationSource('indent_not_ordered', {
  label: 'Indent not ordered by the required date',
  async list(db, _rule, now) {
    const tomorrow = addDays(todayIst(now), 1);
    const rows = await db
      .select({ id: indents.id, docNo: indents.docNo, requiredBy: indents.requiredBy, projectId: indents.projectId, projectCode: projects.code, lineId: indentLines.id, qty: indentLines.qty })
      .from(indents)
      .innerJoin(indentLines, eq(indentLines.indentId, indents.id))
      .innerJoin(projects, eq(projects.id, indents.projectId))
      .where(and(eq(indents.status, 'posted'), lte(indents.requiredBy, tomorrow)));
    if (rows.length === 0) return [];
    const ordered = await orderedByIndentLine(db, rows.map((r) => r.lineId));
    const short = new Map<string, (typeof rows)[number] & { lines: number }>();
    for (const r of rows) {
      const done = ordered.get(r.lineId);
      if (done !== undefined && aggregateQtyToMilli(done) >= qtyToMilli(r.qty)) continue;
      const seen = short.get(r.id);
      short.set(r.id, { ...r, lines: (seen?.lines ?? 0) + 1 });
    }
    return [...short.values()].map((r) => ({
      entityType: 'indent',
      entityId: r.id,
      title: `Indent not ordered by the required date: ${r.docNo ?? 'Indent'}, ${r.projectCode}, needed ${dateText(r.requiredBy)} (${r.lines} ${r.lines === 1 ? 'item' : 'items'} not fully ordered)`,
      link: `/indents/${r.id}`,
      projectId: r.projectId,
      since: new Date(Date.parse(`${addDays(r.requiredBy, -1)}T00:00:00+05:30`)),
    }));
  },
});
