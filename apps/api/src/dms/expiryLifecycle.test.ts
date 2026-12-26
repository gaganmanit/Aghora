import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { todayIst } from '../approvals/workflow.js';
import { escalationRules, escalationTickets, notifications } from '../db/schema/alerts.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { userProjects } from '../db/schema/identity.js';
import { closeDb, createDb } from '../db/client.js';
import { call, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { sendExpiryAlerts } from './routes.js';

let w: VoucherWorld;
const day = 86_400_000;
const nextMidnight = new Date(Date.parse(todayIst() + 'T00:00:00+05:30') + day);
const date = (offset = 0) => todayIst(new Date(nextMidnight.getTime() + (offset - 1) * day));
const moment = (offset: number) => new Date(nextMidnight.getTime() + offset);
const base = '/api/escalations';
const inbox = '/api/notifications';

beforeEach(async () => {
  w = await voucherWorld();
});
afterEach(async () => {
  await w.ctx.close();
});

async function file(offset: number, allowedRoles: string[] = [], creator = w.owner) {
  const [row] = await w.db
    .insert(dmsDocuments)
    .values({
      category: 'project',
      title: 'Renewable site policy',
      projectId: w.projectId,
      allowedRoles,
      createdBy: creator.id,
      expiryDate: date(offset),
    })
    .returning();
  return row!;
}
async function get(user: Signed, path: string) {
  const res = await call(w.app, user, 'GET', path);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
async function update(id: string, patch: Record<string, unknown>) {
  const res = await call(w.app, w.owner, 'PATCH', '/api/dms/documents/' + id, patch);
  expect(res.statusCode, res.body).toBe(200);
}
const received = (who: Signed) => w.db.select().from(notifications).where(eq(notifications.userId, who.id));
const tickets = (who: Signed) => get(who, base + '/tickets');
const rule = async (who: Signed) => (await get(who, base + '/rules')).find((r: { source: string }) => r.source === 'document_expiry');

describe('office document expiry', () => {
  it('starts the overdue clock only after the full expiry day in India and deduplicates repeat checks', async () => {
    await file(0);
    expect(await evaluateEscalations(w.db, moment(-1000))).toMatchObject({ opened: 0, alerts: 4 });
    expect(await evaluateEscalations(w.db, moment(0))).toMatchObject({ opened: 1, alerts: 1 });
    expect(await evaluateEscalations(w.db, moment(1000))).toMatchObject({ opened: 0, alerts: 0 });
    expect(await tickets(w.owner)).toMatchObject([{ since: nextMidnight.toISOString(), level: 1 }]);
    expect(await evaluateEscalations(w.db, moment(3 * day - 1))).toMatchObject({ escalated: 0 });
    expect(await evaluateEscalations(w.db, moment(3 * day))).toMatchObject({ escalated: 1 });
  });

  it('uses the active document audience even when the original uploader or escalation role is outside it', async () => {
    await file(-1, ['manager'], w.accountant);
    await evaluateEscalations(w.db, moment(-day));
    expect(await received(w.accountant)).toHaveLength(0);
    expect(await received(w.manager)).toMatchObject([{ kind: 'document_expiry' }]);
    // Pass 11, 4.6: the level-1 accountant cannot see the document, so its escalation goes to the owner.
    const ownerGot = await received(w.owner);
    expect(ownerGot.map((n) => n.kind).sort()).toEqual(['document_expiry', 'escalation']);
    expect(ownerGot.find((n) => n.kind === 'escalation')!.title).toContain('(no active accountant: sent to the owner)');
    expect(await tickets(w.owner)).toHaveLength(1);
  });

  it('keeps the current viewer scope on the ticket, its count, acknowledgement and the analytics strip', async () => {
    const doc = await file(-1);
    await evaluateEscalations(w.db, moment(-day));
    const [ticket] = await tickets(w.accountant);
    expect((await rule(w.accountant)).openTickets).toBe(1);
    await update(doc.id, { allowedRoles: ['manager'] });
    expect(await tickets(w.accountant)).toEqual([]);
    expect((await rule(w.accountant)).openTickets).toBe(0);
    expect((await call(w.app, w.accountant, 'POST', base + '/tickets/' + ticket.id + '/acknowledge')).statusCode).toBe(404);
    expect((await get(w.accountant, '/api/analytics')).governance).toMatchObject({ escalations: { open: 0 }, documents: { expired: 0 } });
    expect((await get(w.manager, '/api/analytics')).governance).toMatchObject({ escalations: { open: 1 }, documents: { expired: 1 } });
    expect((await call(w.app, w.manager, 'POST', base + '/tickets/' + ticket.id + '/acknowledge')).statusCode).toBe(200);
  });

  it('rechecks both reminder and ticket notification before showing or marking them read', async () => {
    const doc = await file(-1);
    await evaluateEscalations(w.db, moment(-day));
    const old = await get(w.accountant, inbox);
    expect(old.items).toHaveLength(2);
    await update(doc.id, { allowedRoles: ['manager'] });
    expect(await get(w.accountant, inbox)).toMatchObject({ items: [], unreadCount: 0 });
    expect(await get(w.accountant, inbox + '/unread-count')).toEqual({ count: 0 });
    for (const n of old.items) expect((await call(w.app, w.accountant, 'POST', inbox + '/' + n.id + '/read')).statusCode).toBe(404);
    expect((await call(w.app, w.accountant, 'POST', inbox + '/read-all')).json()).toEqual({ marked: 0, unreadCount: 0 });
    expect((await received(w.accountant)).every((n) => n.readAt === null)).toBe(true);
  });

  it('stops showing site notifications after reassignment and skips delivery to former supervisors', async () => {
    await file(7, ['supervisor'], w.supervisor);
    expect(await sendExpiryAlerts(w.db, moment(-day))).toBe(2);
    expect((await get(w.supervisor, inbox)).items).toHaveLength(1);
    await w.db.delete(userProjects).where(and(eq(userProjects.userId, w.supervisor.id), eq(userProjects.projectId, w.projectId)));
    expect(await get(w.supervisor, inbox)).toMatchObject({ items: [], unreadCount: 0 });
    expect(await sendExpiryAlerts(w.db, moment(6 * day))).toBe(1);
  });

  it('hands an unchanged open escalation to a newly eligible viewer once across overlapping checks', async () => {
    const doc = await file(-1, ['manager']);
    await evaluateEscalations(w.db, moment(-day));
    const [existing] = await tickets(w.owner);
    expect(existing.level).toBe(1);
    expect(await received(w.accountant)).toHaveLength(0);
    expect((await call(w.app, w.manager, 'POST', base + '/tickets/' + existing.id + '/acknowledge')).statusCode).toBe(200);
    await update(doc.id, { allowedRoles: ['accountant'], title: 'Updated insurance' });
    const other = createDb(w.app.config.DATABASE_URL);
    try {
      const runs = await Promise.all([w.db, other].map(db => evaluateEscalations(db, moment(-day + 1000))));
      expect(runs.map(x => [x.opened, x.escalated])).toEqual([[0, 0], [0, 0]]);
      const handed = (await received(w.accountant)).filter(n => n.kind === 'escalation');
      expect(handed).toMatchObject([{ entityId: existing.id, link: '/documents?doc=' + doc.id, title: expect.stringContaining('Updated insurance') }]);
      expect((await tickets(w.accountant))[0]).toMatchObject({ id: existing.id, level: 1, acknowledgedAt: expect.any(String), since: existing.since });
      expect(await get(w.manager, inbox)).toMatchObject({ items: [], unreadCount: 0 });
      expect(await evaluateEscalations(w.db, moment(-day + 2000))).toMatchObject({ alerts: 0 });
    } finally {
      await closeDb(other);
    }
  });

  it('delivers only the current level after a site assignment and never replays it on reassignment', async () => {
    const doc = await file(-12, ['supervisor']);
    const target = await rule(w.owner);
    await w.db.update(escalationRules).set({ level3Role: 'supervisor' }).where(eq(escalationRules.id, target.id));
    const assigned = { userId: w.supervisor.id, projectId: w.projectId };
    const remove = () => w.db.delete(userProjects).where(and(eq(userProjects.userId, w.supervisor.id), eq(userProjects.projectId, w.projectId)));
    await remove();
    await evaluateEscalations(w.db, moment(-day));
    const [existing] = await tickets(w.owner);
    expect(existing.level).toBe(3);
    expect(await received(w.supervisor)).toHaveLength(0);
    await w.db.insert(userProjects).values(assigned);
    await evaluateEscalations(w.db, moment(-day + 1000));
    const alerts = (await received(w.supervisor)).filter(n => n.kind === 'escalation');
    expect(alerts).toMatchObject([{ entityId: existing.id, title: expect.stringContaining('level 3'), link: '/documents?doc=' + doc.id }]);
    await remove();
    expect(await get(w.supervisor, inbox)).toMatchObject({ items: [], unreadCount: 0 });
    await w.db.insert(userProjects).values(assigned);
    expect(await evaluateEscalations(w.db, moment(-day + 2000))).toMatchObject({ alerts: 0 });
    expect((await received(w.supervisor)).filter(n => n.kind === 'escalation')).toHaveLength(1);
  });

  it('clears the old case for a corrected expiry and starts a new clock and acknowledgement', async () => {
    const doc = await file(-12);
    await evaluateEscalations(w.db, moment(-day));
    const [old] = await tickets(w.owner);
    expect(old.level).toBe(3);
    await call(w.app, w.manager, 'POST', base + '/tickets/' + old.id + '/acknowledge');
    await update(doc.id, { expiryDate: date(-1) });
    expect(await tickets(w.owner)).toEqual([]);
    expect((await get(w.owner, inbox)).items).toEqual([]);
    expect(await evaluateEscalations(w.db, moment(-day))).toMatchObject({ opened: 1 });
    const [fresh] = await tickets(w.owner);
    expect(fresh).toMatchObject({ level: 1, since: moment(-day).toISOString(), acknowledgedAt: null });
    expect(fresh.id).not.toBe(old.id);
    const [history] = await w.db.select().from(escalationTickets).where(eq(escalationTickets.id, old.id));
    expect(history).toMatchObject({ status: 'resolved', acknowledgedBy: w.manager.id });
    await update(doc.id, { archived: true });
    expect(await tickets(w.owner)).toEqual([]);
    expect((await get(w.accountant, inbox)).items).toHaveLength(0);
    expect(await evaluateEscalations(w.db, moment(5 * day))).toMatchObject({ opened: 0, alerts: 0 });
  });

  it('keeps one reminder per date and threshold even on overlapping runs and starts again after renewal', async () => {
    const doc = await file(30);
    for (const offset of [-1, 22, 29, 30]) {
      const n = await Promise.all([sendExpiryAlerts(w.db, moment(offset * day)), sendExpiryAlerts(w.db, moment(offset * day))]);
      expect(n[0]! + n[1]!).toBe(offset === 30 ? 0 : 4);
    }
    expect(await received(w.manager)).toHaveLength(3);
    await update(doc.id, { expiryDate: date(60) });
    expect(await sendExpiryAlerts(w.db, moment(29 * day))).toBe(4);
    expect((await get(w.manager, inbox)).items).toHaveLength(1);
  });
  it('serializes two app instances on one case without counting the other run as its own', async () => {
    await file(-1);
    const other = createDb(w.app.config.DATABASE_URL);
    try {
      const runs = await Promise.all([evaluateEscalations(w.db, moment(-day)), evaluateEscalations(other, moment(-day))]);
      expect(runs[0].opened + runs[1].opened).toBe(1);
      expect(runs[0].alerts + runs[1].alerts).toBe(5);
      expect(await tickets(w.owner)).toHaveLength(1);
      expect(await received(w.accountant)).toHaveLength(2);
    } finally {
      await closeDb(other);
    }
  });

  it('clears actions in the same transaction when a replacement carries a new date', async () => {
    const upload = async (path: string, fields: Record<string, string>) => {
      const body = multipart(fields, { filename: 'Policy.pdf', content: SAMPLE.pdf });
      const res = await w.app.inject({
        method: 'POST',
        url: path,
        headers: { authorization: 'Bearer ' + w.owner.token, ...body.headers },
        payload: body.payload,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json();
    };
    const path = '/api/dms/documents';
    const doc = await upload(path, { meta: JSON.stringify({ category: 'company', title: 'Policy', expiryDate: date(-1) }) });
    await evaluateEscalations(w.db, moment(-day));
    await upload(path + '/' + doc.id + '/versions', { note: 'Scan both sides' });
    expect(await tickets(w.owner)).toHaveLength(1);
    await upload(path + '/' + doc.id + '/versions', { note: 'Renewed', expiryDate: date(31) });
    expect(await tickets(w.owner)).toEqual([]);
    expect((await get(w.accountant, inbox)).items).toEqual([]);
    const renewed = await get(w.owner, path + '/' + doc.id);
    expect(renewed).toMatchObject({ currentVersion: 3, expiryDate: date(31) });
    expect(renewed.versions).toHaveLength(3);
    expect(await evaluateEscalations(w.db, moment(-day))).toMatchObject({ alerts: 0, opened: 0 });
    expect(await evaluateEscalations(w.db, moment(0))).toMatchObject({ alerts: 4, opened: 0 });
  });

  it('corrects the clock on a previously opened case without repeating its first delivery', async () => {
    const doc = await file(-3);
    await evaluateEscalations(w.db, moment(-day));
    await w.db
      .update(escalationTickets)
      .set({ since: moment(-4 * day), level: 2 })
      .where(eq(escalationTickets.entityId, doc.id));
    expect(await evaluateEscalations(w.db, moment(-day))).toMatchObject({ opened: 0, alerts: 0 });
    expect(await tickets(w.owner)).toMatchObject([{ since: moment(-3 * day).toISOString(), level: 1 }]);
  });
});
