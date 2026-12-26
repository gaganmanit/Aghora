import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { parties } from '../db/schema/masters.js';
import { vendorVerifications } from '../db/schema/procurement.js';
import { call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

let w: VoucherWorld;
const bank = { accountNo: 'FICTIONAL-0001', ifsc: 'HDFC0001234', accountName: 'Fictional supplier', bankName: 'Fictional bank' };
const read = (response: { statusCode: number; body: string; json(): any }, status = 200) => { expect(response.statusCode, response.body).toBe(status); return response.json(); };
const go = (actor: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, actor, method, path, body);
beforeAll(async () => { w = await voucherWorld(); });
afterAll(async () => { await w?.ctx.close(); });
async function vendor() {
  const v = read(await go(w.owner, 'POST', '/api/parties', { type: 'vendor', name: 'Fictional supplier', stateCode: '23', bank, confirmDuplicate: true }), 201);
  return profile(v.id);
}
const profile = (id: string) => go(w.owner, 'GET', '/api/vendors/' + id).then(response => read(response));
async function visit(id: string, outcome: 'verified' | 'rejected' = 'verified', revision?: string) {
  const v = read(await go(w.manager, 'POST', '/api/vendors/' + id + '/verifications', {
    outcome, note: 'Fictional physical visit', lat: 23.25, lng: 77.41,
    ...(revision ? { expectedVerificationRevision: revision } : {}),
  }), 201);
  if (outcome === 'verified') read(await upload(w.app, w.manager, { docType: 'vendor_verification', docId: v.id }, { filename: 'yard.jpg', content: SAMPLE.jpeg }), 201);
  return v;
}
const record = (id: string) => go(w.manager, 'POST', '/api/vendor-verifications/' + id + '/record');
const edit = (id: string, patch: unknown) => go(w.owner, 'PATCH', '/api/parties/' + id, patch).then(response => read(response));
const stale = async (response: Awaited<ReturnType<typeof go>>) => { const error = read(response, 409); expect(error.code).toBe('VENDOR_VERIFICATION_STALE'); return error; };

describe('Vendor verification follows the reviewed identity', () => {
  it('exposes an opaque effective revision and captures it for a new visit', async () => {
    const v = await vendor();
    expect(v.verificationRevision).toMatch(/^[0-9a-f-]{36}$/i);
    const draft = await visit(v.id, 'verified', v.verificationRevision);
    expect(draft.verificationRevision).toBe(v.verificationRevision);
    const recorded = read(await record(draft.id));
    expect(recorded.verificationRevision).not.toBe(v.verificationRevision);
    expect(recorded).toMatchObject({ verificationStatus: 'verified', verificationId: draft.id });
    expect(recorded.verifications[0]).toMatchObject({ id: draft.id, verificationRevision: draft.verificationRevision, status: 'posted' });
  });
  it.each((['bank', 'gstin'] as const).flatMap(field => (['verified', 'rejected'] as const).map(outcome => [field, outcome] as const)))('rejects a saved visit after a meaningful %s edit before recording %s', async (field, outcome) => {
    const v = await vendor();
    const draft = await visit(v.id, outcome);
    await edit(v.id, field === 'bank' ? { bank: { ...bank, accountNo: 'FICTIONAL-0002' } } : { gstin: '23ABCDE1234F1Z5' });
    await stale(await record(draft.id));
    const fresh = await profile(v.id);
    expect(fresh).toMatchObject({ verificationStatus: 'unverified', verificationId: null });
    expect(fresh.verificationRevision).not.toBe(v.verificationRevision);
    expect(fresh.verifications.find((row: { id: string }) => row.id === draft.id).status).toBe('draft');
  });
  it('refuses creation from an older profile and allows a fresh reviewed visit', async () => {
    const v = await vendor();
    await edit(v.id, { bank: { ...bank, accountNo: 'FICTIONAL-0003' } });
    await stale(await go(w.manager, 'POST', '/api/vendors/' + v.id + '/verifications', { outcome: 'rejected', note: 'Fictional failed visit', expectedVerificationRevision: v.verificationRevision }));
    const current = await profile(v.id);
    const fresh = await visit(v.id, 'verified', current.verificationRevision.toUpperCase());
    expect(read(await record(fresh.id)).verificationStatus).toBe('verified');
  });
  it.each(['verified', 'rejected'] as const)('a newer recorded %s decision blocks either older visit outcome', async outcome => {
    const v = await vendor();
    const older = await visit(v.id, outcome === 'verified' ? 'rejected' : 'verified');
    const newer = await visit(v.id, outcome);
    const decided = read(await record(newer.id));
    await stale(await record(older.id));
    expect(await profile(v.id)).toMatchObject({ verificationId: newer.id, verificationStatus: outcome, verificationRevision: decided.verificationRevision });
  });
  it('preserves verification and outstanding visits through unrelated edits and reordered bank keys', async () => {
    const v = await vendor();
    const first = await visit(v.id);
    const verified = read(await record(first.id));
    const draft = await visit(v.id, 'rejected', verified.verificationRevision);
    await edit(v.id, { phone: '9899000021', tradeName: 'Fictional yard', creditDays: 30, bank: { bankName: bank.bankName, ifsc: bank.ifsc, accountNo: bank.accountNo, accountName: bank.accountName } });
    expect(await profile(v.id)).toMatchObject({ verificationStatus: 'verified', verificationRevision: verified.verificationRevision, verificationId: first.id });
    expect(read(await record(draft.id)).verificationStatus).toBe('rejected');
  });
  it('resets a verified identity but retains its historic posted evidence and number of visits', async () => {
    const v = await vendor();
    const first = await visit(v.id);
    const verified = read(await record(first.id));
    await edit(v.id, { bank: null });
    const changed = await profile(v.id);
    expect(changed).toMatchObject({ verificationStatus: 'unverified', verificationId: null });
    expect(changed.verificationRevision).not.toBe(verified.verificationRevision);
    expect(changed.verifications).toHaveLength(1);
    expect(changed.verifications[0]).toMatchObject({ id: first.id, status: 'posted' });
    expect(read(await record(first.id), 409).code).toBe('INVALID_TRANSITION');
  });
  it('leaves unknown legacy draft visits unrecorded and keeps legacy posted visits visible', async () => {
    const v = await vendor();
    await w.db.execute(sql`update parties set verification_revision=null where id=${v.id}`);
    expect((await profile(v.id)).verificationRevision).toBe(v.id);
    const draft = await visit(v.id, 'rejected');
    await w.db.execute(sql`update vendor_verifications set verification_revision=null where id=${draft.id}`);
    await stale(await record(draft.id));
    await w.db.update(vendorVerifications).set({ status: 'posted', recordedAt: new Date() }).where(eq(vendorVerifications.id, draft.id));
    expect((await profile(v.id)).verifications[0]).toMatchObject({ id: draft.id, status: 'posted', verificationRevision: null });
  });
  it.each(['create', 'record'] as const)('waits for an in-flight identity edit before a stale %s request', async operation => {
    const v = await vendor();
    const draft = operation === 'record' ? await visit(v.id) : null;
    let locked!: () => void;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const untilRelease = new Promise<void>(resolve => { release = resolve; });
    const editing = w.db.transaction(async tx => {
      await tx.update(parties).set({ bank: { ...bank, accountNo: 'FICTIONAL-CONCURRENT' }, verificationRevision: randomUUID() }).where(eq(parties.id, v.id));
      locked();
      await untilRelease;
    });
    await ready;
    const requesting = Promise.resolve(operation === 'record' ? record(draft!.id) : go(w.manager, 'POST', '/api/vendors/' + v.id + '/verifications', {
      outcome: 'rejected', note: 'Fictional outdated visit', expectedVerificationRevision: v.verificationRevision,
    }));
    let settled = false;
    void requesting.then(() => { settled = true; });
    try {
      const deadline = Date.now() + 2000;
      let waiting = false;
      while (Date.now() < deadline && !settled) {
        const rows = await w.db.execute<{ waiting: boolean }>(sql`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as waiting`);
        if (rows.rows[0]!.waiting) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'The visit waits for the vendor identity edit').toBe(true);
    } finally { release(); await editing; }
    await stale(await requesting);
    const current = await profile(v.id);
    expect(current).toMatchObject({ verificationStatus: 'unverified', verificationId: null });
    expect(current.verifications).toHaveLength(draft ? 1 : 0);
  });
  it('rotates a rejected vendor identity and rejects malformed or client-assigned revisions', async () => {
    const v = await vendor();
    const rejected = await visit(v.id, 'rejected');
    const decided = read(await record(rejected.id));
    const changed = await edit(v.id, { bank: { ...bank, accountNo: 'FICTIONAL-REJECTED-CHANGE' } });
    expect(changed).toMatchObject({ verificationStatus: 'rejected', verificationId: rejected.id });
    expect(changed.verificationRevision).not.toBe(decided.verificationRevision);
    expect(read(await go(w.manager, 'POST', '/api/vendors/' + v.id + '/verifications', { outcome: 'rejected', note: 'Fictional visit', expectedVerificationRevision: 'not-a-uuid' }), 400).code).toBe('VALIDATION');
    expect(read(await go(w.owner, 'PATCH', '/api/parties/' + v.id, { verificationRevision: randomUUID() }), 400).code).toBe('VALIDATION');
    expect((await profile(v.id)).verificationRevision).toBe(changed.verificationRevision);
  });
  it('permits only one recorded decision when two visits compete', async () => {
    const v = await vendor();
    const first = await visit(v.id);
    const second = await visit(v.id, 'rejected');
    const results = await Promise.all([record(first.id), record(second.id)]);
    expect(results.map(row => row.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(row => row.statusCode === 409)!.json().code).toBe('VENDOR_VERIFICATION_STALE');
    const current = await profile(v.id);
    expect(current.verifications.filter((row: { status: string }) => row.status === 'posted')).toHaveLength(1);
  });
});
