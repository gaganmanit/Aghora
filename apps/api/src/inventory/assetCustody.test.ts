import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { assetVerifications, siteAssets } from '../db/schema/inventory.js';
import { billWorld, call, upload, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let destination: Signed;
let both: Signed;
const today = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, actor, method, path, body);
const get = async (id: string, actor = w.owner) => ok(await go(actor, 'GET', '/api/assets/' + id));
const create = async () => ok(await go(w.manager, 'POST', '/api/assets', { source: 'direct', name: 'Synthetic site tool', category: 'tool', qty: 2, costPaise: 100, acquiredOn: today, projectId: w.projectId, custodianType: 'user', custodianUserId: w.supervisor.id }), 201);
const transfer = async (id: string, projectId = w.otherProjectId) => ok(await go(w.manager, 'POST', '/api/assets/' + id + '/transfer', { date: today, toProjectId: projectId, custodianType: 'user', custodianUserId: w.manager.id }));
async function draft(id: string, actor = w.supervisor) {
  const current = await get(id, actor);
  const d = ok(await go(actor, 'POST', '/api/assets/' + id + '/verifications', { foundQty: 2, condition: 'damaged', note: 'Synthetic original-site observation', expectedProjectId: current.projectId, expectedTransferId: current.transferId }), 201);
  const photo = ok(await upload(w.app, actor, { docType: 'asset_verification', docId: d.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  return { ...d, photoId: photo.id };
}
const record = (d: { id: string }, actor = w.supervisor) => go(actor, 'POST', '/api/asset-verifications/' + d.id + '/record', {});
beforeAll(async () => {
  w = await billWorld();
  destination = await w.newUser('9800000041', 'supervisor', [w.otherProjectId]);
  both = await w.newUser('9800000042', 'supervisor', [w.projectId, w.otherProjectId]);
});
afterAll(async () => { await w?.ctx.close(); });

async function auditGate() {
  let ready!: () => void; let unlock!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; });
  const release = new Promise<void>(resolve => { unlock = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await acquired;
  return async () => { unlock(); await holding; };
}
async function waitForLocks(count: number) {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const r = await w.db.execute<{ count: number }>(sql`select count(*)::int as count from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`);
    if (r.rows[0]!.count >= count) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Competing operations did not reach the fixture lock gate');
}
describe('Asset check-in site binding', () => {
  it('refuses recording by the original-site supervisor after transfer', async () => {
    const a = await create(); const d = await draft(a.id);
    await transfer(a.id);
    expect(ok(await record(d), 403).code).toBe('PROJECT_FORBIDDEN');
    const current = await get(a.id);
    expect(current).toMatchObject({ projectId: w.otherProjectId, condition: 'active', lastVerifiedOn: null });
    expect(current.verifications).toEqual([expect.objectContaining({ id: d.id, status: 'draft', stale: true })]);
  });
  it('refuses stale evidence even when the maker is assigned to both sites', async () => {
    const a = await create(); const d = await draft(a.id, both);
    await transfer(a.id);
    expect(ok(await record(d, both), 409).code).toBe('ASSET_CHECK_IN_STALE');
    expect((await get(a.id)).condition).toBe('active');
  });
  it('refuses away-and-back drafts even when the project matches again', async () => {
    const a = await create(); const d = await draft(a.id);
    const moved = await transfer(a.id); const returned = await transfer(a.id, w.projectId);
    expect(returned.transferId).not.toBe(moved.transferId);
    expect(ok(await record(d), 409).code).toBe('ASSET_CHECK_IN_STALE');
    expect((await get(a.id)).verifications[0]).toMatchObject({ id: d.id, status: 'draft', stale: true });
    ok(await go(w.supervisor, 'POST', '/api/asset-verifications/' + d.id + '/discard', {}));
  });
  it('checks expected site and transfer token before creating a new draft', async () => {
    const a = await create(); expect(a.transferId).toBe(a.id);
    await transfer(a.id); await transfer(a.id, w.projectId);
    const request = { foundQty: 2, condition: 'active', expectedProjectId: a.projectId, expectedTransferId: a.transferId };
    expect(ok(await go(w.supervisor, 'POST', '/api/assets/' + a.id + '/verifications', request), 409).code).toBe('ASSET_CHECK_IN_STALE');
    const current = await get(a.id);
    expect(current.verifications).toEqual([]);
    expect(ok(await go(w.supervisor, 'POST', '/api/assets/' + a.id + '/verifications', { ...request, expectedTransferId: current.transferId }), 201)).toMatchObject({ projectId: w.projectId });
  });
  it('scopes check-in metadata and photos by original project', async () => {
    const a = await create(); const old = await draft(a.id);
    ok(await record(old));
    await transfer(a.id);
    const newSite = await get(a.id, destination);
    expect(newSite.verifications).toEqual([]);
    expect(newSite.events.some((e: any) => e.event === 'verify')).toBe(false);
    expect((await go(destination, 'GET', '/api/files/' + old.photoId)).statusCode).toBe(403);
    expect((await get(a.id)).verifications[0]).toMatchObject({ id: old.id, status: 'posted' });
    const current = await draft(a.id, destination);
    expect((await get(a.id, destination)).verifications.map((v: any) => v.id)).toEqual([current.id]);
  });
  it('records a legacy draft safely at a site with no transfer history', async () => {
    const a = await create(); const d = await draft(a.id);
    await w.db.execute(sql`update asset_verifications set transfer_revision=null where id=${d.id}`);
    expect((await get(a.id)).verifications[0].stale).toBe(false);
    expect(ok(await record(d)).condition).toBe('damaged');
  });
  it('keeps legacy evidence stale after any transfer even if legacy asset revision is null', async () => {
    const a = await create(); const d = await draft(a.id);
    await transfer(a.id); await transfer(a.id, w.projectId);
    await w.db.execute(sql`update site_assets set transfer_revision=null where id=${a.id}`);
    await w.db.execute(sql`update asset_verifications set transfer_revision=null where id=${d.id}`);
    expect(ok(await record(d), 409).code).toBe('ASSET_CHECK_IN_STALE');
    expect((await get(a.id)).verifications[0]).toMatchObject({ status: 'draft', stale: true });
  });
  it('rechecks found quantity after the register has changed', async () => {
    const a = await create(); const d = await draft(a.id);
    // Model the committed register state after an independently approved partial write-off.
    await w.db.update(siteAssets).set({ qty: 1 }).where(eq(siteAssets.id, a.id));
    expect(ok(await record(d), 422).code).toBe('QTY_TOO_HIGH');
    expect((await get(a.id)).verifications[0].status).toBe('draft');
  });
  it('preserves a current-site check-in and its photo across unrelated asset edits', async () => {
    const a = await create(); const d = await draft(a.id);
    await w.db.update(siteAssets).set({ notes: 'Synthetic office note' }).where(eq(siteAssets.id, a.id));
    expect((await get(a.id)).verifications[0]).toMatchObject({ stale: false, attachments: [expect.objectContaining({ id: d.photoId })] });
    expect(ok(await record(d)).condition).toBe('damaged');
  });
  it('checks original-site permission as well as current-site permission', async () => {
    const a = await create(); const maker = await w.newUser('9800000043', 'supervisor', [w.projectId, w.otherProjectId]);
    const d = await draft(a.id, maker); await transfer(a.id);
    const changed = await call(w.app, w.owner, 'PUT', '/api/users/' + maker.id + '/projects', { projectIds: [w.otherProjectId] });
    ok(changed);
    expect(ok(await record(d, maker), 403).code).toBe('PROJECT_FORBIDDEN');
    expect((await get(a.id)).condition).toBe('active');
  });
  it('refuses the wrong expected project even when the current transfer token matches', async () => {
    const a = await create();
    expect(ok(await go(w.supervisor, 'POST', '/api/assets/' + a.id + '/verifications', { foundQty: 2, condition: 'active', expectedProjectId: w.otherProjectId, expectedTransferId: a.transferId }), 409).code).toBe('ASSET_CHECK_IN_STALE');
    expect((await get(a.id)).verifications).toEqual([]);
  });
  it('rechecks both sites after a concurrent transfer wins the asset lock', async () => {
    const a = await create();
    const d = await draft(a.id, both);
    const release = await auditGate();
    const moving = transfer(a.id);
    let posting: ReturnType<typeof record> | undefined;
    try {
      await waitForLocks(1);
      posting = record(d, both);
      await waitForLocks(2);
    } finally { await release(); }
    await moving;
    expect(ok(await posting!, 409).code).toBe('ASSET_CHECK_IN_STALE');
    const after = await get(a.id);
    expect(after).toMatchObject({ condition: 'active', projectId: w.otherProjectId, lastVerifiedOn: null });
    expect(after.verifications).toMatchObject([{ id: d.id, status: 'draft', stale: true, attachments: [{ id: d.photoId }] }]);
    expect(after.events.some((event: { event: string }) => event.event === 'verify')).toBe(false);
  });

  it('keeps the original inspection and its photo on the first site if recording wins the lock', async () => {
    const a = await create();
    const d = await draft(a.id);
    const release = await auditGate();
    const posting = record(d);
    let moving: ReturnType<typeof transfer> | undefined;
    try {
      await waitForLocks(1);
      moving = transfer(a.id);
      await waitForLocks(2);
    } finally { await release(); }
    expect(ok(await posting)).toMatchObject({ projectId: w.projectId, condition: 'damaged', lastVerifiedOn: today });
    await moving;
    expect((await get(a.id)).verifications).toMatchObject([
      { id: d.id, projectId: w.projectId, status: 'posted', attachments: [{ id: d.photoId }] },
    ]);
    expect((await get(a.id, destination)).verifications).toEqual([]);
  });

  it('holds GET authorization through a competing transfer commit', async () => {
    const a = await create(); await draft(a.id);
    const release = await auditGate();
    const moving = transfer(a.id);
    let reading: ReturnType<typeof go> | undefined;
    try {
      await waitForLocks(1);
      reading = go(w.supervisor, 'GET', '/api/assets/' + a.id);
      await waitForLocks(2);
    } finally { await release(); }
    await moving;
    expect(ok(await reading!, 403).code).toBe('PROJECT_FORBIDDEN');
  });
  it('returns a site-scoped mutation snapshot before a waiting transfer', async () => {
    const a = await create(); await draft(a.id);
    const release = await auditGate();
    const changing = go(w.supervisor, 'POST', '/api/assets/' + a.id + '/condition', { date: today, condition: 'under_repair', note: 'Synthetic site repair' });
    let moving: ReturnType<typeof transfer> | undefined;
    try {
      await waitForLocks(1);
      moving = transfer(a.id);
      await waitForLocks(2);
    } finally { await release(); }
    expect(ok(await changing)).toMatchObject({ projectId: w.projectId, condition: 'under_repair' });
    expect(await moving!).toMatchObject({ projectId: w.otherProjectId });
    expect((await get(a.id, destination)).verifications).toEqual([]);
  });

  it.each(['destination', 'away-and-back', 'legacy-history'] as const)('requires a current transfer token for an old tokenless form after %s transfer', async scenario => {
    const a = await create();
    await transfer(a.id);
    if (scenario !== 'destination') await transfer(a.id, w.projectId);
    if (scenario === 'legacy-history') await w.db.execute(sql`update site_assets set transfer_revision=null where id=${a.id}`);
    const refused = ok(await go(both, 'POST', '/api/assets/' + a.id + '/verifications', { foundQty: 2, condition: 'damaged', note: 'Synthetic old tokenless form' }), 409);
    expect(refused.code).toBe('ASSET_CHECK_IN_STALE');
    expect(refused.message).toMatch(/start a new check-in at the site where it is now/i);
    expect((await get(a.id)).verifications).toEqual([]);
    const current = await draft(a.id, both);
    expect(current.projectId).toBe(scenario === 'destination' ? w.otherProjectId : w.projectId);
  });
  it('keeps tokenless legacy creation working before any transfer', async () => {
    const a = await create();
    const created = ok(await go(w.supervisor, 'POST', '/api/assets/' + a.id + '/verifications', { foundQty: 2, condition: 'active' }), 201);
    expect(created.projectId).toBe(w.projectId);
  });
  it('checks current-site authorization before tokenless stale form validation', async () => {
    const a = await create(); await transfer(a.id);
    expect(ok(await go(w.supervisor, 'POST', '/api/assets/' + a.id + '/verifications', { foundQty: 2, condition: 'active' }), 403).code).toBe('PROJECT_FORBIDDEN');
    expect((await get(a.id)).verifications).toEqual([]);
  });

});
