import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { notifications } from '../db/schema/alerts.js';
import { dmsAcknowledgements } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 8, 4.5 (research D1): a new version of a drawing marked "send to site" reaches the site.
let w: VoucherWorld;
let otherProject: string;
let otherSupervisor: Signed;
let secondSupervisor: Signed;
let drawing: string;
let plain: string;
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
const notesFor = (user: Signed, docId: string) =>
  w.db.select().from(notifications).where(and(eq(notifications.userId, user.id), eq(notifications.entityId, docId), like(notifications.dedupeKey, 'dms-ver:%')));

beforeAll(async () => {
  w = await voucherWorld();
  const [p] = await w.db.insert(projects).values({ code: 'P-7', name: 'Fictional other villa', type: 'turnkey', siteAddress: 'Sehore', stateCode: '23' }).returning({ id: projects.id });
  otherProject = p!.id;
  otherSupervisor = await w.newUser('9800000041', 'supervisor', [otherProject]);
  secondSupervisor = await w.newUser('9800000042', 'supervisor', [w.projectId]);
  drawing = await create('Ground floor plan', w.projectId);
  plain = await create('Soil report', w.projectId);
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('new drawing versions reach the site', () => {
  it('only an owner or manager marks a project document', async () => {
    expect((await go(w.accountant, 'PATCH', `/api/dms/documents/${drawing}`, { sendToSite: true })).statusCode).toBe(403);
    const marked = await ok(await go(w.manager, 'PATCH', `/api/dms/documents/${drawing}`, { sendToSite: true }));
    expect(marked.sendToSite).toBe(true);
    // The site must be able to open what it is sent.
    expect(marked.allowedRoles).toEqual(expect.arrayContaining(['supervisor', 'manager']));
    const [company] = [await ok(await send(w.owner, '/api/dms/documents', { meta: JSON.stringify({ title: 'Fictional company policy', category: 'company' }) }), 201)];
    const res = await go(w.owner, 'PATCH', `/api/dms/documents/${company.id}`, { sendToSite: true });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('SEND_TO_SITE_PROJECT_ONLY');
  });

  it('new version notifies the site', async () => {
    const v2 = await ok(await send(w.manager, `/api/dms/documents/${drawing}/versions`, { note: 'Column C4 moved' }), 201);
    for (const s of [w.supervisor, secondSupervisor]) {
      const notes = await notesFor(s, drawing);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ kind: 'document', title: 'New version 2 of Ground floor plan', link: `/documents?doc=${drawing}`, dedupeKey: `dms-ver:${v2.id}` });
    }
    expect(await notesFor(otherSupervisor, drawing)).toHaveLength(0);
    expect(await notesFor(w.manager, drawing)).toHaveLength(1);
    expect(await notesFor(w.accountant, drawing)).toHaveLength(0);
  });

  it('the site reads the notice in its notifications; another site does not', async () => {
    const list = await ok(await go(w.supervisor, 'GET', '/api/notifications?limit=50'));
    expect(list.items.filter((n: { kind: string; entityId: string }) => n.kind === 'document' && n.entityId === drawing)).toEqual([
      expect.objectContaining({ title: 'New version 2 of Ground floor plan', link: `/documents?doc=${drawing}` }),
    ]);
    const other = await ok(await go(otherSupervisor, 'GET', '/api/notifications?limit=50'));
    expect(other.items.filter((n: { entityId: string }) => n.entityId === drawing)).toEqual([]);
  });

  it('unmarked document notifies nobody', async () => {
    await ok(await send(w.manager, `/api/dms/documents/${plain}/versions`, {}), 201);
    for (const s of [w.supervisor, secondSupervisor, w.manager, w.owner]) expect(await notesFor(s, plain)).toHaveLength(0);
  });

  it('seen is recorded once', async () => {
    const detail = await ok(await go(w.supervisor, 'GET', `/api/dms/documents/${drawing}`));
    const current = detail.versions[0].id;
    await ok(await go(w.supervisor, 'POST', `/api/dms/versions/${current}/seen`));
    await ok(await go(w.supervisor, 'POST', `/api/dms/versions/${current}/seen`));
    expect(await w.db.select().from(dmsAcknowledgements).where(eq(dmsAcknowledgements.versionId, current))).toHaveLength(1);
    const after = await ok(await go(w.manager, 'GET', `/api/dms/documents/${drawing}`));
    expect(after.seenBy).toEqual([{ name: 'supervisor', at: expect.any(String) }]);
    expect(after.notSeenSince24h).toEqual([]);
    expect(after.seenByMe).toBe(false);
    expect((await ok(await go(w.supervisor, 'GET', `/api/dms/documents/${drawing}`))).seenByMe).toBe(true);
  });

  it('not seen after a day is listed', async () => {
    const { dmsVersions } = await import('../db/schema/dms.js');
    const detail = await ok(await go(w.manager, 'GET', `/api/dms/documents/${drawing}`));
    await w.db.update(dmsVersions).set({ at: new Date(Date.now() - 25 * 3_600_000) }).where(eq(dmsVersions.id, detail.versions[0].id));
    const late = await ok(await go(w.manager, 'GET', `/api/dms/documents/${drawing}`));
    // The second supervisor of this site has not pressed Seen on site; the first has; managers are told, not asked.
    expect(late.notSeenSince24h).toEqual(['supervisor']);
    const list = await ok(await go(w.owner, 'GET', '/api/dms/not-seen'));
    expect(list).toEqual([expect.objectContaining({ documentId: drawing, title: 'Ground floor plan', version: 2, notSeen: ['supervisor'] })]);
  });

  it('supervisor of another project cannot mark seen', async () => {
    const detail = await ok(await go(w.manager, 'GET', `/api/dms/documents/${drawing}`));
    expect((await go(otherSupervisor, 'POST', `/api/dms/versions/${detail.versions[0].id}/seen`)).statusCode).toBe(404);
  });
});
