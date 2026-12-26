import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { can, nextMonth, normalizeMilestone, type Role } from '@aghora/shared';
import { complianceDue } from '../alerts/statutoryDue.js';
import { dateText, rupeesText } from '../alerts/text.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { workOrders } from '../db/schema/contracts.js';
import { dlpTickets, snags } from '../db/schema/quality.js';
import { bookingFinalAccounts, bookingStages, worksFinalAccounts } from '../db/schema/sales.js';
import { retentionHeld } from '../contracts/retentionDue.js';
import { workOrderFinalAccount } from '../contracts/finalAccount.js';
import { projectFile, type ProjectFileEntry } from '../dms/projectFile.js';
import { openHires } from '../inventory/hires.js';
import { projectCloseCheck } from '../masters/projectClose.js';
import { clientBalanceOfBooking, handoverOfBooking } from '../quality/handovers.js';
import { siteEvidence } from '../sales/bookings.js';
import { buyersMoneyOf } from '../sales/buyersMoney.js';
import { watchedCompletionSql } from '../sales/bookingDates.js';

/**
 * Pass 10, 4.11: design 10, "Handover readiness" (docs/research/dashboards/pass-10.md). What stands
 * between each house and the keys, and what stays open afterwards. Every state comes from the
 * books: Done, Open (with a count or amount), or Cannot check (with the reason). No percentage and
 * no score. Contractors and site clearing belong to the project and are shown once per project.
 * Each gate runs inside its own guard, so one failure reads Cannot check and leaves the rest.
 */

export type GateId = 'site_work' | 'snags' | 'client_money' | 'contractors' | 'site_cleared' | 'papers' | 'handover' | 'after_handover';
export type GateState = 'done' | 'open' | 'cannot' | 'not_started' | 'waiting';
export interface ReadinessGate {
  id: GateId;
  title: string;
  state: GateState;
  /** The state in words: Done, Open, Cannot check, Not yet, Draft, Issued 20 Dec 2026, or a dash. */
  stateText: string;
  detail: string;
  /** Who must act. */
  who: string | null;
  count?: number;
  amountPaise?: number;
  /** The oldest overdue item, in days, to put the gate first. */
  daysLate?: number;
  link: string | null;
  /** Demand and payment links: owner and accountant only. */
  actions: Array<{ label: string; link: string }>;
  lines?: Array<{ label: string; link: string | null }>;
  note?: string | null;
  projectLevel?: boolean;
}
export interface ReadinessHouse {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  unitNo: string | null;
  clientName: string;
  promisedOn: string | null;
  promisedDays: number | null;
  handover: { id: string; status: string; docNo: string | null; handoverDate: string; dlpMonths: number; dlpEndsOn: string } | null;
  handedOver: boolean;
  /** Of gates 1 to 6 (the project's contractors and site clearing included), how many are not Done. */
  openChecks: number;
  gates: ReadinessGate[];
}
export interface ReadinessProject {
  projectId: string;
  code: string;
  name: string;
  type: string;
  houseCount: number;
  gates: ReadinessGate[];
  houses: ReadinessHouse[];
}
export interface ReadinessRead {
  asOf: string;
  projectId: string | null;
  canAct: boolean;
  hasBookings: boolean;
  projects: ReadinessProject[];
  doFirst: Array<{ label: string; daysLate: number; link: string }>;
  afterHandover: Array<{ bookingId: string; bookingNo: string; unit: string; dlpEndsOn: string; daysLeft: number; open: number; overdue: number }>;
  datesAhead: Array<{ label: string; dueOn: string; link: string }>;
}

