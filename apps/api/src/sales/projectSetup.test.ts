import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postEntry, reverseEntry } from '../accounting/posting.js';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';
import { convertedBooking } from './signedBookingFixture.js';

/** Pass 11, 2.4: after conversion, the project's setup list. Names are fictional. */

let w: BillWorld;
const today = todayIst();
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const setup = async (projectId: string, user: Signed = w.accountant) => ok(await call(w.app, user, 'GET', `/api/projects/${projectId}/setup`));
const doneOf = (s: { steps: Array<{ key: string; done: boolean }> }) => Object.fromEntries(s.steps.map((x) => [x.key, x.done]));

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("the project's setup list (Pass 11, 2.4)", () => {
  it('converting a quotation shows five open items', async () => {
    const { b } = await convertedBooking(w);
    const s = await setup(b.projectId);
    expect(s.steps.map((x: { key: string }) => x.key)).toEqual(['supervisor', 'location', 'budget', 'signed_agreement', 'site_float']);
    expect(s).toMatchObject({ done: 0, total: 5 });
    expect(s.steps.every((x: { done: boolean; label: string; link: string }) => !x.done && x.label && x.link)).toBe(true);
    expect(s.steps.filter((x: { money: boolean }) => x.money).map((x: { key: string }) => x.key)).toEqual(['budget', 'signed_agreement', 'site_float']);
    // The projects list reads "Set up: 0 of 5" for it.
    const summary = ok(await call(w.app, w.accountant, 'GET', '/api/project-setup'));
    expect(summary.find((x: { projectId: string }) => x.projectId === b.projectId)).toEqual({ projectId: b.projectId, done: 0, total: 5 });
    expect((await call(w.app, w.supervisor, 'GET', '/api/project-setup')).statusCode).toBe(403);
  });

  it('assigning a supervisor ticks the first by itself', async () => {
    const { b } = await convertedBooking(w);
    ok(await call(w.app, w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId, b.projectId] }));
    const s = await setup(b.projectId);
    expect(doneOf(s)).toMatchObject({ supervisor: true, location: false });
    expect(s.done).toBe(1);
    expect(s.steps[0].detail).toContain('supervisor');
  });

  it('a supervisor never sees the money items', async () => {
    const { b } = await convertedBooking(w);
    ok(await call(w.app, w.owner, 'PUT', `/api/users/${w.supervisor.id}/projects`, { projectIds: [w.projectId, b.projectId] }));
    const s = await setup(b.projectId, w.supervisor);
    expect(s.steps.map((x: { key: string }) => x.key)).toEqual(['supervisor', 'location']);
    expect(s.total).toBe(2);
    expect(JSON.stringify(s)).not.toContain('₹');
    // Not on a supervisor's own site: 403.
    expect((await call(w.app, w.supervisor, 'GET', `/api/projects/${w.otherProjectId}/setup`)).statusCode).toBe(403);
  });

  it('a float posted then reversed is still open', async () => {
    const { b } = await convertedBooking(w);
    const actor = { id: w.owner.id, role: 'owner' as const };
    const float = await w.db.transaction((tx) =>
      postEntry(tx, {
        date: today, narration: 'First site float (fictional)', sourceType: 'test_site_float', sourceId: randomUUID(), prefix: 'JV',
        lines: [{ accountId: w.A['1160']!, projectId: b.projectId, debitPaise: 2_000_000 }, { accountId: w.A['1110']!, creditPaise: 2_000_000 }],
      }, actor),
    );
    expect(doneOf(await setup(b.projectId)).site_float).toBe(true);
    await w.db.transaction((tx) => reverseEntry(tx, float.entryId, { date: today, reason: 'Entered on the wrong site (fictional)' }, actor));
    expect(doneOf(await setup(b.projectId)).site_float).toBe(false);
  });
});
