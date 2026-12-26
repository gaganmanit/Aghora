import { can, ERROR_MESSAGES, type Role } from '@aghora/shared';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { backupStatus } from '../admin/backupStatus.js';
import type { AuthUser } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { projectSetup } from '../sales/projectSetup.js';

/**
 * Pass 11, 4.13: design 11, Getting started (docs/research/dashboards/pass-11.md). What must be done
 * before the first project can run here, what is next, and who does it. Every state is read from the
 * records: Done, To do (with a note), Waiting (naming the step it needs) or Cannot check. There is no
 * score. The only hand entry is the owner's **Not needed**, with a reason, on an optional step.
 * Each step runs inside its own guard (a savepoint), so one failure reads Cannot check and leaves the rest.
 * No bank number or balance is shown to anyone.
 */
export const STEP_IDS = [
  'firm', 'client_bank', 'tax_start',
  'bank_ledger', 'opening_balances',
  'staff', 'supervisor_site', 'supervisor_signed_in',
  'items', 'rate_card', 'trade_rates',
  'first_booking', 'site_location_budget', 'site_float', 'first_attendance', 'first_report',
  'backup',
] as const;
export type StepId = (typeof STEP_IDS)[number];
export type GroupId = 'firm' | 'books' | 'people' | 'lists' | 'first_project' | 'safety';
export type StepState = 'done' | 'todo' | 'waiting' | 'cannot' | 'not_needed';
export type Who = 'Owner' | 'Accountant' | 'Manager' | 'Supervisor';

/** The steps the owner may mark Not needed: opening balances, a manager or an accountant, and the trade rate list. */
export const OPTIONAL_STEPS = ['opening_balances', 'staff_manager', 'staff_accountant', 'trade_rates'] as const;
export type OptionalStep = (typeof OPTIONAL_STEPS)[number];
export const NOT_NEEDED_KEY = 'setup.not_needed';
export type NotNeeded = Partial<Record<OptionalStep, { by: string; at: string; reason: string }>>;

export interface SetupStep {
  id: StepId;
  /** Its place in the list, from 1. */
  n: number;
  group: GroupId;
  title: string;
  who: Who;
  state: StepState;
  /** The state in words: "Done", "To do: address, GSTIN", "Waiting: A booking and its project", "Cannot check: …". */
  stateText: string;
  optional: boolean;
  /** The screen that does the step. */
  link: string | null;
  /** The button's words where the viewer may act; null with `askOwner` where they may not. */
  action: string | null;
  askOwner: boolean;
  notNeeded: { byName: string | null; at: string; reason: string } | null;
  /** What the owner may still mark Not needed on this step (a staff role, or the step itself). */
  optionalKeys: OptionalStep[];
  /** Tax steps: CA to confirm. */
  caNote: string | null;
}

export interface SetupGroup {
  id: GroupId;
  title: string;
  done: number;
  total: number;
  steps: SetupStep[];
}

export interface GettingStartedBody {
  view: 'office' | 'supervisor';
  today: string;
  done: number;
  total: number;
  next: Pick<SetupStep, 'id' | 'n' | 'title' | 'who' | 'link' | 'action' | 'askOwner' | 'stateText'> | null;
  groups: SetupGroup[];
  allDone: boolean;
  /** The owner marks optional steps Not needed; the staff roles the owner may mark. */
  canMarkNotNeeded: boolean;
  /** Supervisor only: no site yet, so the office is asked on WhatsApp. */
  askOffice?: boolean;
  limits: string[];
}

