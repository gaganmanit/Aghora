import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { todayIst } from '../approvals/workflow.js';
import { notifications } from '../db/schema/alerts.js';
import { auditLog } from '../db/schema/documents.js';
import { projects } from '../db/schema/masters.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { sendExpiryAlerts } from './routes.js';

let w: VoucherWorld;
let otherProject: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => call(w.app, user, method, url, payload);
const ok = async (res: Awaited<ReturnType<typeof go>>, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const plusDays = (n: number) => new Date(Date.parse(`${todayIst()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function send(app: FastifyInstance, user: Signed, url: string, fields: Record<string, string>, file?: { filename: string; content: Buffer }) {
  const body = multipart(fields, file);
  return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const create = (user: Signed, meta: Record<string, unknown>, file: { filename: string; content: Buffer } | null = { filename: 'kyc.pdf', content: SAMPLE.pdf }) =>
  send(w.app, user, '/api/dms/documents', { meta: JSON.stringify(meta) }, file ?? undefined);

let kyc: string;
let photo: string;

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-9', name: 'Gupta Bungalow', type: 'turnkey', siteAddress: 'Sehore', stateCode: '23' }).returning({ id: projects.id });
  otherProject = p!.id;
});

afterAll(async () => {
  await w.ctx.close();
});

describe('documents: upload, folders and versions', () => {
  it('files a vendor document with tags and expiry, version 1, audited', async () => {
    const doc = await ok(
      await create(w.accountant, { title: 'Shree Cement GST certificate', category: 'vendor', partyId: w.vendorId, folder: 'KYC & GST', tags: ['gst', 'kyc', 'gst'], expiryDate: '2027-03-31' }),
      201,
    );
    expect(doc).toMatchObject({ category: 'vendor', partyId: w.vendorId, folder: 'KYC & GST', tags: ['gst', 'kyc'], currentVersion: 1, allowedRoles: [] });
    kyc = doc.id;
    const detail = await ok(await go(w.manager, 'GET', `/api/dms/documents/${kyc}`));
    expect(detail).toMatchObject({ partyName: 'Shree Cement', mime: 'application/pdf', filename: 'kyc.pdf', canEdit: true });
    expect(detail.versions).toEqual([expect.objectContaining({ version: 1, uploadedByName: 'accountant' })]);
    const file = await w.app.inject({ method: 'GET', url: `/api/dms/versions/${detail.versions[0].id}/file`, headers: { authorization: `Bearer ${w.owner.token}` } });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain('inline; filename="kyc.pdf"');
    expect(file.rawPayload.equals(SAMPLE.pdf)).toBe(true);
    const audit = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'dms_documents'), eq(auditLog.entityId, kyc)));
    expect(audit.map((a) => a.action)).toEqual(['create']);
  });

  it('checks the folder links and the file type', async () => {
    expect((await create(w.accountant, { title: 'x', category: 'project' })).json()).toMatchObject({ code: 'VALIDATION', fields: { projectId: ['Choose the project'] } });
    expect((await create(w.accountant, { title: 'x', category: 'vendor', partyId: w.clientId })).json().code).toBe('PARTY_TYPE_MISMATCH');
    expect((await create(w.accountant, { title: 'x', category: 'company' }, { filename: 'a.exe', content: SAMPLE.exe })).json().code).toBe('UNSUPPORTED_FILE');
    expect((await create(w.accountant, { title: 'x', category: 'company' }, null)).json().code).toBe('FILE_REQUIRED');
    expect((await send(w.app, w.accountant, '/api/dms/documents', { meta: '{bad' }, { filename: 'a.pdf', content: SAMPLE.pdf })).statusCode).toBe(400);
  });

  it('adds versions with a note; the newest is the current file', async () => {
    const v2 = await ok(await send(w.app, w.manager, `/api/dms/documents/${kyc}/versions`, { note: 'Renewed certificate' }, { filename: 'kyc-2027.png', content: SAMPLE.png }), 201);
    expect(v2).toMatchObject({ version: 2, mime: 'image/png', note: 'Renewed certificate' });
    const detail = await ok(await go(w.accountant, 'GET', `/api/dms/documents/${kyc}`));
    expect(detail).toMatchObject({ currentVersion: 2, fileId: v2.id, filename: 'kyc-2027.png' });
    expect(detail.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
  });

  it('builds the folder tree and filters by folder, tag, text and expiry', async () => {
    await ok(await create(w.owner, { title: 'Partnership deed', category: 'company', folder: 'Partnership deed', tags: ['legal'] }), 201);
    await ok(await create(w.owner, { title: 'Contractor all-risk policy', category: 'project', projectId: w.projectId, folder: 'Insurance', expiryDate: plusDays(5) }), 201);
    const t = await ok(await go(w.owner, 'GET', '/api/dms/tree'));
    expect(t).toMatchObject({ total: 3, expiringSoon: 1, expired: 0, tags: ['gst', 'kyc', 'legal'] });
    const vendor = t.categories.find((c: { category: string }) => c.category === 'vendor');
    expect(vendor).toMatchObject({ label: 'Vendors', count: 1, entities: [{ name: 'Shree Cement', count: 1, folders: [{ name: 'KYC & GST', count: 1 }] }] });
    const company = t.categories.find((c: { category: string }) => c.category === 'company');
    expect(company.folders).toEqual([{ name: 'Partnership deed', count: 1 }]);
    const titles = async (qs: string) => (await ok(await go(w.owner, 'GET', `/api/dms/documents?${qs}`))).map((d: { title: string }) => d.title);
    expect(await titles('tag=gst')).toEqual(['Shree Cement GST certificate']);
    expect(await titles('q=deed')).toEqual(['Partnership deed']);
    expect(await titles('expiringDays=30')).toEqual(['Contractor all-risk policy']);
    expect(await titles(`category=project&projectId=${w.projectId}&folder=Insurance`)).toEqual(['Contractor all-risk policy']);
    const [policy] = await ok(await go(w.owner, 'GET', '/api/dms/documents?expiringDays=30'));
    expect(policy.daysToExpiry).toBe(5);
  });
});

describe('documents: access by role', () => {
  it('lets a supervisor file site documents on their own projects only, visible to them', async () => {
    const doc = await ok(await create(w.supervisor, { title: 'Slab casting photo', category: 'project', projectId: w.projectId, folder: 'Site photos' }, { filename: 'slab.jpg', content: SAMPLE.jpeg }), 201);
    expect(doc.allowedRoles).toEqual(['manager', 'accountant', 'supervisor']);
    photo = doc.id;
    expect((await create(w.supervisor, { title: 'x', category: 'project', projectId: otherProject })).json().code).toBe('PROJECT_FORBIDDEN');
    expect((await create(w.supervisor, { title: 'x', category: 'company' })).json().code).toBe('PROJECT_FORBIDDEN');
    const mine = await ok(await go(w.supervisor, 'GET', '/api/dms/documents'));
    expect(mine.map((d: { title: string }) => d.title)).toEqual(['Slab casting photo']);
    expect((await go(w.supervisor, 'GET', `/api/dms/documents/${kyc}`)).statusCode).toBe(404);
    // The creator may add a version but may not widen access.
    await ok(await send(w.app, w.supervisor, `/api/dms/documents/${photo}/versions`, {}, { filename: 'slab2.jpg', content: SAMPLE.jpeg }), 201);
    expect((await go(w.supervisor, 'PATCH', `/api/dms/documents/${photo}`, { allowedRoles: ['supervisor'] })).statusCode).toBe(403);
    expect((await go(w.supervisor, 'PATCH', `/api/dms/documents/${photo}`, { tags: ['slab'] })).json().tags).toEqual(['slab']);
  });

  it('restricts a document to chosen roles; others cannot open it or its file', async () => {
    await ok(await go(w.owner, 'PATCH', `/api/dms/documents/${kyc}`, { allowedRoles: ['accountant'] }));
    const detail = await ok(await go(w.owner, 'GET', `/api/dms/documents/${kyc}`));
    expect((await go(w.manager, 'GET', `/api/dms/documents/${kyc}`)).statusCode).toBe(404);
    const file = await w.app.inject({ method: 'GET', url: `/api/dms/versions/${detail.fileId}/file`, headers: { authorization: `Bearer ${w.manager.token}` } });
    expect(file.statusCode).toBe(404);
    expect((await go(w.accountant, 'GET', `/api/dms/documents/${kyc}`)).statusCode).toBe(200);
    expect((await go(w.manager, 'PATCH', `/api/dms/documents/${kyc}`, { title: 'x' })).statusCode).toBe(404);
  });

  it('archives and restores; an archived document takes no new version', async () => {
    await ok(await go(w.manager, 'PATCH', `/api/dms/documents/${photo}`, { archived: true }));
    expect((await ok(await go(w.manager, 'GET', '/api/dms/documents'))).some((d: { id: string }) => d.id === photo)).toBe(false);
    expect((await ok(await go(w.manager, 'GET', '/api/dms/documents?archived=1'))).map((d: { id: string }) => d.id)).toEqual([photo]);
    expect((await send(w.app, w.manager, `/api/dms/documents/${photo}/versions`, {}, { filename: 'a.jpg', content: SAMPLE.jpeg })).json().code).toBe('ARCHIVED');
    await ok(await go(w.manager, 'PATCH', `/api/dms/documents/${photo}`, { archived: false }));
    expect((await go(w.manager, 'PATCH', `/api/dms/documents/${photo}`, {})).statusCode).toBe(400);
  });
});

describe('document expiry alerts', () => {
  it('alerts the viewers once per threshold, and again on a renewed expiry date', async () => {
    const sent = await sendExpiryAlerts(w.db);
    // The policy expiring in 5 days: office roles (owner, accountant, manager, manager2) see it.
    expect(sent).toBe(4);
    const mine = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.accountant.id), eq(notifications.kind, 'document_expiry')));
    expect(mine).toEqual([expect.objectContaining({ title: 'Contractor all-risk policy expires in 5 days', severity: 'warning', link: expect.stringMatching(/^\/documents\?doc=/) })]);
    expect(await sendExpiryAlerts(w.db)).toBe(0);
    const supervisorAlerts = await w.db.select().from(notifications).where(eq(notifications.userId, w.supervisor.id));
    expect(supervisorAlerts).toEqual([]);
    const [policy] = await ok(await go(w.owner, 'GET', '/api/dms/documents?expiringDays=30'));
    await ok(await go(w.owner, 'PATCH', `/api/dms/documents/${policy.id}`, { expiryDate: plusDays(-1) }));
    expect(await sendExpiryAlerts(w.db)).toBe(4);
    const [latest] = await w.db.select().from(notifications).where(and(eq(notifications.userId, w.owner.id), eq(notifications.severity, 'critical')));
    expect(latest!.title).toBe('Contractor all-risk policy expired 1 day ago');
  });
});