const TITLES: Record<GateId, string> = {
  site_work: 'Site work',
  snags: 'Snags',
  client_money: 'Client money',
  contractors: 'Contractors',
  site_cleared: 'Site cleared',
  papers: 'Papers',
  handover: 'Handover',
  after_handover: 'After handover',
};
const STATE_TEXT: Record<GateState, string> = { done: 'Done', open: 'Open', cannot: 'Cannot check', not_started: 'Not yet', waiting: '—' };
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type GateBody = Omit<ReadinessGate, 'id' | 'title' | 'stateText' | 'actions'> & { stateText?: string; actions?: ReadinessGate['actions'] };
async function guarded(id: GateId, run: () => Promise<GateBody>): Promise<ReadinessGate> {
  try {
    const g = await run();
    return { id, title: TITLES[id], ...g, stateText: g.stateText ?? STATE_TEXT[g.state], actions: g.actions ?? [] };
  } catch {
    return { id, title: TITLES[id], state: 'cannot', stateText: STATE_TEXT.cannot, detail: 'Cannot check: this part could not be read. Retry.', who: null, link: null, actions: [] };
  }
}

type HouseRow = {
  id: string;
  booking_no: string;
  project_id: string;
  code: string;
  name: string;
  type: string;
  unit_no: string | null;
  client: string;
  promised: string | null;
  /** The booked quotation's kind: 'works' has no final account by area (review I-1). */
  quote_kind: string | null;
};