const GROUP_TITLE: Record<GroupId, string> = { firm: 'Firm', books: 'Books', people: 'People', lists: 'Lists', first_project: 'First project', safety: 'Safety' };
const DEF: Record<StepId, { group: GroupId; title: string; who: Who; link: string; action: string; may: (r: Role) => boolean; optional?: boolean; ca?: string }> = {
  firm: { group: 'firm', title: 'Name, address, GSTIN', who: 'Owner', link: '/settings#company', action: 'Open Settings', may: (r) => can(r, 'settings.write') },
  client_bank: { group: 'firm', title: 'Client payment bank details', who: 'Owner', link: '/settings', action: 'Add bank details', may: (r) => can(r, 'settings.write') },
  tax_start: { group: 'firm', title: 'Tax tracking start', who: 'Owner', link: '/settings#tax', action: 'Set the month', may: (r) => can(r, 'settings.write'), ca: 'CA to confirm' },
  bank_ledger: { group: 'books', title: 'A bank ledger', who: 'Accountant', link: '/masters', action: 'Add bank account', may: (r) => can(r, 'masters.write') },
  opening_balances: { group: 'books', title: 'Opening balances', who: 'Accountant', link: '/opening-balances', action: 'Enter opening balances', may: (r) => r === 'owner' || r === 'accountant', optional: true },
  staff: { group: 'people', title: 'Staff added', who: 'Owner', link: '/users', action: 'Add staff', may: (r) => can(r, 'users.manage') },
  supervisor_site: { group: 'people', title: 'Supervisor has a site', who: 'Owner', link: '/users', action: 'Give a site', may: (r) => can(r, 'users.manage') },
  supervisor_signed_in: { group: 'people', title: 'Supervisor has signed in', who: 'Supervisor', link: '/users', action: 'See who has signed in', may: (r) => can(r, 'users.manage') },
  items: { group: 'lists', title: 'Items', who: 'Accountant', link: '/items', action: 'Add items', may: (r) => r === 'owner' || r === 'accountant' },
  rate_card: { group: 'lists', title: 'Rate card checked', who: 'Owner', link: '/rate-card', action: 'Check the rate card', may: (r) => can(r, 'rates.manage') },
  trade_rates: { group: 'lists', title: 'Enter our trade rates', who: 'Owner', link: '/trade-rates', action: 'Enter trade rates', may: (r) => r === 'owner' || r === 'accountant', optional: true },
  first_booking: { group: 'first_project', title: 'A booking and its project', who: 'Manager', link: '/quotations', action: 'Open quotations', may: (r) => can(r, 'bookings.manage') },
  site_location_budget: { group: 'first_project', title: 'Site location and budget', who: 'Manager', link: '/bookings', action: 'Open the project set-up', may: (r) => can(r, 'masters.write') },
  site_float: { group: 'first_project', title: 'First site float', who: 'Accountant', link: '/site-cash', action: 'Give site float', may: (r) => can(r, 'vouchers.create') },
  first_attendance: { group: 'first_project', title: 'First attendance', who: 'Supervisor', link: '/labour', action: 'Open attendance', may: (r) => can(r, 'attendance.mark') },
  first_report: { group: 'first_project', title: 'First daily report', who: 'Supervisor', link: '/dpr', action: 'Open daily reports', may: (r) => can(r, 'dpr.create') || can(r, 'reports.view') },
  backup: { group: 'safety', title: 'Backup good and off the server', who: 'Owner', link: '/settings#backup', action: 'See the backup', may: (r) => can(r, 'settings.write') },
};
const ROLE_WHO: Record<Role, Who> = { owner: 'Owner', manager: 'Manager', accountant: 'Accountant', supervisor: 'Supervisor' };

export const GETTING_STARTED_LIMITS = [
  'Done means the record exists, not that it is right.',
  'Signed in means a sign-in happened, not that location or camera work.',
];

type Body = { state: Exclude<StepState, 'not_needed'>; text?: string; link?: string };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const n = (v: unknown) => Number(v ?? 0);
const rowsOf = async <T extends Record<string, unknown>>(db: DbOrTx, q: ReturnType<typeof sql>) => (await db.execute<T>(q)).rows;

/** Runs one step inside a savepoint: a failure reads Cannot check and leaves the rest. */
async function guarded(db: DbOrTx, run: (tx: DbOrTx) => Promise<Body>): Promise<Body> {
  try {
    return await db.transaction(async (tx) => run(tx));
  } catch {
    return { state: 'cannot', text: 'Cannot check: this step could not be read. Retry.' };
  }
}

