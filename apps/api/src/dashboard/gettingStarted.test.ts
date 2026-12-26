import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { accounts } from '../db/schema/accounting.js';
import { users } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { bookings } from '../db/schema/sales.js';
import { seed } from '../db/seed.js';
import { setSetting } from '../masters/settings.js';
import { attachReceipt, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { testApp } from '../test/helpers.js';
import type { GettingStartedBody, SetupStep, StepId } from './gettingStarted.js';

// Pass 11, 4.13: design 11, Getting started (docs/research/dashboards/pass-11.md), one test per
// check before release in the research.
const failing = vi.hoisted(() => ({ backup: false }));
vi.mock('../admin/backupStatus.js', async (orig) => {
  const real = await orig<typeof import('../admin/backupStatus.js')>();
  return {
    ...real,
    backupStatus: async (...args: Parameters<typeof real.backupStatus>) => {
      if (failing.backup) throw new Error('forced failure (test)');
      return real.backupStatus(...args);
    },
  };
});

const statusDir = mkdtempSync(join(tmpdir(), 'aghora-gs-'));
const statusFile = join(statusDir, 'backup-status.json');
process.env.BACKUP_STATUS_FILE = statusFile;

let w: VoucherWorld;
const go = (user: Signed, method: 'GET' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const read = async (user: Signed = w.owner): Promise<GettingStartedBody> => ok(await go(user, 'GET', '/api/dashboard/getting-started'));
const stepOf = (b: GettingStartedBody, id: StepId): SetupStep => b.groups.flatMap((g) => g.steps).find((s) => s.id === id)!;
/** Takes a draft voucher through submit, verify and approve, as the office does. */
async function post(world: VoucherWorld, id: string) {
  await attachReceipt(world, id);
  ok(await call(world.app, world.accountant, 'POST', `/api/vouchers/${id}/submit`, {}));
  ok(await call(world.app, world.manager, 'POST', `/api/vouchers/${id}/verify`, {}));
  expect(ok(await call(world.app, world.owner, 'POST', `/api/vouchers/${id}/approve`, {})).status).toBe('posted');
}
const doneIds = (b: GettingStartedBody) => b.groups.flatMap((g) => g.steps).filter((s) => s.state === 'done').map((s) => s.id);

beforeAll(async () => {
  w = await voucherWorld();
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
  delete process.env.BACKUP_STATUS_FILE;
});

describe('Getting started', () => {
  it('a freshly seeded database: only what the seed truly fills is Done', async () => {
    const ctx = await testApp();
    try {
      await seed(ctx.db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
      const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone: '9800000001', password: 'owner-pass-1', device: 'vitest' } });
      const [owner] = await ctx.db.select().from(users);
      const signed: Signed = { id: owner!.id, role: 'owner', token: login.json().accessToken };
      const res = await call(ctx.app, signed, 'GET', '/api/dashboard/getting-started');
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const b = JSON.parse(res.body) as GettingStartedBody;
      // The seeded company name alone is not step 1.
      expect(stepOf(b, 'firm')).toMatchObject({ state: 'todo', stateText: 'To do: address and GSTIN' });
      // The migration sets the month tax tracking starts from; nothing else is filled by the seed.
      expect(doneIds(b).filter((id) => id !== 'tax_start')).toEqual([]);
      expect(stepOf(b, 'staff').stateText).toBe('To do: add a manager, an accountant and a supervisor');
      expect(stepOf(b, 'supervisor_site')).toMatchObject({ state: 'waiting', stateText: 'Waiting: Staff added' });
      expect(stepOf(b, 'first_attendance')).toMatchObject({ state: 'waiting', stateText: 'Waiting: A booking and its project' });
      expect(stepOf(b, 'backup').state).not.toBe('done');
      expect(b.total).toBe(17);
      expect(b.next).toMatchObject({ id: 'firm', who: 'Owner' });
      // A fresh database: new users start here.
      const design = JSON.parse((await call(ctx.app, signed, 'GET', '/api/dashboard/design')).body);
      expect(design).toMatchObject({ setupRunning: true, effective: 'getting-started' });
    } finally {
      await ctx.close();
    }
  });

  it('a blank address is To do', async () => {
    await setSetting(w.db, 'company.gstin', '23AAAFA1234B1Z9');
    await setSetting(w.db, 'company.address', '   ');
    expect(stepOf(await read(), 'firm')).toMatchObject({ state: 'todo', stateText: 'To do: address' });
    await setSetting(w.db, 'company.address', '1 Fictional Office Road, Bhopal');
    expect(stepOf(await read(), 'firm').state).toBe('done');
  });

  it('a bank group with no child is To do, and so is an inactive bank ledger', async () => {
    expect(stepOf(await read(), 'bank_ledger').state).toBe('todo');
    const [group] = await w.db.select().from(accounts).where(eq(accounts.systemKey, '1120'));
    const [bank] = await w.db
      .insert(accounts)
      .values({ code: '1121', name: 'Fictional Bank current account', kind: 'asset', parentId: group!.id, isCashBank: true, active: false })
      .returning();
    expect(stepOf(await read(), 'bank_ledger').state).toBe('todo');
    await w.db.update(accounts).set({ active: true }).where(eq(accounts.id, bank!.id));
    expect(stepOf(await read(), 'bank_ledger')).toMatchObject({ state: 'done', stateText: 'Done: 1 bank ledger' });
  });

  it('a supervisor deactivated after signing in', async () => {
    let b = await read();
    expect(stepOf(b, 'supervisor_signed_in').state).toBe('done');
    await w.db.update(users).set({ active: false }).where(eq(users.id, w.supervisor.id));
    try {
      b = await read();
      expect(stepOf(b, 'staff')).toMatchObject({ state: 'todo', stateText: 'To do: add a supervisor' });
      expect(stepOf(b, 'supervisor_signed_in')).toMatchObject({ state: 'waiting', stateText: 'Waiting: Staff added' });
    } finally {
      await w.db.update(users).set({ active: true }).where(eq(users.id, w.supervisor.id));
    }
  });

  it('a cancelled booking is not a first project', async () => {
    const [b] = await w.db
      .insert(bookings)
      .values({ bookingNo: 'BK/GS/' + randomUUID().slice(0, 6), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.clientId, stage: 'cancelled', bookingDate: '2026-12-01', agreementValuePaise: 250_000_000, gstBps: 0, createdBy: w.owner.id, cancelledAt: new Date(), cancelReason: 'Fictional: client withdrew' })
      .returning();
    let body = await read();
    expect(stepOf(body, 'first_booking').state).toBe('todo');
    expect(stepOf(body, 'site_float')).toMatchObject({ state: 'waiting', stateText: 'Waiting: A booking and its project' });
    await w.db.update(bookings).set({ stage: 'pre_booking', cancelledAt: null, cancelReason: null }).where(eq(bookings.id, b!.id));
    body = await read();
    expect(stepOf(body, 'first_booking')).toMatchObject({ state: 'done', link: `/bookings/${b!.id}` });
    expect(stepOf(body, 'site_location_budget')).toMatchObject({ state: 'todo', stateText: 'To do: location and budget', link: `/projects/${w.projectId}/setup` });
  });

  it('a float posted then reversed is To do', async () => {
    const v = ok(
      await call(w.app, w.accountant, 'POST', '/api/site-cash/float', { projectId: w.projectId, amountPaise: 500_000, fromAccountId: w.A['1110'], date: '2026-12-20', requestId: randomUUID() }),
      201,
    );
    await post(w, v.id);
    expect(stepOf(await read(), 'site_float').state).toBe('done');
    ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${v.id}/cancel`, { comment: 'Fictional: given by mistake' }));
    expect(stepOf(await read(), 'site_float').state).toBe('todo');
  });

  it('a draft daily report is not a report', async () => {
    await w.db.execute(sql`insert into daily_reports (project_id, report_date, weather, status, created_by) values (${w.projectId}, '2026-12-20', 'clear', 'draft', ${w.supervisor.id})`);
    expect(stepOf(await read(), 'first_report').state).not.toBe('done');
    await w.db.execute(sql`update daily_reports set status = 'submitted', doc_no = 'DPR/GS/0001', submitted_at = now() where project_id = ${w.projectId}`);
    expect(stepOf(await read(), 'first_report').state).toBe('done');
  });

  it("each role's body", async () => {
    const owner = await read(w.owner);
    expect(owner.canMarkNotNeeded).toBe(true);
    expect(stepOf(owner, 'opening_balances').optionalKeys).toEqual(['opening_balances']);
    const manager = await read(w.manager);
    expect(manager.view).toBe('office');
    expect(manager.canMarkNotNeeded).toBe(false);
    expect(manager.groups.flatMap((g) => g.steps).every((s) => s.optionalKeys.length === 0)).toBe(true);
    expect(stepOf(manager, 'firm')).toMatchObject({ action: null, askOwner: true });
    const accountant = await read(w.accountant);
    expect(stepOf(accountant, 'bank_ledger').action).toBe('Add bank account');
    for (const b of [owner, manager, accountant]) expect(JSON.stringify(b)).not.toMatch(/paise|₹|accountNo|ifsc/i);

    const sup = await read(w.supervisor);
    expect(sup.view).toBe('supervisor');
    expect(sup.groups).toHaveLength(1);
    expect(sup.groups[0]!.title).toBe('Your first day');
    expect(sup.groups[0]!.steps.map((s) => s.title)).toEqual(['Signed in', 'Your site', 'Mark attendance', "Send today's report"]);
    expect(sup.total).toBe(4);
    expect(sup.askOffice).toBe(false);
    const text = JSON.stringify(sup);
    expect(text).not.toMatch(/paise|₹|budget|float|bank|backup|manager|accountant/i);
    // A supervisor with no site is asked to ask the office.
    const fresh = await w.newUser('9800000077', 'supervisor');
    const none = await read(fresh);
    expect(none.askOffice).toBe(true);
    expect(none.groups[0]!.steps[1]).toMatchObject({ state: 'todo', stateText: 'To do: ask the office to add you' });
    expect(none.groups[0]!.steps[2]!.state).toBe('waiting');
  });

  it('Not needed on a step that is not optional', async () => {
    const bad = await go(w.owner, 'PUT', '/api/dashboard/getting-started/not-needed', { step: 'firm', reason: 'Fictional: not needed' });
    expect(bad.statusCode).toBe(422);
    expect(JSON.parse(bad.body).code).toBe('STEP_NOT_OPTIONAL');
    expect((await go(w.manager, 'PUT', '/api/dashboard/getting-started/not-needed', { step: 'opening_balances', reason: 'Fictional: new firm' })).statusCode).toBe(403);
    const before = await read();
    const after: GettingStartedBody = ok(await go(w.owner, 'PUT', '/api/dashboard/getting-started/not-needed', { step: 'opening_balances', reason: 'Fictional: a new firm, nothing to bring in' }));
    expect(after.total).toBe(before.total - 1);
    expect(`${after.done} of ${after.total}`).toMatch(/ of 16$/);
    expect(stepOf(after, 'opening_balances')).toMatchObject({ state: 'not_needed', stateText: 'Not needed: Fictional: a new firm, nothing to bring in', notNeeded: { byName: expect.any(String) } });
    const undone: GettingStartedBody = ok(await go(w.owner, 'PUT', '/api/dashboard/getting-started/not-needed', { step: 'opening_balances', reason: null }));
    expect(undone.total).toBe(before.total);
  });

  it('one step forced to fail reads Cannot check and is not counted', async () => {
    writeFileSync(statusFile, JSON.stringify({ finishedAt: new Date().toISOString(), ok: true, sizeBytes: 1000, offsite: 'copied' }));
    expect(stepOf(await read(), 'backup').state).toBe('done');
    failing.backup = true;
    try {
      const b = await read();
      expect(stepOf(b, 'backup')).toMatchObject({ state: 'cannot', stateText: 'Cannot check: this step could not be read. Retry.' });
      expect(b.done).toBe(doneIds(b).length);
      expect(stepOf(b, 'firm').state).toBe('done');
    } finally {
      failing.backup = false;
    }
  });

  it('a new user starts here until a posted voucher names a project; a chosen design is kept', async () => {
    // The float above was posted and then cancelled: a reversal pair still names the project, so post afresh in a clean world.
    const ctx = await voucherWorld();
    try {
      const design = async (u: Signed) => JSON.parse((await call(ctx.app, u, 'GET', '/api/dashboard/design')).body);
      expect(await design(ctx.accountant)).toMatchObject({ setupRunning: true, effective: 'getting-started', userDesign: null });
      expect((await call(ctx.app, ctx.manager, 'PUT', '/api/dashboard/design', { designId: 'month-close' })).statusCode).toBe(200);
      expect(await design(ctx.manager)).toMatchObject({ effective: 'month-close' });
      // A voucher with no project does not end set-up.
      const plain = ok(
        await call(ctx.app, ctx.accountant, 'POST', '/api/vouchers', { type: 'payment', date: '2026-12-20', narration: 'Fictional vendor payment', lines: [{ accountId: ctx.A['2110'], partyId: ctx.vendorId, debitPaise: 1000 }, { accountId: ctx.A['1110'], creditPaise: 1000 }] }),
        201,
      );
      await post(ctx, plain.id);
      expect((await design(ctx.accountant)).setupRunning).toBe(true);
      const named = ok(
        await call(ctx.app, ctx.accountant, 'POST', '/api/vouchers', { type: 'payment', date: '2026-12-20', narration: 'Fictional site cost', lines: [{ accountId: ctx.A['5100'], projectId: ctx.projectId, debitPaise: 1000 }, { accountId: ctx.A['1110'], creditPaise: 1000 }] }),
        201,
      );
      await post(ctx, named.id);
      expect(await design(ctx.accountant)).toMatchObject({ setupRunning: false, effective: 'classic' });
      expect(await design(ctx.manager)).toMatchObject({ effective: 'month-close' });
    } finally {
      await ctx.ctx.close();
    }
  });

  it('the backup line is never Done without a reported success', async () => {
    const states: Array<[unknown, string]> = [
      [{ finishedAt: new Date().toISOString(), ok: true, sizeBytes: 1000, offsite: 'not_set' }, 'todo'],
      [{ finishedAt: new Date().toISOString(), ok: false, step: 'database', offsite: 'not_set' }, 'todo'],
      [{ finishedAt: new Date(Date.now() - 40 * 3_600_000).toISOString(), ok: true, sizeBytes: 1000, offsite: 'copied' }, 'todo'],
      ['not json', 'cannot'],
      [{ finishedAt: new Date().toISOString(), ok: true, sizeBytes: 1000, offsite: 'copied' }, 'done'],
    ];
    for (const [content, state] of states) {
      writeFileSync(statusFile, typeof content === 'string' ? content : JSON.stringify(content));
      expect(stepOf(await read(), 'backup').state, JSON.stringify(content)).toBe(state);
    }
    const body = JSON.stringify(await read());
    expect(body).not.toContain(statusDir);
  });

  it('a project without a booking is not a first project, and a supervisor never sees another site', async () => {
    const [other] = await w.db.insert(projects).values({ code: 'GS-2', name: 'Other site (fictional)', type: 'turnkey', siteAddress: 'Indore', stateCode: '23' }).returning();
    await w.db.execute(sql`insert into daily_reports (doc_no, project_id, report_date, weather, status, created_by, submitted_at) values ('DPR/GS/0002', ${other!.id}, ${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}, 'clear', 'submitted', ${w.owner.id}, now())`);
    const sup = await read(w.supervisor);
    expect(sup.groups[0]!.steps[3]!.state).not.toBe('done');
  });
});