export async function handoverReadiness(db: DbOrTx, q: { projectId?: string | undefined; today: string; user: AuthUser }): Promise<ReadinessRead> {
  const { today, user } = q;
  const canAct = user.role === 'owner' || user.role === 'accountant';
  const act = (label: string, link: string) => (canAct ? [{ label, link }] : []);
  const rows = (
    await db.execute<HouseRow>(sql`
      select b.id, b.booking_no, b.project_id, pr.code, pr.name, pr.type, u.unit_no, p.name as client, ${watchedCompletionSql} as promised,
             qk.kind as quote_kind
      from bookings b
      join projects pr on pr.id = b.project_id
      join parties p on p.id = b.client_party_id
      left join units u on u.id = b.unit_id
      left join quotations qk on qk.id = b.quotation_id
      where b.stage <> 'cancelled' and (${q.projectId ?? null}::uuid is null or b.project_id = ${q.projectId ?? null}::uuid)
      order by pr.code, b.booking_no`)
  ).rows;

  const doFirst: ReadinessRead['doFirst'] = [];
  const afterHandover: ReadinessRead['afterHandover'] = [];
  let retention: Awaited<ReturnType<typeof retentionHeld>> | null = null;
  const retentionOf = async (projectId: string) => (retention ??= await retentionHeld(db, today)).filter((r) => r.projectId === projectId);

  const byProject = new Map<string, HouseRow[]>();
  for (const r of rows) byProject.set(r.project_id, [...(byProject.get(r.project_id) ?? []), r]);

  const out: ReadinessProject[] = [];
  for (const [projectId, houses] of byProject) {
    const first = houses[0]!;
    const several = houses.length > 1;
    const evidence = await siteEvidence(db, projectId).catch(() => null);
    let file: ProjectFileEntry[] | null = null;
    const fileOf = async () => (file ??= await projectFile(db, projectId, user));

    // --- project gates: contractors and site clearing, once per project ---------------------------
    const contractors = await guarded('contractors', async () => {
      const wos = await db
        .select({ id: workOrders.id })
        .from(workOrders)
        .where(and(eq(workOrders.projectId, projectId), eq(workOrders.status, 'posted')))
        .orderBy(asc(workOrders.docNo));
      if (wos.length === 0) return { state: 'cannot', stateText: 'Cannot check', detail: 'No work orders on this project', who: 'Manager', link: '/work-orders' };
      let open = 0, unbilled = 0, advanceLeft = 0, held = 0, unlinked = false;
      const lines: NonNullable<ReadinessGate['lines']> = [];
      for (const w of wos) {
        const fa = await workOrderFinalAccount(db, w.id, today);
        const mbs = await db.execute<{ n: number }>(sql`select count(*)::int as n from measurement_books where work_order_id = ${w.id} and status in ('verified', 'posted') and ra_bill_id is null`);
        const notBilled = Number(mbs.rows[0]?.n ?? 0);
        const isOpen = fa.workStatus === 'open';
        open += isOpen ? 1 : 0;
        unbilled += notBilled;
        advanceLeft += fa.advanceOutstandingPaise;
        held += fa.retentionHeldPaise;
        unlinked ||= fa.unlinkedAdvance;
        const parts = [isOpen ? 'open' : 'closed', notBilled ? `${plural(notBilled, 'measurement')} not billed` : null, fa.advanceOutstandingPaise ? `advance left ${rupeesText(fa.advanceOutstandingPaise)}` : null].filter(Boolean);
        if (isOpen || notBilled || fa.advanceOutstandingPaise || fa.unlinkedAdvance) lines.push({ label: `${fa.docNo ?? 'Work order'} ${fa.contractorName}: ${parts.join(', ')}`, link: `/work-orders/${w.id}` });
      }
      const parts = [
        open ? `${plural(open, 'order')} open` : null,
        unbilled ? `${plural(unbilled, 'measurement')} not billed` : null,
        advanceLeft ? `advance left ${rupeesText(advanceLeft)}` : null,
        unlinked ? 'an advance names no work order' : null,
      ].filter(Boolean);
      const retentionText = held ? `retention held ${rupeesText(held)}` : null;
      const isOpen = parts.length > 0;
      return {
        state: isOpen ? 'open' : 'done',
        detail: [isOpen ? parts.join('; ') : 'Every order closed and settled', retentionText].filter(Boolean).join('; '),
        who: 'Manager',
        count: open,
        amountPaise: advanceLeft,
        link: '/work-orders',
        lines,
        actions: held ? act('Retention held', '/retention-held') : [],
      };
    });
    const siteCleared = await guarded('site_cleared', async () => {
      const items = (await projectCloseCheck(db, projectId, today)).filter((i) => ['stock', 'site_cash', 'hires', 'wage_sheets'].includes(i.key));
      const seen = await db.execute<{ n: number }>(sql`select
        (select count(*) from stock_movements where project_id = ${projectId}) +
        (select count(*) from equipment_hires where project_id = ${projectId}) +
        (select count(*) from wage_sheets where project_id = ${projectId}) as n`);
      if (items.length === 0 && Number(seen.rows[0]?.n ?? 0) === 0) return { state: 'cannot', detail: 'Cannot check: nothing recorded on this site', who: 'Supervisor', link: '/stock' };
      const text = (i: (typeof items)[number]) =>
        i.key === 'stock' ? `${plural(i.count, 'item')} in stock` : i.key === 'site_cash' ? `cash ${rupeesText(i.amountPaise ?? 0)}` : i.key === 'hires' ? plural(i.count, 'hire') : `${plural(i.count, 'wage sheet')} not paid ${rupeesText(i.amountPaise ?? 0)}`;
      const unpaid = items.find((i) => i.key === 'wage_sheets');
      return {
        state: items.length ? 'open' : 'done',
        detail: items.length ? items.map(text).join('; ') : 'Nothing left on site',
        who: 'Supervisor',
        count: items.reduce((s, i) => s + i.count, 0),
        link: items[0]?.link ?? '/stock',
        lines: items.map((i) => ({ label: text(i), link: i.link })),
        actions: unpaid ? act('Pay wages', '/labour/wage-sheets') : [],
      };
    });
    for (const g of [contractors, siteCleared]) {
      g.projectLevel = true;
      g.note = several ? 'For the whole project' : null;
    }
    const projectOpen = [contractors, siteCleared].filter((g) => g.state !== 'done').length;
    const hiresLate = await openHires(db, projectId, today).catch(() => []);
    for (const h of hiresLate.filter((x) => x.daysOver > 0)) doFirst.push({ label: `Hire ${h.description} · ${first.code} · ${plural(h.daysOver, 'day')} late`, daysLate: h.daysOver, link: '/assets/hired' });

    // --- per house ------------------------------------------------------------------------------
    const outHouses: ReadinessHouse[] = [];
    for (const r of houses) {
      const h = await handoverOfBooking(db, r.id).catch(() => null);
      const live = h && h.status !== 'cancelled' ? h : null;
      const posted = live?.status === 'posted' ? live : null;

      const siteWork = await guarded('site_work', async () => {
        const stages = await db.select({ name: bookingStages.name, siteMilestones: bookingStages.siteMilestones }).from(bookingStages).where(eq(bookingStages.bookingId, r.id)).orderBy(asc(bookingStages.lineNo));
        const qa = await db.execute<{ posted: number; failed: number }>(sql`
          select count(*)::int as posted,
                 count(*) filter (where q.result = 'fail' and q.resolved_by is null)::int as failed
          from qa_inspections q where q.project_id = ${projectId} and q.status = 'posted'`);
        const failed = Number(qa.rows[0]?.failed ?? 0);
        const inspections = Number(qa.rows[0]?.posted ?? 0);
        if (!evidence) throw new Error('site evidence');
        const done = stages.filter((s) => evidence({ name: s.name, siteMilestones: s.siteMilestones })).length;
        if (stages.length === 0) return { state: 'cannot', detail: 'Cannot check: the booking has no stages', who: 'Manager', link: `/bookings/${r.id}` };
        if (done === 0 && inspections === 0) return { state: 'cannot', detail: 'Cannot check: nothing recorded', who: 'Manager', link: `/bookings/${r.id}` };
        const parts = [`Stages recorded done ${done} of ${stages.length}`, done < stages.length ? `${stages.length - done} not recorded` : null, failed ? plural(failed, 'failed inspection') : null].filter(Boolean);
        return { state: done === stages.length && failed === 0 ? 'done' : 'open', detail: parts.join('; '), who: 'Manager', count: stages.length - done + failed, link: failed ? '/quality' : `/bookings/${r.id}` };
      });

      let snagNote: string | null = null;
      const snagGate = await guarded('snags', async () => {
        const unitKey = live?.unitKey ?? (r.unit_no ? normalizeMilestone(r.unit_no) : null);
        if (!unitKey) snagNote = 'No unit on the booking: every snag on the project counts.';
        const list = await db
          .select({ id: snags.id, docNo: snags.docNo, description: snags.description, status: snags.status, dueDate: snags.dueDate })
          .from(snags)
          .where(and(eq(snags.projectId, projectId), unitKey ? eq(snags.unitKey, unitKey) : undefined))
          .orderBy(asc(snags.docNo));
        if (list.length === 0) return { state: 'cannot', detail: 'Cannot check: no snag list recorded', who: 'Manager', link: '/snags', note: snagNote };
        const open = list.filter((s) => s.status !== 'closed');
        const late = open.filter((s) => s.dueDate && s.dueDate < today);
        const oldest = late.reduce((m, s) => Math.max(m, days(s.dueDate!, today)), 0);
        for (const s of late) doFirst.push({ label: `Snag ${s.docNo ?? ''} · ${s.description} · ${plural(days(s.dueDate!, today), 'day')} late`.replace('Snag  ·', 'Snag ·'), daysLate: days(s.dueDate!, today), link: `/snags/${s.id}` });
        return {
          state: open.length ? 'open' : 'done',
          detail: open.length ? `${open.length} open${late.length ? `, ${late.length} overdue (oldest ${plural(oldest, 'day')})` : ''}` : `All ${list.length} closed`,
          who: 'Manager',
          count: open.length,
          daysLate: oldest,
          link: '/snags',
          lines: open.map((s) => ({ label: `${s.docNo ?? 'Snag'} · ${s.description}`, link: `/snags/${s.id}` })),
          note: snagNote,
        };
      });

      const money = await guarded('client_money', async () => {
        const b = await clientBalanceOfBooking(db, r.id);
        const [fa] = await db.select({ status: bookingFinalAccounts.status, signedOn: bookingFinalAccounts.signedOn }).from(bookingFinalAccounts).where(eq(bookingFinalAccounts.bookingId, r.id));
        // Pass 12, 2.4: a trade works booking has its own final account by trade.
        const [byTrade] = r.quote_kind === 'works' ? await db.select({ status: worksFinalAccounts.status }).from(worksFinalAccounts).where(eq(worksFinalAccounts.bookingId, r.id)) : [];
        const final =
          r.quote_kind === 'works'
            ? `Final account by trade: ${byTrade?.status === 'signed' ? 'signed' : 'not signed'}`
            : fa?.status === 'signed' && fa.signedOn
              ? `Final account: signed ${dateText(fa.signedOn)}`
              : 'Final account: not signed';
        const owed = b.duePaise + b.notDemandedPaise;
        const inApproval = b.inApprovalPaise ? ` (${rupeesText(b.inApprovalPaise)} in approval)` : '';
        // Pass 13, 2.8: the buyer's money for stamp duty and registry is paid out (or returned) before the keys.
        const held = (await buyersMoneyOf(db, r.id)).heldPaise;
        const heldText = held > 0 ? ` Buyer's money held: ${rupeesText(held)}, still to pay out.` : held < 0 ? ` Paid ahead for the buyer: ${rupeesText(-held)}, still to collect.` : '';
        return {
          state: owed > 0 || held !== 0 ? 'open' : 'done',
          detail: (owed > 0 ? `Due now ${rupeesText(b.duePaise)}; not demanded ${rupeesText(b.notDemandedPaise)}${inApproval}. ${final}` : `Nothing owed. ${final}`) + heldText,
          who: 'Accountant',
          amountPaise: owed || Math.abs(held),
          link: `/bookings/${r.id}/statement`,
          actions: owed > 0 ? act('Raise demand', `/bookings/${r.id}`) : [],
        };
      });

      const papers = await guarded('papers', async () => {
        const entries = await fileOf();
        const missing: string[] = [];
        const agreement = entries.find((e) => e.key === `booking:${r.id}:agreement`);
        if (!agreement || agreement.state === 'missing') missing.push('signed agreement');
        if (entries.find((e) => e.key === 'warranties')?.state !== 'filed') missing.push('warranties');
        for (const [kind, name] of [['signed_certificate', 'signed certificate'], ['test_records', 'test records']] as const) {
          const e = live ? entries.find((x) => x.key === `handover:${live.id}:${kind}`) : undefined;
          if (!e || e.state === 'missing') missing.push(name);
        }
        return {
          state: missing.length ? 'open' : 'done',
          detail: missing.length ? `Missing: ${missing.join(', ')}` : 'All filed',
          who: 'Manager',
          count: missing.length,
          link: live ? `/handover/${live.id}` : `/projects/${projectId}/file`,
        };
      });

      const handover = await guarded('handover', async () => {
        if (!live) return { state: 'not_started', detail: 'No certificate drafted', who: 'Manager', link: '/handover/new' };
        if (live.status === 'posted') return { state: 'done', stateText: `Issued ${dateText(live.handoverDate)}`, detail: `${live.docNo ?? 'Certificate'} for ${live.unit}`, who: null, link: `/handover/${live.id}` };
        const text = live.status === 'draft' ? 'Draft' : 'Waiting for approval';
        return { state: 'open', stateText: text, detail: `${text}: ${live.unit}, handover ${dateText(live.handoverDate)}`, who: 'Manager', link: `/handover/${live.id}` };
      });

      const after = await guarded('after_handover', async () => {
        if (!posted) return { state: 'waiting', detail: 'Starts at handover', who: null, link: null };
        const left = days(today, posted.dlpEndsOn);
        const inside = left >= 0;
        const tickets = await db
          .select({ id: dlpTickets.id, docNo: dlpTickets.docNo, description: dlpTickets.description, dueDate: dlpTickets.dueDate })
          .from(dlpTickets)
          .where(and(eq(dlpTickets.handoverId, posted.id), ne(dlpTickets.status, 'closed')));
        const overdue = tickets.filter((t) => t.dueDate && t.dueDate < today);
        for (const t of overdue) doFirst.push({ label: `Defect ticket ${t.docNo ?? ''} · ${t.description} · ${plural(days(t.dueDate!, today), 'day')} late`, daysLate: days(t.dueDate!, today), link: `/handover/tickets/${t.id}` });
        const held = (await retentionOf(projectId)).reduce((s, x) => s + x.heldPaise, 0);
        afterHandover.push({ bookingId: r.id, bookingNo: r.booking_no, unit: posted.unit, dlpEndsOn: posted.dlpEndsOn, daysLeft: Math.max(0, left), open: tickets.length, overdue: overdue.length });
        const parts = [
          inside ? `Defect period: ${plural(left, 'day')} left` : `Defect period over on ${dateText(posted.dlpEndsOn)}`,
          tickets.length ? `${plural(tickets.length, 'ticket')} open, ${overdue.length} overdue` : 'nothing open',
          held ? `retention held ${rupeesText(held)}` : null,
        ].filter(Boolean);
        const open = tickets.length > 0 || (!inside && held > 0);
        return {
          state: open ? 'open' : 'done',
          detail: parts.join(', '),
          who: tickets.length ? 'Manager' : held ? 'Accountant' : null,
          count: tickets.length,
          daysLate: overdue.reduce((m, t) => Math.max(m, days(t.dueDate!, today)), 0),
          link: `/handover/${posted.id}`,
          lines: tickets.map((t) => ({ label: `${t.docNo ?? 'Ticket'} · ${t.description}`, link: `/handover/tickets/${t.id}` })),
        };
      });

      const gates = [siteWork, snagGate, money, papers, handover, after];
      outHouses.push({
        bookingId: r.id,
        bookingNo: r.booking_no,
        projectId,
        unitNo: r.unit_no,
        clientName: r.client,
        promisedOn: r.promised,
        promisedDays: r.promised ? days(today, r.promised) : null,
        handover: live ? { id: live.id, status: live.status, docNo: live.docNo, handoverDate: live.handoverDate, dlpMonths: live.dlpMonths, dlpEndsOn: live.dlpEndsOn } : null,
        handedOver: !!posted,
        openChecks: [siteWork, snagGate, money, papers].filter((g) => g.state !== 'done').length + projectOpen,
        gates,
      });
    }
    out.push({ projectId, code: first.code, name: first.name, type: first.type, houseCount: houses.length, gates: [contractors, siteCleared], houses: outHouses });
  }

  doFirst.sort((a, b) => b.daysLate - a.daysLate || a.label.localeCompare(b.label));
  return {
    asOf: today,
    projectId: q.projectId ?? null,
    canAct,
    hasBookings: rows.length > 0,
    projects: out,
    doFirst,
    afterHandover,
    datesAhead: await datesAhead(db, today),
  };
}

