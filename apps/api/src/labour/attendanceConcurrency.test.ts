import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { attendance } from '../db/schema/labour.js';
import { parties } from '../db/schema/masters.js';
import { projectTasks } from '../db/schema/site.js';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { createWageSheet } from './wages.js';
import { markAttendance } from './attendance.js';

let w: BillWorld;
const day = todayIst();
beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w.ctx.close();
});
const actor = () => ({ id: w.manager.id, role: w.manager.role, projectIds: [] });
const labour = async (name: string) => (await w.db.insert(parties).values({ type: 'labour', name, dailyRatePaise: 80000 }).returning())[0]!.id;
const mark = (entries: unknown[], projectId = w.projectId) =>
  call(w.app, w.manager, 'PUT', `/api/projects/${projectId}/attendance/${day}`, { entries });
const read = async (partyId: string) =>
  (
    await w.db
      .select()
      .from(attendance)
      .where(and(eq(attendance.partyId, partyId), eq(attendance.date, day)))
  )[0]!;
const expected = { status: 'P', otHours: '0.0', taskId: null } as const;

describe('attendance observations', () => {
  it('rejects a changed operator without writing attendance or an audit entry', async () => {
    const id = await labour('Session observed worker');
    const beforeAudit = await w.db.select().from(auditLog);
    const route = `/api/projects/${w.projectId}/attendance/${day}`;
    const entries = [{ partyId: id, status: 'P', expected: null }];
    const changed = await call(w.app, w.manager, 'PUT', route, { entries, expectedOperatorId: w.supervisor.id });
    expect(changed.statusCode, changed.body).toBe(409);
    expect(changed.json()).toMatchObject({ code: 'SESSION_CHANGED', message: CONFLICT_MESSAGES.SESSION_CHANGED });
    expect(await read(id)).toBeUndefined();
    expect((await w.db.select().from(auditLog)).length).toBe(beforeAudit.length);
    const forbidden = await call(w.app, w.accountant, 'PUT', route, { entries, expectedOperatorId: w.manager.id });
    expect(forbidden.statusCode, forbidden.body).toBe(403);
    const same = await call(w.app, w.manager, 'PUT', route, { entries, expectedOperatorId: w.manager.id });
    expect(same.statusCode, same.body).toBe(200);
    expect((await read(id)).markedBy).toBe(w.manager.id);
  });

  it('rejects a stale same-project status and rolls back the complete batch', async () => {
    const one = await labour('First observed worker'),
      two = await labour('Second observed worker');
    expect(
      (
        await mark([
          { partyId: one, status: 'P' },
          { partyId: two, status: 'P' },
        ])
      ).statusCode,
    ).toBe(200);
    expect((await mark([{ partyId: one, status: 'H' }])).statusCode).toBe(200);
    const beforeAudit = await w.db.select().from(auditLog);
    const stale = await mark([
      { partyId: two, status: 'A', expected },
      { partyId: one, status: 'A', expected },
    ]);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('ATTENDANCE_CHANGED');
    expect((await read(one)).status).toBe('H');
    expect((await read(two)).status).toBe('P');
    expect((await w.db.select().from(auditLog)).length).toBe(beforeAudit.length);
    expect(stale.body).not.toMatch(/paise|dailyRate|wageSheet/i);
  });

  it('checks overtime and task while treating equivalent overtime strings equally', async () => {
    const id = await labour('Task observed worker');
    const [task] = await w.db.insert(projectTasks).values({ projectId: w.projectId, name: 'Observed work', createdBy: w.manager.id }).returning();
    expect((await mark([{ partyId: id, status: 'P', otHours: 2, taskId: task!.id }])).statusCode).toBe(200);
    const staleTask = await mark([{ partyId: id, status: 'H', expected: { status: 'P', otHours: '2.0', taskId: null } }]);
    expect(staleTask.statusCode, staleTask.body).toBe(409);
    const staleOt = await mark([{ partyId: id, status: 'H', expected: { status: 'P', otHours: '1.5', taskId: task!.id } }]);
    expect(staleOt.statusCode, staleOt.body).toBe(409);
    const current = await mark([{ partyId: id, status: 'H', expected: { status: 'P', otHours: '2', taskId: task!.id } }]);
    expect(current.statusCode, current.body).toBe(200);
    expect((await read(id)).status).toBe('H');
  });

  it('distinguishes observed absence of a row and a missing previously observed row', async () => {
    const id = await labour('Previously unmarked worker');
    const missing = await mark([{ partyId: id, status: 'H', expected }]);
    expect(missing.statusCode, missing.body).toBe(409);
    expect(missing.json().code).toBe('ATTENDANCE_CHANGED');
    expect((await mark([{ partyId: id, status: 'P', expected: null }])).statusCode).toBe(200);
    const stale = await mark([{ partyId: id, status: 'H', expected: null }]);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('ATTENDANCE_CHANGED');
    expect((await read(id)).status).toBe('P');
    expect((await mark([{ partyId: id, status: 'H' }])).statusCode).toBe(200);
  });

  it('rechecks an existing row after another transaction commits its update', async () => {
    const id = await labour('Racing existing mark');
    await mark([{ partyId: id, status: 'P' }]);
    let release!: () => void, updated!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const ready = new Promise<void>((r) => {
      updated = r;
    });
    const first = w.db.transaction(async (tx) => {
      await markAttendance(tx, w.projectId, day, { entries: [{ partyId: id, status: 'H', otHours: '0.0', expected }] }, actor());
      updated();
      await gate;
    });
    await ready;
    let finished = false;
    const second = mark([{ partyId: id, status: 'A', expected }]).then((r) => {
      finished = true;
      return r;
    });
    try {
      await new Promise((r) => setTimeout(r, 150));
      expect(finished).toBe(false);
    } finally {
      release();
    }
    await first;
    const result = await second;
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().code).toBe('ATTENDANCE_CHANGED');
    expect((await read(id)).status).toBe('H');
  });

  it.each(['same', 'different', 'held'])('guards an unmarked row inserted by another uncommitted transaction in %s project state', async (state) => {
    const id = await labour('Racing first mark');
    const peer = state === 'same' ? await labour('Unchanged batch peer') : null;
    if (peer) await mark([{ partyId: peer, status: 'P' }]);
    let release!: () => void, inserted!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const ready = new Promise<void>((r) => {
      inserted = r;
    });
    const first = w.db.transaction(async (tx) => {
      await markAttendance(
        tx,
        state === 'different' ? w.otherProjectId : w.projectId,
        day,
        { entries: [{ partyId: id, status: 'P', otHours: '0.0', expected: null }] },
        actor(),
      );
      if (state === 'held')
        await createWageSheet(tx, { projectId: w.projectId, from: day, to: day }, { id: w.accountant.id, role: w.accountant.role });
      inserted();
      await gate;
    });
    await ready;
    let finished = false;
    const second = mark([{ partyId: id, status: 'H', expected: null }, ...(peer ? [{ partyId: peer, status: 'A', expected }] : [])]).then((r) => {
      finished = true;
      return r;
    });
    try {
      await new Promise((r) => setTimeout(r, 150));
      expect(finished).toBe(false);
    } finally {
      release();
    }
    await first;
    const result = await second;
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().code).toBe(state === 'different' ? 'ATTENDANCE_CONFLICT' : state === 'held' ? 'ATTENDANCE_LOCKED' : 'ATTENDANCE_CHANGED');
    expect((await read(id)).status).toBe('P');
    if (peer) expect((await read(peer)).status).toBe('P');
  });

  it('keeps cross-project and wage-sheet guards ahead of observation mismatch', async () => {
    const id = await labour('Guard priority worker');
    await mark([{ partyId: id, status: 'P' }]);
    const elsewhere = await mark([{ partyId: id, status: 'H', expected: null }], w.otherProjectId);
    expect(elsewhere.statusCode, elsewhere.body).toBe(409);
    // Pass 12, 3.4: a full day on the first job: a half on another is more than a day.
    expect(elsewhere.json().code).toBe('ATTENDANCE_MORE_THAN_A_DAY');
    const sheet = await call(w.app, w.accountant, 'POST', '/api/wage-sheets', { projectId: w.projectId, from: day, to: day });
    expect(sheet.statusCode, sheet.body).toBe(201);
    const held = await mark([{ partyId: id, status: 'H', expected: null }]);
    expect(held.statusCode, held.body).toBe(409);
    expect(held.json().code).toBe('ATTENDANCE_LOCKED');
  });
});
