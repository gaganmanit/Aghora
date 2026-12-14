import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { billWorld, call, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let seq = 0;
const date = todayIst();
const read = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => { w = await billWorld(); }, 60_000);
afterAll(async () => { await w?.ctx.close(); });
const act = (h: { id: string }, action: string) => go(action === 'submit' ? w.manager : w.owner, 'POST', '/api/handovers/' + h.id + '/' + action, action === 'cancel' ? { comment: 'Fictional handover withdrawn' } : {});
async function handover(opts: { unit?: string; projectId?: string; stage?: 'draft' | 'submitted' | 'posted' } = {}) {
  const h = read(await go(w.manager, 'POST', '/api/handovers', {
    projectId: opts.projectId ?? w.projectId, unit: opts.unit ?? 'Fictional Villa ' + (++seq), handoverDate: date,
    receivedBy: 'Fictional client', dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }],
  }), 201);
  if (opts.stage !== 'draft') read(await act(h, 'submit'));
  if (opts.stage === 'posted') read(await act(h, 'approve'));
  return h;
}
const snag = (unit: string, projectId = w.projectId) => go(w.manager, 'POST', '/api/snags', {
  projectId, unit, location: 'Fictional room', description: 'Fictional crack awaiting repair', category: 'civil', severity: 'minor', assigneeType: 'contractor', assigneeContractorId: w.contractorId,
});
const ticket = (h: { id: string; projectId: string }) => go(w.manager, 'POST', '/api/dlp-tickets', {
  projectId: h.projectId, handoverId: h.id, reportedOn: date, reportedBy: 'Fictional client',
  description: 'Fictional post-handover leak', category: 'waterproofing', severity: 'minor',
});
const detail = (h: { id: string }) => go(w.owner, 'GET', '/api/handovers/' + h.id).then(read);
async function gate() {
  let ready!: () => void, open!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; });
  const free = new Promise<void>(resolve => { open = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await free; });
  await acquired;
  return async () => { open(); await holding; };
}
async function waitLocks(count: number, auditOnly = false) {
  const until = Date.now() + 2500;
  while (Date.now() < until) {
    const query = auditOnly ? sql`select count(*)::int as n from pg_locks where relation='audit_log'::regclass and database=(select oid from pg_database where datname=current_database()) and mode='RowExclusiveLock' and not granted`
      : sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
    const result = await w.db.execute<{ n: number }>(query);
    if (result.rows[0]!.n >= count) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Fixture operations did not reach their expected locks');
}
async function approvalCount(id: string) {
  const result = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from approval_actions where doc_type='handover' and doc_id=${id} and action='approve'`);
  return result.rows[0]!.n;
}

describe('Certificate decisions with simultaneous defect logging', () => {
  it.each(['submit', 'approve'] as const)('rechecks snags at %s when a normalized-unit entry commits first', async verb => {
    const h = await handover({ stage: verb === 'submit' ? 'draft' : 'submitted' });
    const release = await gate();
    const adding = snag('  ' + h.unit.toUpperCase().replaceAll(' ', '   ') + '  ', w.projectId.toUpperCase());
    let deciding: ReturnType<typeof act> | undefined;
    try { await waitLocks(1, true); deciding = act(h, verb); await waitLocks(2); }
    finally { await release(); }
    read(await adding, 201);
    expect(read(await deciding!, 409).code).toBe('SNAGS_OPEN');
    expect(await detail(h)).toMatchObject({ status: verb === 'submit' ? 'draft' : 'submitted', docNo: null, issuedAt: null, snags: { total: 1 } });
    expect(await approvalCount(h.id)).toBe(0);
  });
  it('allows a later snag when certificate issue commits first', async () => {
    const h = await handover();
    const release = await gate();
    const issuing = act(h, 'approve');
    let adding: ReturnType<typeof snag> | undefined;
    try { await waitLocks(1, true); adding = snag(h.unit); await waitLocks(2); }
    finally { await release(); }
    expect(read(await issuing).status).toBe('posted');
    read(await adding!, 201);
    expect(await detail(h)).toMatchObject({ status: 'posted', snags: { total: 1, pending: [{ status: 'open' }] } });
    expect(await approvalCount(h.id)).toBe(1);
  });
  it('sees an open snag moved into the unit before issuing the certificate', async () => {
    const h = await handover(), original = read(await snag('Other unit ' + (++seq)), 201);
    const release = await gate();
    const moving = go(w.manager, 'PATCH', '/api/snags/' + original.id, { unit: h.unit.toUpperCase() });
    let issuing: ReturnType<typeof act> | undefined;
    try { await waitLocks(1, true); issuing = act(h, 'approve'); await waitLocks(2); }
    finally { await release(); }
    read(await moving);
    expect(read(await issuing!, 409).code).toBe('SNAGS_OPEN');
    expect(await detail(h)).toMatchObject({ status: 'submitted', docNo: null, snags: { total: 1 } });
  });
  it('preserves the existing ability to move an open snag after issue', async () => {
    const h = await handover(), original = read(await snag('Other room ' + (++seq)), 201);
    const release = await gate();
    const issuing = act(h, 'approve');
    let moving: ReturnType<typeof go> | undefined;
    try { await waitLocks(1, true); moving = go(w.manager, 'PATCH', '/api/snags/' + original.id, { unit: h.unit }); await waitLocks(2); }
    finally { await release(); }
    read(await issuing);
    read(await moving!);
    expect(await detail(h)).toMatchObject({ status: 'posted', snags: { total: 1 } });
  });
  it('refuses a DLP ticket if withdrawal commits before logging', async () => {
    const h = await handover({ stage: 'posted' });
    const release = await gate();
    const withdrawing = act(h, 'cancel');
    let logging: ReturnType<typeof ticket> | undefined;
    try { await waitLocks(1, true); logging = ticket(h); await waitLocks(2); }
    finally { await release(); }
    read(await withdrawing);
    expect(read(await logging!, 422).code).toBe('NOT_HANDED_OVER');
    expect(await detail(h)).toMatchObject({ status: 'cancelled', tickets: [] });
  });
  it('retains the certificate when a ticket commits before withdrawal', async () => {
    const h = await handover({ stage: 'posted' });
    const release = await gate();
    const logging = ticket(h);
    let withdrawing: ReturnType<typeof act> | undefined;
    try { await waitLocks(1, true); withdrawing = act(h, 'cancel'); await waitLocks(2); }
    finally { await release(); }
    read(await logging, 201);
    expect(read(await withdrawing!, 409).code).toBe('TICKETS_EXIST');
    expect(await detail(h)).toMatchObject({ status: 'posted', tickets: [{ status: 'open' }] });
  });
  it('accepts DLP reporting after an in-flight issue commits', async () => {
    const h = await handover();
    const release = await gate();
    const issuing = act(h, 'approve');
    let logging: ReturnType<typeof ticket> | undefined;
    try { await waitLocks(1, true); logging = ticket(h); await waitLocks(2); }
    finally { await release(); }
    read(await issuing);
    read(await logging!, 201);
    expect(await detail(h)).toMatchObject({ status: 'posted', tickets: [{ status: 'open' }] });
  });
  it('refuses a queued submission when another editor changes the handover unit first', async () => {
    const h = await handover({ stage: 'draft' });
    const target = 'Revised villa ' + (++seq);
    const release = await gate();
    const moving = go(w.manager, 'PATCH', '/api/handovers/' + h.id, { unit: target });
    let submitting: ReturnType<typeof act> | undefined;
    try { await waitLocks(1, true); submitting = act(h, 'submit'); await waitLocks(2); }
    finally { await release(); }
    read(await moving);
    expect(read(await submitting!, 409).code).toBe('HANDOVER_CHANGED');
    expect(await detail(h)).toMatchObject({ status: 'draft', unit: target, docNo: null });
    read(await act(h, 'submit'));
    read(await act(h, 'approve'));
  });
  it('refuses a queued snag edit if its original unit changed first', async () => {
    const original = read(await snag('Original snag unit ' + (++seq)), 201);
    const target = 'Saved snag unit ' + (++seq);
    const release = await gate();
    const first = go(w.manager, 'PATCH', '/api/snags/' + original.id, { unit: target });
    let second: ReturnType<typeof go> | undefined;
    try {
      await waitLocks(1, true);
      second = go(w.manager, 'PATCH', '/api/snags/' + original.id, { unit: 'Stale edit unit ' + (++seq) });
      await waitLocks(2);
    } finally { await release(); }
    read(await first);
    expect(read(await second!, 409).code).toBe('SNAG_CHANGED');
    expect(read(await go(w.manager, 'GET', '/api/snags/' + original.id))).toMatchObject({ unit: target });
  });
  it('allows opposite open-snag unit moves without inconsistent lock order', async () => {
    const a = read(await snag('Move A ' + (++seq)), 201), b = read(await snag('Move B ' + (++seq)), 201);
    const moves = await Promise.all([
      go(w.manager, 'PATCH', '/api/snags/' + a.id, { unit: b.unit }),
      go(w.manager, 'PATCH', '/api/snags/' + b.id, { unit: a.unit }),
    ]);
    expect(moves.map(r => r.statusCode)).toEqual([200, 200]);
    expect(read(await go(w.manager, 'GET', '/api/snags/' + a.id)).unit).toBe(b.unit);
    expect(read(await go(w.manager, 'GET', '/api/snags/' + b.id)).unit).toBe(a.unit);
  });
  it.each(['unit', 'project'] as const)('keeps a different %s independent of a paused certificate decision', async distinct => {
    const h = await handover();
    const release = await gate();
    const issuing = act(h, 'approve');
    let adding: ReturnType<typeof snag> | undefined;
    try {
      await waitLocks(1, true);
      adding = snag(distinct === 'unit' ? 'Independent unit ' + (++seq) : h.unit, distinct === 'project' ? w.otherProjectId : w.projectId);
      await waitLocks(2, true);
    } finally { await release(); }
    read(await issuing); read(await adding!, 201);
    expect(await detail(h)).toMatchObject({ status: 'posted', snags: { total: 0 } });
  });
});