/** The next TDS statement, TDS certificates and advance tax not yet marked done, and 31 March. */
async function datesAhead(db: DbOrTx, today: string): Promise<ReadinessRead['datesAhead']> {
  const out: ReadinessRead['datesAhead'] = [];
  try {
    let from = today.slice(0, 7);
    for (let i = 0; i < 4; i++) from = prevMonth(from);
    let to = today.slice(0, 7);
    for (let i = 0; i < 12; i++) to = nextMonth(to);
    const items = await complianceDue(db, from, to);
    for (const [kind, label] of [['tds_return', 'TDS statement'], ['tds_certificate', 'TDS certificates'], ['advance_tax', 'Advance tax']] as const) {
      const next = items.filter((i) => i.kind === kind && !i.filed && i.dueOn && i.dueOn >= today).sort((a, b) => a.dueOn!.localeCompare(b.dueOn!))[0];
      if (next?.dueOn) out.push({ label, dueOn: next.dueOn, link: kind === 'tds_certificate' ? `/escalations/tds-certificates?quarter=${next.period}` : '/escalations#due-dates' });
    }
  } catch {
    // The year end still shows; the due list has the rest.
  }
  const y = Number(today.slice(0, 4));
  out.push({ label: 'Year end', dueOn: Number(today.slice(5, 7)) >= 4 ? `${y + 1}-03-31` : `${y}-03-31`, link: '/' });
  return out;
}

function prevMonth(m: string) {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}

/** The read is for the office (reports.view); a supervisor gets 403 from the route's guard. */
export const handoverReadinessAllowed = (role: Role) => can(role, 'reports.view');
