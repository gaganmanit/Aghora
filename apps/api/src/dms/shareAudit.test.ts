import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 4.6 (research D2): a drawing shared with a contractor on WhatsApp leaves an audit row.
let w: VoucherWorld;
let otherSupervisor: Signed;
let drawing: string;
let office: string;
let contractorId: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
function send(user: Signed, url: string, fields: Record<string, string>) {
  const body = multipart(fields, { filename: 'plan.pdf', content: SAMPLE.pdf });
  return w.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const create = async (title: string, projectId: string) => (await ok(await send(w.manager, '/api/dms/documents', { meta: JSON.stringify({ title, category: 'project', projectId, folder: 'Drawings' }) }), 201)).id as string;
const sharesOf = (docId: string) => w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'dms_documents'), eq(auditLog.entityId, docId), eq(auditLog.action, 'share')));

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-8', name: 'Fictional other site', type: 'turnkey', siteAddress: 'Sehore', stateCode: '23' }).returning({ id: projects.id });
  const [c] = await w.db.insert(parties).values({ type: 'contractor', name: 'Ram Civil Works' }).returning({ id: parties.id });
  contractorId = c!.id;
  otherSupervisor = await w.newUser('9800000051', 'supervisor', [p!.id]);
  drawing = await create('Ground floor plan', w.projectId);
  office = await create('Soil report', w.projectId);
  await ok(await go(w.manager, 'PATCH', `/api/dms/documents/${drawing}`, { sendToSite: true }));
  await ok(await send(w.manager, `/api/dms/documents/${drawing}/versions`, { note: 'Column C4 moved' }), 201);
  await ok(await send(w.manager, `/api/dms/documents/${drawing}/versions`, { note: 'Stair moved' }), 201);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('sharing a version on WhatsApp', () => {
  it('audit names the version and contractor', async () => {
    const res = await ok(await go(w.supervisor, 'POST', `/api/dms/documents/${drawing}/versions/3/shared`, { contractorId: contractorId }), 201);
    expect(res).toEqual({ ok: true });
    await ok(await go(w.manager, 'POST', `/api/dms/documents/${drawing}/versions/2/shared`, {}), 201);
    const rows = await sharesOf(drawing);
    expect(rows).toHaveLength(2);
    const bySupervisor = rows.find((r) => r.actorId === w.supervisor.id)!;
    expect(bySupervisor.after).toEqual({ version: 3, contractorId: contractorId, contractorName: 'Ram Civil Works' });
    const byManager = rows.find((r) => r.actorId === w.manager.id)!;
    expect(byManager.after).toEqual({ version: 2, contractorId: null, contractorName: null });
  });

  it('a supervisor shares only a document sent to their own site', async () => {
    expect((await go(otherSupervisor, 'POST', `/api/dms/documents/${drawing}/versions/3/shared`, {})).statusCode).toBe(404);
    await ok(await go(w.manager, 'PATCH', `/api/dms/documents/${office}`, { allowedRoles: ['manager', 'supervisor'] }));
    const res = await go(w.supervisor, 'POST', `/api/dms/documents/${office}/versions/1/shared`, {});
    expect(res.statusCode).toBe(403);
    expect(await sharesOf(office)).toHaveLength(0);
  });

  it('a missing version or a non-contractor is refused', async () => {
    expect((await go(w.manager, 'POST', `/api/dms/documents/${drawing}/versions/9/shared`, {})).statusCode).toBe(404);
    const res = await go(w.manager, 'POST', `/api/dms/documents/${drawing}/versions/3/shared`, { contractorId: w.vendorId });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('NOT_A_CONTRACTOR');
  });
});
