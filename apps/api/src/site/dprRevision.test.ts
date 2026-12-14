import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { eq, sql } from 'drizzle-orm';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { dailyReports } from '../db/schema/site.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let seq = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
async function report(opts: { actor?: Signed; projectId?: string } = {}) {
  const actor = opts.actor ?? w.manager;
  const projectId = opts.projectId ?? read(await go(w.owner, 'POST', '/api/projects', {
    code: 'DPR-REV-' + (++seq), name: 'Fictional DPR site ' + seq, type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
  }), 201).id;
  const d = read(await go(actor, 'POST', '/api/dpr', {
    projectId, reportDate: date, weather: 'clear', notes: 'Original site notes', machinery: 'Fictional mixer',
    manpower: [{ contractorId: w.contractorId, trade: 'Mason', headcount: 2 }],
    work: [{ activity: 'Original plaster work', qty: '10', uom: 'sqm' }],
    hindrances: [{ category: 'drawing', description: 'Fictional drawing awaited', hoursLost: 1 }],
  }), 201);
  read(await upload(w.app, actor, { docType: 'dpr', docId: d.id }, {
    filename: 'fictional-site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg',
  }), 201);
  return d;
}
const detail = (d: { id: string }, actor = w.owner) => go(actor, 'GET', '/api/dpr/' + d.id).then(read);
const patch = (d: { id: string }, values: unknown, actor = w.manager) => go(actor, 'PATCH', '/api/dpr/' + d.id, values);
const action = (d: { id: string }, name: string, actor = name === 'submit' || name === 'discard' ? w.manager : w.owner) =>
  go(actor, 'POST', '/api/dpr/' + d.id + '/' + name, name === 'reject' ? { comment: 'Fictional correction required' } : {});