/** The first project: the oldest booking that is not cancelled, and its project. */
async function firstProject(db: DbOrTx): Promise<{ bookingId: string; projectId: string } | null> {
  const [r] = await rowsOf<{ booking_id: string; project_id: string }>(
    db,
    sql`select b.id as booking_id, b.project_id from bookings b where b.stage <> 'cancelled' order by b.booking_date, b.booking_no limit 1`,
  );
  return r ? { bookingId: r.booking_id, projectId: r.project_id } : null;
}

/** Pass 11, 4.13: new users start on Getting started while no posted voucher names a project. */
export async function setupRunning(db: DbOrTx): Promise<boolean> {
  const [r] = await rowsOf<{ found: boolean }>(
    db,
    sql`select exists (
      select 1 from vouchers v
      where v.status = 'posted'
        and (v.project_id is not null or exists (select 1 from journal_lines l where l.entry_id = v.journal_entry_id and l.project_id is not null))
    ) as found`,
  );
  return !r?.found;
}

const filled = (v: unknown) => typeof v === 'string' ? v.trim() !== '' : v !== null && v !== undefined;

export async function gettingStarted(db: DbOrTx, user: AuthUser, today: string): Promise<GettingStartedBody> {
  if (user.role === 'supervisor') return supervisorDay(db, user, today);
  const notNeeded = (await getSetting<NotNeeded>(db, NOT_NEEDED_KEY).catch(() => null)) ?? {};
  const project = await firstProject(db).catch(() => null);
  const body: Partial<Record<StepId, Body>> = {};

  body.firm = await guarded(db, async (tx) => {
    const [name, address, gstin] = await Promise.all(['company.name', 'company.address', 'company.gstin'].map((k) => getSetting<unknown>(tx, k).catch(() => null)));
    // The seeded name alone is not enough: the address and GSTIN show the firm was set up.
    const missing = [!filled(name) && 'name', !filled(address) && 'address', !filled(gstin) && 'GSTIN'].filter((x): x is string => !!x);
    return missing.length ? { state: 'todo', text: `To do: ${list(missing)}` } : { state: 'done' };
  });
  body.client_bank = await guarded(db, async (tx) => (filled(await getSetting<unknown>(tx, 'company.client_bank').catch(() => null)) ? { state: 'done' } : { state: 'todo' }));
  body.tax_start = await guarded(db, async (tx) => {
    const [start, gst, tan] = await Promise.all(['compliance.start_period', 'company.gst_registered_on', 'company.tan_allotted_on'].map((k) => getSetting<string | null>(tx, k).catch(() => null)));
    if (filled(gst) || filled(tan)) return { state: 'done', text: `Done: from the registration date${filled(gst) && filled(tan) ? 's' : ''}` };
    return filled(start) ? { state: 'done', text: `Done: ${start}` } : { state: 'todo' };
  });
  body.bank_ledger = await guarded(db, async (tx) => {
    const [r] = await rowsOf<{ c: string }>(
      tx,
      sql`select count(*) as c from accounts a join accounts p on p.id = a.parent_id
          where p.system_key = '1120' and a.is_cash_bank and a.active and not a.is_group`,
    );
    return n(r?.c) > 0 ? { state: 'done', text: `Done: ${plural(n(r?.c), 'bank ledger')}` } : { state: 'todo' };
  });
  body.opening_balances = await guarded(db, async (tx) => {
    const [r] = await rowsOf<{ posted: boolean; waiting: boolean }>(
      tx,
      sql`select bool_or(status = 'posted') as posted, bool_or(status in ('submitted', 'verified')) as waiting from opening_balances`,
    );
    if (r?.posted) return { state: 'done' };
    return { state: 'todo', text: r?.waiting ? 'To do: waiting for approval' : 'To do' };
  });
  let supervisors = 0;
  body.staff = await guarded(db, async (tx) => {
    const rows = await rowsOf<{ role: Role; c: string }>(tx, sql`select role, count(*) as c from users where active group by role`);
    const count = (r: Role) => n(rows.find((x) => x.role === r)?.c);
    supervisors = count('supervisor');
    const needed: Role[] = ['manager', 'accountant', 'supervisor'].filter((r) => !notNeeded[`staff_${r}` as OptionalStep]) as Role[];
    const missing = needed.filter((r) => count(r) === 0);
    if (missing.length) return { state: 'todo', text: `To do: add ${list(missing.map((r) => (r === 'accountant' ? 'an accountant' : `a ${r}`)))}` };
    return { state: 'done', text: `Done: ${needed.map((r) => plural(count(r), r)).join(', ')}` };
  });
  body.supervisor_site = await guarded(db, async (tx) => {
    if (supervisors === 0) return { state: 'waiting', text: 'Waiting: Staff added' };
    if (!project) return { state: 'waiting', text: `Waiting: ${DEF.first_booking.title}` };
    const [r] = await rowsOf<{ c: string; with_site: string }>(
      tx,
      sql`select count(*) as c, count(*) filter (where exists (select 1 from user_projects up where up.user_id = u.id)) as with_site
          from users u where u.role = 'supervisor' and u.active`,
    );
    return n(r?.with_site) === n(r?.c) && n(r?.c) > 0 ? { state: 'done' } : { state: 'todo', text: `To do: ${n(r?.with_site)} of ${plural(n(r?.c), 'supervisor')} have a site` };
  });
  body.supervisor_signed_in = await guarded(db, async (tx) => {
    if (supervisors === 0) return { state: 'waiting', text: 'Waiting: Staff added' };
    const [r] = await rowsOf<{ c: string; signed: string }>(
      tx,
      sql`select count(*) as c, count(*) filter (where exists (select 1 from sessions s where s.user_id = u.id)) as signed
          from users u where u.role = 'supervisor' and u.active`,
    );
    return n(r?.signed) === n(r?.c) && n(r?.c) > 0 ? { state: 'done' } : { state: 'todo', text: `To do: ${n(r?.signed)} of ${plural(n(r?.c), 'supervisor')} signed in` };
  });
  body.items = await guarded(db, async (tx) => {
    const [r] = await rowsOf<{ c: string }>(tx, sql`select count(*) as c from items where active`);
    return n(r?.c) > 0 ? { state: 'done', text: `Done: ${plural(n(r?.c), 'item')}` } : { state: 'todo' };
  });
  body.rate_card = await guarded(db, async (tx) => {
    const [r] = await rowsOf<{ c: string; ready: string }>(
      tx,
      sql`select count(*) as c, count(*) filter (where checked_at is not null and cost_rate_paise is not null) as ready from quote_tiers`,
    );
    const total = n(r?.c);
    return total > 0 && n(r?.ready) === total ? { state: 'done' } : { state: 'todo', text: `To do: ${n(r?.ready)} of ${plural(total, 'tier')}` };
  });
  // Pass 11, 2b: the trade rate list, for quotations by trade (brickwork, painting and the like).
  body.trade_rates = await guarded(db, async (tx) => {
    const [r] = await rowsOf<{ c: string; ready: string }>(
      tx,
      sql`select count(*) as c, count(*) filter (where cost_rate_paise is not null and sell_rate_paise is not null) as ready from trade_rates where active`,
    );
    const total = n(r?.c);
    if (total === 0) return { state: 'todo', text: 'To do: no trades yet' };
    return n(r?.ready) === total ? { state: 'done', text: `Done: ${plural(total, 'line')}` } : { state: 'todo', text: `To do: ${n(r?.ready)} of ${plural(total, 'line')} have our rates` };
  });
  body.first_booking = await guarded(db, async () => (project ? { state: 'done', link: `/bookings/${project.bookingId}` } : { state: 'todo' }));
  const waitProject: Body = { state: 'waiting', text: `Waiting: ${DEF.first_booking.title}` };
  const setup = project
    ? await db.transaction((tx) => projectSetup(tx, project.projectId, user)).catch(() => null)
    : null;
  body.site_location_budget = await guarded(db, async () => {
    if (!project) return waitProject;
    if (!setup) throw new Error('set-up not read');
    const missing = [!setup.steps.find((s) => s.key === 'location')?.done && 'location', !setup.steps.find((s) => s.key === 'budget')?.done && 'budget'].filter((x): x is string => !!x);
    return { state: missing.length ? 'todo' : 'done', text: missing.length ? `To do: ${list(missing)}` : undefined, link: `/projects/${project.projectId}/setup` };
  });
  body.site_float = await guarded(db, async () => {
    if (!project) return waitProject;
    if (!setup) throw new Error('set-up not read');
    // 2.4's site_float step: a posted float that is neither a reversal nor reversed.
    return { state: setup.steps.find((s) => s.key === 'site_float')?.done ? 'done' : 'todo' };
  });
  const supervisorReady = body.supervisor_site?.state === 'done';
  body.first_attendance = await guarded(db, async (tx) => {
    if (!project) return waitProject;
    const [r] = await rowsOf<{ found: boolean }>(tx, sql`select exists (select 1 from attendance t where t.project_id = ${project.projectId}) as found`);
    if (r?.found) return { state: 'done' };
    return supervisorReady ? { state: 'todo' } : { state: 'waiting', text: `Waiting: ${DEF.supervisor_site.title}` };
  });
  body.first_report = await guarded(db, async (tx) => {
    if (!project) return waitProject;
    const [r] = await rowsOf<{ found: boolean }>(
      tx,
      sql`select exists (select 1 from daily_reports d where d.project_id = ${project.projectId} and d.status not in ('draft', 'cancelled')) as found`,
    );
    if (r?.found) return { state: 'done' };
    return supervisorReady ? { state: 'todo' } : { state: 'waiting', text: `Waiting: ${DEF.supervisor_site.title}` };
  });
  body.backup = await guarded(db, async () => {
    // Never Done from the schedule alone: only from a reported success copied off the server.
    const s = await backupStatus(new Date());
    if (s.state === 'ok') return { state: 'done' };
    if (s.state === 'not_reported') return { state: 'cannot', text: 'Cannot check: not reported yet' };
    return { state: 'todo', text: `To do: ${s.label}` };
  });

  const names = await rowsOf<{ id: string; name: string }>(db, sql`select id, name from users`).catch(() => [] as Array<{ id: string; name: string }>);
  const steps: SetupStep[] = STEP_IDS.map((id, i) => {
    const d = DEF[id];
    const b = body[id] ?? { state: 'cannot' as const, text: 'Cannot check: this step could not be read. Retry.' };
    const nn = d.optional ? notNeeded[id as OptionalStep] : undefined;
    const may = d.may(user.role);
    const state: StepState = nn ? 'not_needed' : b.state;
    const word = { done: 'Done', todo: 'To do', waiting: 'Waiting', cannot: 'Cannot check', not_needed: 'Not needed' }[state];
    return {
      id,
      n: i + 1,
      group: d.group,
      title: d.title,
      who: d.who,
      state,
      stateText: nn ? `Not needed: ${nn.reason}` : (b.text ?? word),
      optional: !!d.optional,
      link: b.link ?? d.link,
      action: may ? d.action : null,
      askOwner: !may && user.role !== 'owner',
      notNeeded: nn ? { byName: names.find((u) => u.id === nn.by)?.name ?? null, at: nn.at, reason: nn.reason } : null,
      optionalKeys: user.role !== 'owner' ? [] : id === 'staff' ? (['staff_manager', 'staff_accountant'] as const).filter((k) => !notNeeded[k]) : d.optional && !nn ? [id as OptionalStep] : [],
      caNote: d.ca ?? null,
    };
  });
  return assemble('office', steps, user.role, today);
}

