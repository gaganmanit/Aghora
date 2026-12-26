import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { stockMovements } from '../db/schema/procurement.js';
import { billWorld, call, entryLines, upload, SAMPLE, type BillWorld, type Signed } from '../test/fixtures.js';
let w: BillWorld; let destination: Signed; let both: Signed; let itemId: string;
const date = todayIst();
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => {
  w = await billWorld(); destination = await w.newUser('9800000051', 'supervisor', [w.otherProjectId]); both = await w.newUser('9800000052', 'supervisor', [w.projectId, w.otherProjectId]);
  itemId = ok(await go(w.accountant, 'POST', '/api/items', { code: 'WO-SITE-MACHINE', name: 'Synthetic machinery batch', category: 'machinery', uom: 'nos', gstBps: 1800 }), 201).id;
  await w.db.insert(stockMovements).values({ projectId: w.projectId, itemId, date, type: 'GRN_IN', qty: '100', unitCostPaise: 100000, valuePaise: 10000000, sourceType: 'opening', createdBy: w.owner.id });
});
afterAll(async () => { await w?.ctx.close(); });
async function asset() { return ok(await go(w.manager, 'POST', '/api/assets', { source: 'site_stock', name: 'Synthetic machinery batch', category: 'machinery', itemId, qty: 4, acquiredOn: date, projectId: w.projectId, custodianType: 'user', custodianUserId: w.supervisor.id }), 201); }
const getAsset = async (a: { id: string }) => ok(await go(w.owner, 'GET', '/api/assets/' + a.id));
const transfer = async (a: { id: string }, projectId = w.otherProjectId) => ok(await go(w.manager, 'POST', '/api/assets/' + a.id + '/transfer', { toProjectId: projectId, date, custodianType: 'user', custodianUserId: w.manager.id }));
const body = (a: { id: string }) => ({ assetId: a.id, writeoffDate: date, qty: 1, reason: 'lost', note: 'Synthetic site loss', contractorId: w.contractorId });
async function draft(a: { id: string }, actor = w.supervisor, token = false) {
  const current = await getAsset(a);
  const d = ok(await go(actor, 'POST', '/api/asset-writeoffs', { ...body(a), ...(token ? { expectedProjectId: current.projectId, expectedTransferId: current.transferId } : {}) }), 201);
  const photo = ok(await upload(w.app, actor, { docType: 'asset_writeoff', docId: d.id }, { filename: 'synthetic.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  return { ...d, photoId: photo.id };
}
const action = (d: { id: string }, verb: string, actor: Signed) => go(actor, 'POST', '/api/asset-writeoffs/' + d.id + '/' + verb, ['cancel', 'reject'].includes(verb) ? { comment: 'Synthetic correction' } : {});
const getDoc = async (d: { id: string }, actor = w.owner) => ok(await go(actor, 'GET', '/api/asset-writeoffs/' + d.id));
async function noSideEffects(a: { id: string }, d: { id: string }, status: string) {
  expect(await getAsset(a)).toMatchObject({ qty: 4, costPaise: 400000 });
  expect(await getDoc(d)).toMatchObject({ status, journalEntryId: null, stale: true });
  const rows = await w.db.execute<{ journals: number; recoveries: number }>(sql`select (select count(*)::int from journal_entries where source_type='asset_writeoff' and source_id=${d.id}) as journals,(select count(*)::int from contractor_recoveries where source_id=${d.id}) as recoveries`);
  expect(rows.rows[0]).toEqual({ journals: 0, recoveries: 0 });
}
async function auditGate() {
  let ready!: () => void; let unlock!: () => void;
  const acquired = new Promise<void>(resolve => { ready = resolve; });
  const release = new Promise<void>(resolve => { unlock = resolve; });
  const holding = w.db.transaction(async tx => { await tx.execute(sql`lock table audit_log in share mode`); ready(); await release; });
  await acquired; return async () => { unlock(); await holding; };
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
describe('Asset write-off transfer binding', () => {
  it('refuses origin supervisor submission after transfer without consuming a write-off number', async () => {
    const a = await asset(); const d = await draft(a); await transfer(a);
    expect(ok(await action(d, 'submit', w.supervisor), 403).code).toBe('PROJECT_FORBIDDEN');
    expect((await getDoc(d)).docNo).toBeNull(); await noSideEffects(a, d, 'draft');
    const evidence = await getDoc(d, w.supervisor);
    expect(evidence).toMatchObject({ assetQty: null, stale: true, projectId: w.projectId, attachments: [expect.objectContaining({ id: d.photoId })] });
    expect(evidence.assetCostPaise).toBeUndefined();
    ok(await action(d, 'discard', w.supervisor));
  });
  it('refuses saving an origin draft after transfer and keeps its original evidence', async () => {
    const a = await asset(); const d = await draft(a); await transfer(a);
    expect(ok(await go(w.supervisor, 'PATCH', '/api/asset-writeoffs/' + d.id, { note: 'Synthetic stale edit' }), 403).code).toBe('PROJECT_FORBIDDEN');
    expect(await getDoc(d)).toMatchObject({ note: 'Synthetic site loss', qty: 1, projectId: w.projectId });
    await noSideEffects(a, d, 'draft');
  });
  it('refuses stale submit/save for a maker who can access both sites', async () => {
    const a = await asset(); const d = await draft(a, both); await transfer(a);
    expect(ok(await action(d, 'submit', both), 409).code).toBe('ASSET_WRITEOFF_STALE');
    expect(ok(await go(both, 'PATCH', '/api/asset-writeoffs/' + d.id, { qty: 2 }), 409).code).toBe('ASSET_WRITEOFF_STALE');
    await noSideEffects(a, d, 'draft');
  });
  it('refuses approving a submitted origin write-off after transfer and allows rejection', async () => {
    const a = await asset(); const d = await draft(a); ok(await action(d, 'submit', w.supervisor)); await transfer(a);
    expect(ok(await action(d, 'approve', w.owner), 409).code).toBe('ASSET_WRITEOFF_STALE');
    await noSideEffects(a, d, 'submitted');
    expect(ok(await action(d, 'reject', w.owner)).status).toBe('draft');
    ok(await action(d, 'discard', w.supervisor));
  });
  it('refuses away-and-back draft submission and approval', async () => {
    const a = await asset(); const d = await draft(a); const s = await draft(a); ok(await action(s, 'submit', w.supervisor));
    await transfer(a); await transfer(a, w.projectId);
    expect(ok(await action(d, 'submit', w.supervisor), 409).code).toBe('ASSET_WRITEOFF_STALE');
    expect(ok(await action(s, 'approve', w.owner), 409).code).toBe('ASSET_WRITEOFF_STALE');
    await noSideEffects(a, d, 'draft'); await noSideEffects(a, s, 'submitted');
  });
  it.each(['destination', 'away-and-back', 'legacy-history'] as const)('refuses tokenless creation after %s transfer', async scenario => {
    const a = await asset(); await transfer(a); if (scenario !== 'destination') await transfer(a, w.projectId);
    if (scenario === 'legacy-history') await w.db.execute(sql`update site_assets set transfer_revision=null where id=${a.id}`);
    expect(ok(await go(both, 'POST', '/api/asset-writeoffs', body(a)), 409).code).toBe('ASSET_WRITEOFF_STALE');
    expect((await getAsset(a)).writeoffs).toEqual([]);
  });
  it('refuses stale expected project or transfer token before creation', async () => {
    const a = await asset(); await transfer(a); await transfer(a, w.projectId);
    expect(ok(await go(w.supervisor, 'POST', '/api/asset-writeoffs', { ...body(a), expectedProjectId: w.projectId, expectedTransferId: a.transferId }), 409).code).toBe('ASSET_WRITEOFF_STALE');
    const current = await getAsset(a);
    expect(ok(await go(w.supervisor, 'POST', '/api/asset-writeoffs', { ...body(a), expectedProjectId: w.otherProjectId, expectedTransferId: current.transferId }), 409).code).toBe('ASSET_WRITEOFF_STALE');
    expect((await getAsset(a)).writeoffs).toEqual([]);
  });
  it('creates and posts a fresh destination write-off against destination ledger and recovery', async () => {
    const a = await asset(); await transfer(a); const d = await draft(a, destination, true);
    expect(d).toMatchObject({ projectId: w.otherProjectId, stale: false });
    ok(await action(d, 'submit', destination)); const posted = ok(await action(d, 'approve', w.owner));
    expect(posted).toMatchObject({ status: 'posted', stale: false });
    expect(await getAsset(a)).toMatchObject({ projectId: w.otherProjectId, qty: 3, costPaise: 300000 });
    expect((await entryLines(w.db, posted.journalEntryId)).every(l => l.projectId === w.otherProjectId)).toBe(true);
    const recovery = await w.db.execute(sql`select project_id,status from contractor_recoveries where source_id=${d.id}`);
    expect(recovery.rows).toEqual([{ project_id: w.otherProjectId, status: 'open' }]);
  });
  it('allows safe legacy drafts without transfers and refuses unknown legacy drafts after movement', async () => {
    const a = await asset(); const safe = await draft(a); await w.db.execute(sql`update asset_writeoffs set transfer_revision=null where id=${safe.id}`);
    expect((await getDoc(safe)).stale).toBe(false); ok(await action(safe, 'submit', w.supervisor)); ok(await action(safe, 'approve', w.owner));
    const b = await asset(); const stale = await draft(b); await transfer(b); await transfer(b, w.projectId);
    await w.db.execute(sql`update site_assets set transfer_revision=null where id=${b.id}`); await w.db.execute(sql`update asset_writeoffs set transfer_revision=null where id=${stale.id}`);
    expect(ok(await action(stale, 'submit', w.supervisor), 409).code).toBe('ASSET_WRITEOFF_STALE'); await noSideEffects(b, stale, 'draft');
  });
  it('keeps valid posted origin documents reversible after transfer', async () => {
    const a = await asset(); const d = await draft(a); ok(await action(d, 'submit', w.supervisor)); const posted = ok(await action(d, 'approve', w.owner)); await transfer(a);
    expect(await getDoc(d, w.supervisor)).toMatchObject({ status: 'posted', stale: false, assetQty: null });
    expect(ok(await action(d, 'cancel', w.owner)).status).toBe('cancelled');
    expect(await getAsset(a)).toMatchObject({ projectId: w.otherProjectId, qty: 4, costPaise: 400000 });
    const reversal = await w.db.execute<{ id: string }>(sql`select id from journal_entries where reversal_of=${posted.journalEntryId}`);
    expect(reversal.rows).toHaveLength(1); expect((await entryLines(w.db, reversal.rows[0]!.id)).every(l => l.projectId === w.projectId)).toBe(true);
    const recovery = await w.db.execute(sql`select project_id,status from contractor_recoveries where source_id=${d.id}`); expect(recovery.rows).toEqual([{ project_id: w.projectId, status: 'waived' }]);
    expect((await action(d, 'cancel', w.owner)).statusCode).toBe(409);
  });
  it('checks original permission as well as current permission before saving', async () => {
    const a = await asset(); const maker = await w.newUser('9800000053', 'supervisor', [w.projectId, w.otherProjectId]); const d = await draft(a, maker); await transfer(a);
    ok(await call(w.app, w.owner, 'PUT', '/api/users/' + maker.id + '/projects', { projectIds: [w.otherProjectId] }));
    expect(ok(await go(maker, 'PATCH', '/api/asset-writeoffs/' + d.id, { note: 'Synthetic stale edit' }), 403).code).toBe('PROJECT_FORBIDDEN');
    await noSideEffects(a, d, 'draft');
  });
  it('checks current permission before stale tokenless creation', async () => {
    const a = await asset(); await transfer(a);
    expect(ok(await go(w.supervisor, 'POST', '/api/asset-writeoffs', body(a)), 403).code).toBe('PROJECT_FORBIDDEN');
    expect((await getAsset(a)).writeoffs).toEqual([]);
  });
  it.each(['create', 'save', 'submit', 'approve'] as const)('revalidates %s after waiting for a competing transfer', async operation => {
    const a = await asset(); const d = operation === 'create' ? null : await draft(a, both);
    if (operation === 'approve') ok(await action(d!, 'submit', both));
    const release = await auditGate(); const moving = transfer(a);
    let pending: ReturnType<typeof go> | undefined;
    try {
      await waitForLocks(1);
      if (operation === 'create') pending = go(both, 'POST', '/api/asset-writeoffs', { ...body(a), expectedProjectId: w.projectId, expectedTransferId: a.transferId });
      else if (operation === 'save') pending = go(both, 'PATCH', '/api/asset-writeoffs/' + d!.id, { note: 'Synthetic waiting save' });
      else pending = action(d!, operation, operation === 'approve' ? w.owner : both);
      await waitForLocks(2);
    } finally { await release(); }
    await moving;
    expect(ok(await pending!, 409).code).toBe('ASSET_WRITEOFF_STALE');
    if (d) await noSideEffects(a, d, operation === 'approve' ? 'submitted' : 'draft');
    else expect((await getAsset(a)).writeoffs).toEqual([]);
  });
  it('commits a valid approval before a waiting transfer and moves only remaining pieces', async () => {
    const a = await asset(); const d = await draft(a); ok(await action(d, 'submit', w.supervisor));
    const release = await auditGate(); const approving = action(d, 'approve', w.owner);
    let moving: ReturnType<typeof transfer> | undefined;
    try { await waitForLocks(1); moving = transfer(a); await waitForLocks(2); } finally { await release(); }
    const posted = ok(await approving); expect(posted).toMatchObject({ status: 'posted', stale: false, projectId: w.projectId }); await moving;
    expect(await getAsset(a)).toMatchObject({ projectId: w.otherProjectId, qty: 3, costPaise: 300000 });
    expect((await entryLines(w.db, posted.journalEntryId)).every(l => l.projectId === w.projectId)).toBe(true);
  });
  it('does not disclose destination quantity when GET waits behind a transfer', async () => {
    const a = await asset(); const d = await draft(a);
    const release = await auditGate(); const moving = transfer(a);
    let reading: ReturnType<typeof go> | undefined;
    try { await waitForLocks(1); reading = go(w.supervisor, 'GET', '/api/asset-writeoffs/' + d.id); await waitForLocks(2); } finally { await release(); }
    await moving;
    expect(ok(await reading!)).toMatchObject({ assetQty: null, stale: true, projectId: w.projectId });
  });

});