async function editCount(id: string) {
  const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity='daily_reports' and entity_id=${id} and action='update'`);
  return rows.rows[0]!.n;
}
async function gate() {
  let ready!: () => void, open!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; });
  const free = new Promise<void>(resolve => { open = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await free; });
  await acquired; return async () => { open(); await holding; };
}
async function waitLocks(count: number) {
  const until = Date.now() + 2500;
  while (Date.now() < until) {
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (rows.rows[0]!.n >= count) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('The DPR operations did not reach the fixture locks');
}

// Pause only the first detail's section read. Writer queries use other clients normally.
function pauseSections() {
  const original = pg.Client.prototype.query;
  let reached!: () => void, resume!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  const free = new Promise<void>(resolve => { resume = resolve; });
  let armed = true;
  const spy = vi.spyOn(pg.Client.prototype, 'query');
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const config = args[0] as string | { text?: string };
    const text = typeof config === 'string' ? config : config?.text ?? '';
    if (armed && text.includes('from "dpr_manpower"') && !text.includes('delete')) {
      armed = false;
      reached();
      return free.then(() => Reflect.apply(original, this, args));
    }
    return Reflect.apply(original, this, args);
  } as typeof pg.Client.prototype.query);
  return { ready, release: () => { resume(); spy.mockRestore(); } };
}

describe('Daily report revision checks', () => {
  it('refuses a legacy versionless edit without replacing notes, sections or photo context', async () => {
    const d = await report(), before = await detail(d);
    expect(read(await patch(d, { notes: 'Old browser draft' }), 409)).toEqual({ code: 'DPR_CHANGED', message: CONFLICT_MESSAGES.DPR_OUTDATED });
    expect(await detail(d)).toMatchObject({
      updatedAt: before.updatedAt, notes: before.notes, work: before.work, hindrances: before.hindrances, attachments: before.attachments,
    });
    expect(await editCount(d.id)).toBe(0);
  });
  it('preserves the first saved work and notes when a second tab sends an older full section', async () => {
    const d = await report();
    const saved = read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Saved foreman note', work: [{ activity: 'Corrected plaster work', qty: '12', uom: 'sqm' }] }));
    expect(read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Older notes', work: [{ activity: 'Original plaster work', qty: '30', uom: 'sqm' }] }), 409).code).toBe('DPR_CHANGED');
    expect(await detail(d)).toMatchObject({ notes: saved.notes, work: saved.work, updatedAt: saved.updatedAt });
    expect(await editCount(d.id)).toBe(1);
    read(await patch(d, { expectedUpdatedAt: saved.updatedAt, notes: 'Deliberately reviewed note' }));
  });
  it('allows one of two simultaneous saves and records one change', async () => {
    const d = await report();
    const writes = await Promise.all(['Phone discussion', 'Office correction'].map(notes => patch(d, { expectedUpdatedAt: d.updatedAt, notes })));
    expect(writes.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const winner = read(writes.find(r => r.statusCode === 200)!);
    expect(read(writes.find(r => r.statusCode === 409)!, 409).code).toBe('DPR_CHANGED');
    expect(await detail(d)).toMatchObject({ notes: winner.notes, updatedAt: winner.updatedAt });
    expect(await editCount(d.id)).toBe(1);
  });
  it('rechecks the saved version after waiting for the earlier writer', async () => {
    const d = await report(), release = await gate();
    const first = patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Earlier committed note' });
    let second: ReturnType<typeof patch> | undefined;
    try { await waitLocks(1); second = patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Waiting older note' }); await waitLocks(2); }
    finally { await release(); }
    read(await first);
    expect(read(await second!, 409).code).toBe('DPR_CHANGED');
    expect((await detail(d)).notes).toBe('Earlier committed note');
    expect(await editCount(d.id)).toBe(1);
  });
  it('keeps creator and state checks ahead of version conflicts', async () => {
    const d = await report();
    for (const values of [{ notes: 'x' }, { expectedUpdatedAt: d.updatedAt, notes: 'x' }])
      expect(read(await patch(d, values, w.owner), 403).code).toBe('FORBIDDEN');
    read(await action(d, 'submit'));
    expect(read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Old submitted draft' }), 409).code).toBe('NOT_EDITABLE');
  });
  it('refuses stale and legacy edits after the writer loses the project assignment', async () => {
    const d = await report({ actor: w.supervisor, projectId: w.projectId });
    const assign = (projectIds: string[]) => w.app.inject({ method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects',
      headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds } });
    read(await assign([w.otherProjectId]));
    try {
      for (const values of [{ notes: 'x' }, { expectedUpdatedAt: d.updatedAt, notes: 'x' }])
        expect(read(await patch(d, values, w.supervisor), 403).code).toBe('PROJECT_FORBIDDEN');
      expect(read(await go(w.supervisor, 'GET', '/api/dpr/' + d.id), 403).code).toBe('FORBIDDEN');
      expect(await editCount(d.id)).toBe(0);
    } finally { read(await assign([w.projectId])); }
  });
  it('advances a revision through rapid edits and workflow transitions even after a clock correction', async () => {
    const d = await report(), future = new Date(Date.now() + 60000);
    await w.db.update(dailyReports).set({ updatedAt: future }).where(eq(dailyReports.id, d.id));
    const saved = read(await patch(d, { expectedUpdatedAt: future.toISOString(), notes: 'Clock correction' }));
    expect(Date.parse(saved.updatedAt)).toBeGreaterThan(future.valueOf());
    const submitted = read(await action(d, 'submit'));
    expect(Date.parse(submitted.updatedAt)).toBeGreaterThan(Date.parse(saved.updatedAt));
    const returned = read(await action(d, 'reject'));
    expect(Date.parse(returned.updatedAt)).toBeGreaterThan(Date.parse(submitted.updatedAt));
    expect(read(await patch(d, { expectedUpdatedAt: saved.updatedAt, notes: 'Before review' }), 409).code).toBe('DPR_CHANGED');
    const corrected = read(await patch(d, { expectedUpdatedAt: returned.updatedAt, notes: 'After review' }));
    expect(Date.parse(corrected.updatedAt)).toBeGreaterThan(Date.parse(returned.updatedAt));
    const submittedAgain = read(await action(d, 'submit'));
    const reviewed = read(await action(d, 'approve'));
    expect(Date.parse(submittedAgain.updatedAt)).toBeGreaterThan(Date.parse(corrected.updatedAt));
    expect(Date.parse(reviewed.updatedAt)).toBeGreaterThan(Date.parse(submittedAgain.updatedAt));
    expect(reviewed.docNo).toBe(submitted.docNo);
  });
  it('keeps resolution metadata server-managed and invalidates the draft version when a blocker is resolved', async () => {
    const d = await report();
    const resolved = read(await go(w.owner, 'POST', '/api/dpr-hindrances/' + d.hindrances[0].id + '/resolve', { note: 'Approved drawing received' }));
    expect(Date.parse(resolved.updatedAt)).toBeGreaterThan(Date.parse(d.updatedAt));
    expect(read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Before blocker resolution' }), 409).code).toBe('DPR_CHANGED');
    const saved = read(await patch(d, {
      expectedUpdatedAt: resolved.updatedAt, notes: 'Current notes',
      hindrances: [{ category: 'drawing', description: d.hindrances[0].description, hoursLost: 1 }],
    }));
    expect(saved.hindrances[0]).toMatchObject({ status: 'resolved', resolutionNote: 'Approved drawing received', resolvedAt: resolved.hindrances[0].resolvedAt });
    expect(read(await patch(d, { expectedUpdatedAt: saved.updatedAt, hindrances: [{
      category: 'drawing', description: 'Client-supplied status', status: 'resolved',
    }] }), 400).code).toBe('VALIDATION');
  });
  it('preserves a resolution that commits while an older draft save waits', async () => {
    const d = await report(), release = await gate();
    const resolving = go(w.owner, 'POST', '/api/dpr-hindrances/' + d.hindrances[0].id + '/resolve', { note: 'Office drawing released' });
    let editing: ReturnType<typeof patch> | undefined;
    try {
      await waitLocks(1);
      editing = patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Earlier unresolved report' });
      await waitLocks(2);
    } finally { await release(); }
    read(await resolving);
    expect(read(await editing!, 409).code).toBe('DPR_CHANGED');
    expect((await detail(d)).hindrances[0]).toMatchObject({ status: 'resolved', resolutionNote: 'Office drawing released' });
    expect(await editCount(d.id)).toBe(0);
  });
  it('does not resolve a replacement blocker by guessing when the draft edit commits first', async () => {
    const d = await report(), release = await gate();
    const editing = patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Saved site correction' });
    let resolving: ReturnType<typeof go> | undefined;
    try {
      await waitLocks(1);
      resolving = go(w.owner, 'POST', '/api/dpr-hindrances/' + d.hindrances[0].id + '/resolve', { note: 'Earlier blocker reference' });
      await waitLocks(2);
    } finally { await release(); }
    const saved = read(await editing);
    expect(read(await resolving!, 404).code).toBe('HINDRANCE_NOT_FOUND');
    expect(await detail(d)).toMatchObject({ notes: 'Saved site correction', updatedAt: saved.updatedAt, hindrances: [{ status: 'open', resolutionNote: null }] });
    expect(await editCount(d.id)).toBe(1);
  });
  it.each(['edit', 'resolve'] as const)('returns one consistent GET revision when %s commits between header and sections', async change => {
    const d = await report(), before = await detail(d);
    const paused = pauseSections();
    const reading = go(w.manager, 'GET', '/api/dpr/' + d.id);
    try {
      await paused.ready;
      if (change === 'edit') read(await patch(d, {
        expectedUpdatedAt: d.updatedAt, notes: 'Newer saved notes',
        work: [{ activity: 'Newer saved work', qty: '15', uom: 'sqm' }],
      }));
      else read(await go(w.owner, 'POST', '/api/dpr-hindrances/' + d.hindrances[0].id + '/resolve', { note: 'Drawing approved during read' }));
    } finally { paused.release(); }
    const result = read(await reading);
    expect(result).toMatchObject({
      updatedAt: before.updatedAt, notes: before.notes, work: before.work, hindrances: before.hindrances,
    });
    const current = await detail(d);
    expect(current.updatedAt).not.toBe(result.updatedAt);
    if (change === 'edit') expect(current.work[0].activity).toBe('Newer saved work');
    else expect(current.hindrances[0].status).toBe('resolved');
  });
  it('keeps a resolution response consistent while another tab edits its report', async () => {
    const d = await report();
    const paused = pauseSections();
    const resolving = go(w.owner, 'POST', '/api/dpr-hindrances/' + d.hindrances[0].id + '/resolve', { note: 'Approved before response' });
    let editing: ReturnType<typeof patch> | undefined;
    try {
      await paused.ready;
      const [stored] = await w.db.select({ updatedAt: dailyReports.updatedAt }).from(dailyReports).where(eq(dailyReports.id, d.id));
      editing = patch(d, {
        expectedUpdatedAt: stored!.updatedAt.toISOString(), notes: 'Concurrent newer notes',
        work: [{ activity: 'Concurrent newer work', qty: '20', uom: 'sqm' }],
      });
      let done = false;
      void editing.then(() => { done = true; });
      const until = Date.now() + 2500;
      let blocked = false;
      while (!done && Date.now() < until) {
        const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
        blocked = rows.rows[0]!.n > 0;
        if (blocked) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(done || blocked).toBe(true);
    } finally { paused.release(); }
    const result = read(await resolving);
    expect(result).toMatchObject({
      notes: d.notes, work: d.work, hindrances: [{ status: 'resolved', resolutionNote: 'Approved before response' }],
    });
    const writer = await editing!;
    expect([200, 409]).toContain(writer.statusCode);
    if (writer.statusCode === 409) expect(writer.json().code).toBe('DPR_CHANGED');
  });
  it('returns uncached detail and site/day context for recovery', async () => {
    const d = await report();
    const detailRead = await go(w.manager, 'GET', '/api/dpr/' + d.id);
    expect(read(detailRead).id).toBe(d.id);
    expect(detailRead.headers['cache-control']).toBe('no-store');
    const context = await go(w.manager, 'GET', '/api/projects/' + d.projectId + '/dpr-context/' + d.reportDate);
    expect(read(context).existing).toMatchObject({ id: d.id, status: 'draft' });
    expect(context.headers['cache-control']).toBe('no-store');
  });
});

describe('Conditional daily report submission', () => {
  const submit = (d: { id: string }, match: string | undefined, actor = w.manager) => w.app.inject({
    method: 'POST', url: '/api/dpr/' + d.id + '/submit',
    headers: { authorization: 'Bearer ' + actor.token, ...(match === undefined ? {} : { 'if-match': match }) }, payload: {},
  });
  const quote = (stamp: string) => JSON.stringify(stamp);
  async function submissions(id: string) {
    const rows = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from approval_actions where doc_type='dpr' and doc_id=${id} and action='submit'`);
    return rows.rows[0]!.n;
  }
  it('refuses a newer report saved during photo upload instead of submitting its different work', async () => {
    const d = await report();
    const changed = read(await patch(d, {
      expectedUpdatedAt: d.updatedAt, notes: 'Another tab completed this report',
      work: [{ activity: 'Different verified work', qty: '25', uom: 'sqm' }],
    }));
    expect(read(await submit(d, quote(d.updatedAt)), 409).code).toBe('DPR_CHANGED');
    expect(await detail(d)).toMatchObject({
      status: 'draft', docNo: null, submittedAt: null, notes: changed.notes, work: changed.work, updatedAt: changed.updatedAt,
    });
    expect(await submissions(d.id)).toBe(0);
  });
  it('submits the matching quoted revision once and keeps state errors authoritative', async () => {
    const d = await report();
    const sent = read(await submit(d, quote(d.updatedAt)));
    expect(sent).toMatchObject({ status: 'submitted', notes: d.notes, work: d.work });
    expect(sent.docNo).toMatch(/^DPR\//);
    expect(read(await submit(d, quote(d.updatedAt)), 409).code).toBe('INVALID_TRANSITION');
    expect(await submissions(d.id)).toBe(1);
  });
  it('preserves the existing creator refusal before a stale revision response', async () => {
    const d = await report();
    const changed = read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Updated by original writer' }));
    expect(read(await submit(d, quote(d.updatedAt), w.owner), 403).code).toBe('FORBIDDEN');
    expect(await detail(d)).toMatchObject({ status: 'draft', updatedAt: changed.updatedAt });
    expect(await submissions(d.id)).toBe(0);
  });
  it('checks the revision after waiting for another save to commit', async () => {
    const d = await report(), release = await gate();
    const saving = patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Saved before queued submission' });
    let sending: ReturnType<typeof submit> | undefined;
    try { await waitLocks(1); sending = submit(d, quote(d.updatedAt)); await waitLocks(2); }
    finally { await release(); }
    const changed = read(await saving);
    expect(read(await sending!, 409).code).toBe('DPR_CHANGED');
    expect(await detail(d)).toMatchObject({ status: 'draft', notes: changed.notes, updatedAt: changed.updatedAt });
    expect(await submissions(d.id)).toBe(0);
  });
  it.each(['not-quoted', '"not-a-timestamp"', '*', 'W/"2026-12-13T00:00:00.000Z"'])('rejects malformed supplied If-Match %s without advancing the report', async match => {
    const d = await report();
    expect(read(await submit(d, match), 400).code).toBe('VALIDATION');
    expect(await detail(d)).toMatchObject({ status: 'draft', updatedAt: d.updatedAt });
    expect(await submissions(d.id)).toBe(0);
  });
  it('retains submission compatibility when the older client omits If-Match', async () => {
    const d = await report();
    const changed = read(await patch(d, { expectedUpdatedAt: d.updatedAt, notes: 'Current report submitted by legacy client' }));
    expect(read(await submit(d, undefined))).toMatchObject({ status: 'submitted', notes: changed.notes });
    expect(await submissions(d.id)).toBe(1);
  });
  it('ignores If-Match on unrelated workflow actions', async () => {
    const d = await report();
    const discarded = await w.app.inject({
      method: 'POST', url: '/api/dpr/' + d.id + '/discard',
      headers: { authorization: 'Bearer ' + w.manager.token, 'if-match': '*' }, payload: {},
    });
    expect(read(discarded).status).toBe('cancelled');
  });
  it('retains report access refusal after the original supervisor loses the site', async () => {
    const project = read(await go(w.owner, 'POST', '/api/projects', {
      code: 'DPR-COND-' + (++seq), name: 'Fictional conditional site', type: 'turnkey', siteAddress: 'Fictional site', stateCode: '23',
    }), 201);
    const assign = (ids: string[]) => w.app.inject({
      method: 'PUT', url: '/api/users/' + w.supervisor.id + '/projects',
      headers: { authorization: 'Bearer ' + w.owner.token }, payload: { projectIds: ids },
    });
    read(await assign([w.projectId, project.id]));
    const d = await report({ actor: w.supervisor, projectId: project.id });
    read(await assign([w.otherProjectId]));
    try {
      expect(read(await submit(d, quote(d.updatedAt), w.supervisor), 403).code).toBe('FORBIDDEN');
      expect((await detail(d)).status).toBe('draft');
      expect(await submissions(d.id)).toBe(0);
    } finally { read(await assign([w.projectId])); }
  });
});