function assemble(view: GettingStartedBody['view'], steps: SetupStep[], role: Role, today: string, extra: Partial<GettingStartedBody> = {}): GettingStartedBody {
  const counted = steps.filter((s) => s.state !== 'not_needed');
  const done = counted.filter((s) => s.state === 'done').length;
  const groupIds = [...new Set(steps.map((s) => s.group))];
  const groups: SetupGroup[] = groupIds.map((g) => {
    const of = steps.filter((s) => s.group === g);
    const c = of.filter((s) => s.state !== 'not_needed');
    return { id: g, title: view === 'supervisor' ? 'Your first day' : GROUP_TITLE[g], done: c.filter((s) => s.state === 'done').length, total: c.length, steps: of };
  });
  const open = steps.filter((s) => s.state === 'todo');
  const mine = open.find((s) => s.who === ROLE_WHO[role]);
  const pick = mine ?? open[0] ?? null;
  return {
    view,
    today,
    done,
    total: counted.length,
    next: pick ? { id: pick.id, n: pick.n, title: pick.title, who: pick.who, link: pick.link, action: pick.action, askOwner: pick.askOwner, stateText: pick.stateText } : null,
    groups,
    allDone: counted.length > 0 && done === counted.length,
    canMarkNotNeeded: role === 'owner',
    limits: view === 'supervisor' ? [GETTING_STARTED_LIMITS[1]!] : GETTING_STARTED_LIMITS,
    ...extra,
  };
}

