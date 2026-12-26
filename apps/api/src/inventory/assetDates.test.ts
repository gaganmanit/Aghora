import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { siteAssetEvents, siteAssets } from '../db/schema/inventory.js';
import { billWorld, call, upload, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld;
const today = todayIst();
const day = (days: number) => { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const input = (acquiredOn = day(-10)) => ({ source: 'direct', name: 'Synthetic dated site asset', category: 'tool', qty: 3, costPaise: 300, acquiredOn, projectId: w.projectId, custodianType: 'user', custodianUserId: w.supervisor.id });
const asset = async (acquiredOn = day(-10)) => ok(await go(w.manager, 'POST', '/api/assets', input(acquiredOn)), 201);
const current = async (a: { id: string }) => ok(await go(w.owner, 'GET', '/api/assets/' + a.id));
const move = (a: { id: string }, kind: 'transfer' | 'custody', date: string, dest = w.otherProjectId) => go(w.manager, 'POST', '/api/assets/' + a.id + '/' + kind, { date, ...(kind === 'transfer' ? { toProjectId: dest } : {}), custodianType: 'user', custodianUserId: w.manager.id });
const condition = (a: { id: string }, date: string, value = 'under_repair') => go(w.manager, 'POST', '/api/assets/' + a.id + '/condition', { date, condition: value, note: 'Synthetic dated condition' });
async function check(a: { id: string }, value = 'active') {
  const snapshot = await current(a);
  const v = ok(await go(w.manager, 'POST', '/api/assets/' + a.id + '/verifications', { foundQty: 3, condition: value, expectedProjectId: snapshot.projectId, expectedTransferId: snapshot.transferId }), 201);
  ok(await upload(w.app, w.manager, { docType: 'asset_verification', docId: v.id }, { filename: 'synthetic.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  return { v, record: () => go(w.manager, 'POST', '/api/asset-verifications/' + v.id + '/record', {}) };
}
const writeoffBody = (a: { id: string }, writeoffDate: string, snap: any) => ({ assetId: a.id, writeoffDate, qty: 1, reason: 'lost', note: 'Synthetic dated loss', expectedProjectId: snap.projectId, expectedTransferId: snap.transferId });
async function writeoff(a: { id: string }, date: string) {
  const d = ok(await go(w.manager, 'POST', '/api/asset-writeoffs', writeoffBody(a, date, await current(a))), 201);
  ok(await upload(w.app, w.manager, { docType: 'asset_writeoff', docId: d.id }, { filename: 'synthetic.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201); return d;
}
const step = (d: { id: string }, verb: string, actor = w.manager) => go(actor, 'POST', '/api/asset-writeoffs/' + d.id + '/' + verb, verb === 'cancel' ? { comment: 'Synthetic correction' } : {});
beforeAll(async () => { w = await billWorld(); });
afterAll(async () => { await w?.ctx.close(); });
async function auditGate() {
  let ready!: () => void; let unlock!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; }); const release = new Promise<void>(resolve => { unlock = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await acquired; return async () => { unlock(); await holding; };
}
async function waits(count: number) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.n >= count) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('The fixture operations did not reach their row-lock wait');
}
describe('Asset actual date chronology', () => {
  it('refuses future registration before writing an asset or event', async () => {
    const before = ok(await go(w.owner, 'GET', '/api/assets'));
    expect(ok(await go(w.manager, 'POST', '/api/assets', input(day(1))), 422).code).toBe('BAD_DATE');
    expect(ok(await go(w.owner, 'GET', '/api/assets'))).toHaveLength(before.length);
  });
  it.each(['transfer', 'custody', 'condition'] as const)('refuses future %s without changing state or history', async kind => {
    const a = await asset();
    const r = kind === 'condition' ? await condition(a, day(1)) : await move(a, kind, day(1));
    expect(ok(r, 422).code).toBe('BAD_DATE');
    expect(await current(a)).toMatchObject({ projectId: w.projectId, custodianUserId: w.supervisor.id, condition: 'active', transferId: a.transferId, events: [expect.objectContaining({ event: 'register' })] });
  });
  it.each(['transfer', 'custody', 'condition'] as const)('refuses %s before acquisition', async kind => {
    const a = await asset();
    const r = kind === 'condition' ? await condition(a, day(-11)) : await move(a, kind, day(-11));
    expect(ok(r, 422).code).toBe('BAD_DATE'); expect((await current(a)).events).toHaveLength(1);
  });
  it.each([['transfer', 'custody'], ['custody', 'transfer'], ['transfer', 'transfer'], ['custody', 'custody']] as const)('refuses an older %s after a newer %s', async (older, newer) => {
    const a = await asset(); ok(await move(a, newer, day(-2)));
    const snapshot = await current(a);
    const r = await move(a, older, day(-3), newer === 'transfer' ? w.projectId : w.otherProjectId);
    expect(ok(r, 422).code).toBe('BAD_DATE');
    expect(await current(a)).toMatchObject({ projectId: snapshot.projectId, custodianUserId: snapshot.custodianUserId, transferId: snapshot.transferId });
    expect((await current(a)).events).toHaveLength(2);
  });
  it('accepts acquisition day, same-day movements and legitimate historical dates', async () => {
    const a = await asset(day(-5)); ok(await move(a, 'custody', day(-5))); ok(await move(a, 'transfer', day(-5)));
    ok(await move(a, 'custody', day(-5))); ok(await condition(a, day(-5)));
    expect((await current(a)).events).toHaveLength(5);
    const b = await asset(today); ok(await condition(b, today)); ok(await move(b, 'transfer', today));
  });
  it('refuses an older condition report after a newer condition report', async () => {
    const a = await asset(); ok(await condition(a, day(-2)));
    expect(ok(await condition(a, day(-3), 'damaged'), 422).code).toBe('BAD_DATE'); expect((await current(a)).condition).toBe('under_repair');
  });
  it('refuses condition and transfer dates before a recorded check-in', async () => {
    const a = await asset(); ok(await (await check(a)).record());
    expect(ok(await condition(a, day(-1)), 422).code).toBe('BAD_DATE');
    expect(ok(await move(a, 'transfer', day(-1)), 422).code).toBe('BAD_DATE');
    ok(await condition(a, today)); ok(await move(a, 'transfer', today));
  });
  it('treats movement and condition dates independently when location is unchanged', async () => {
    const a = await asset(); ok(await move(a, 'custody', today)); ok(await condition(a, day(-1)));
    const b = await asset(); ok(await condition(b, today)); ok(await move(b, 'custody', day(-1))); ok(await move(b, 'transfer', day(-1)));
  });
  it('refuses a transfer before a posted write-off but preserves its reversal', async () => {
    const a = await asset(); const d = await writeoff(a, day(-2)); ok(await step(d, 'submit')); ok(await step(d, 'approve', w.owner));
    expect(ok(await move(a, 'transfer', day(-3)), 422).code).toBe('BAD_DATE');
    ok(await move(a, 'transfer', day(-2))); ok(await step(d, 'cancel', w.owner));
    expect(await current(a)).toMatchObject({ qty: 3, projectId: w.otherProjectId });
  });
  it.each(['acquisition', 'current transfer'] as const)('refuses write-off creation before %s', async boundary => {
    const a = await asset(); if (boundary === 'current transfer') ok(await move(a, 'transfer', day(-2)));
    const date = boundary === 'acquisition' ? day(-11) : day(-3);
    expect(ok(await go(w.manager, 'POST', '/api/asset-writeoffs', writeoffBody(a, date, await current(a))), 422).code).toBe('BAD_DATE');
    expect((await current(a)).writeoffs).toEqual([]);
  });
  it.each(['submit', 'approve'] as const)('rechecks a legacy invalid write-off date at %s', async verb => {
    const a = await asset(); const d = await writeoff(a, day(-1)); if (verb === 'approve') ok(await step(d, 'submit'));
    await w.db.execute(sql`update asset_writeoffs set writeoff_date=${day(-11)} where id=${d.id}`);
    expect(ok(await step(d, verb, verb === 'approve' ? w.owner : w.manager), 422).code).toBe('BAD_DATE');
    expect(await current(a)).toMatchObject({ qty: 3, costPaise: 300 });
  });
  it('refuses recording a condition check-in against a legacy future condition without rewriting history', async () => {
    const a = await asset(); const { v, record } = await check(a, 'damaged');
    await w.db.insert(siteAssetEvents).values({ assetId: a.id, event: 'condition', date: day(1), toCondition: 'under_repair', createdBy: w.manager.id });
    await w.db.update(siteAssets).set({ condition: 'under_repair' }).where(eq(siteAssets.id, a.id));
    expect(ok(await record(), 422).code).toBe('BAD_DATE');
    const fresh = await current(a); expect(fresh).toMatchObject({ condition: 'under_repair', lastVerifiedOn: null }); expect(fresh.events[0].date).toBe(day(1));
    expect(fresh.verifications[0]).toMatchObject({ id: v.id, status: 'draft' });
  });
  it('refuses a legacy future acquisition during actual updates without changing that acquisition', async () => {
    const a = await asset(); const { record } = await check(a, 'damaged');
    await w.db.update(siteAssets).set({ acquiredOn: day(1) }).where(eq(siteAssets.id, a.id));
    expect(ok(await condition(a, today), 422).code).toBe('BAD_DATE'); expect(ok(await record(), 422).code).toBe('BAD_DATE');
    expect(await current(a)).toMatchObject({ acquiredOn: day(1), condition: 'active', lastVerifiedOn: null });
  });
  it.each(['custody', 'transfer'] as const)('revalidates an older %s after a competing movement commits', async kind => {
    const a = await asset(); const release = await auditGate(); const first = move(a, 'transfer', day(-1)); let second: ReturnType<typeof go> | undefined;
    try { await waits(1); second = move(a, kind, day(-2), w.projectId); await waits(2); } finally { await release(); }
    ok(await first); expect(ok(await second!, 422).code).toBe('BAD_DATE');
    expect(await current(a)).toMatchObject({ projectId: w.otherProjectId, custodianUserId: w.manager.id }); expect((await current(a)).events).toHaveLength(2);
  });
  it.each(['acquisition', 'future', 'current transfer'] as const)('allows correcting a current-site draft with a legacy date before %s', async problem => {
    const a = await asset(); if (problem === 'current transfer') ok(await move(a, 'transfer', day(-2)));
    const d = await writeoff(a, today);
    const invalid = problem === 'acquisition' ? day(-11) : problem === 'future' ? day(1) : day(-3);
    await w.db.execute(sql`update asset_writeoffs set writeoff_date=${invalid} where id=${d.id}`);
    const corrected = ok(await go(w.manager, 'PATCH', '/api/asset-writeoffs/' + d.id, { writeoffDate: today }));
    expect(corrected).toMatchObject({ id: d.id, status: 'draft', writeoffDate: today, attachments: [expect.any(Object)] });
    ok(await step(d, 'submit'));
  });
  it('keeps a transferred legacy draft immutable when an edit also corrects its date', async () => {
    const a = await asset(); const d = await writeoff(a, today); ok(await move(a, 'transfer', today));
    await w.db.execute(sql`update asset_writeoffs set writeoff_date=${day(-11)} where id=${d.id}`);
    expect(ok(await go(w.manager, 'PATCH', '/api/asset-writeoffs/' + d.id, { writeoffDate: today }), 409).code).toBe('ASSET_WRITEOFF_STALE');
    const unchanged = ok(await go(w.manager, 'GET', '/api/asset-writeoffs/' + d.id));
    expect(unchanged).toMatchObject({ writeoffDate: day(-11), status: 'draft', stale: true });
  });
  it('leaves legacy future movement evidence in place and refuses an earlier current movement', async () => {
    const a = await asset();
    await w.db.insert(siteAssetEvents).values({ assetId: a.id, event: 'custody', date: day(1), toCustodian: 'Synthetic future holder', createdBy: w.manager.id });
    expect(ok(await move(a, 'custody', today), 422).code).toBe('BAD_DATE');
    expect(ok(await move(a, 'transfer', today), 422).code).toBe('BAD_DATE');
    expect((await current(a)).events[0]).toMatchObject({ event: 'custody', date: day(1) });
  });

});