/** A supervisor's own first day: signed in, his site, attendance today, today's report. No money, no other people. */
async function supervisorDay(db: DbOrTx, user: AuthUser, today: string): Promise<GettingStartedBody> {
  const own = user.projectIds;
  const hasSite = own.length > 0;
  const step = (id: StepId, n: number, title: string, b: Body, link: string | null, action: string | null): SetupStep => ({
    id, n, group: 'first_project', title, who: 'Supervisor', state: b.state,
    stateText: b.text ?? { done: 'Done', todo: 'To do', waiting: 'Waiting', cannot: 'Cannot check' }[b.state],
    optional: false, link, action, askOwner: false, notNeeded: null, optionalKeys: [], caNote: null,
  });
  const ids = sql.join(own.map((p) => sql`${p}::uuid`), sql`, `);
  const attendance: Body = hasSite
    ? await guarded(db, async (tx) => {
        const [r] = await rowsOf<{ found: boolean }>(tx, sql`select exists (select 1 from attendance t where t.project_id in (${ids}) and t.date = ${today}) as found`);
        return r?.found ? { state: 'done' } : { state: 'todo' };
      })
    : { state: 'waiting', text: 'Waiting: your site' };
  const report: Body = hasSite
    ? await guarded(db, async (tx) => {
        const [r] = await rowsOf<{ found: boolean }>(
          tx,
          sql`select exists (select 1 from daily_reports d where d.project_id in (${ids}) and d.report_date = ${today} and d.status not in ('draft', 'cancelled')) as found`,
        );
        return r?.found ? { state: 'done' } : { state: 'todo' };
      })
    : { state: 'waiting', text: 'Waiting: your site' };
  const steps = [
    // He is reading this, so a sign-in happened.
    step('supervisor_signed_in', 1, 'Signed in', { state: 'done' }, null, null),
    step('supervisor_site', 2, 'Your site', hasSite ? { state: 'done' } : { state: 'todo', text: 'To do: ask the office to add you' }, null, null),
    step('first_attendance', 3, 'Mark attendance', attendance, '/labour', 'Mark attendance'),
    step('first_report', 4, "Send today's report", report, '/dpr/new', "Write today's report"),
  ];
  return assemble('supervisor', steps, 'supervisor', today, { askOffice: !hasSite, canMarkNotNeeded: false });
}

export const notNeededSchema = z
  .object({
    step: z.string().trim().min(1).max(40),
    /** A reason marks the step Not needed; null takes the mark off. */
    reason: z.string().trim().min(3, 'Say why it is not needed').max(200).nullable(),
  })
  .strict();

export function assertOptional(step: string): asserts step is OptionalStep {
  if (!(OPTIONAL_STEPS as readonly string[]).includes(step)) throw new DomainError('STEP_NOT_OPTIONAL', 422, ERROR_MESSAGES.STEP_NOT_OPTIONAL);
}

