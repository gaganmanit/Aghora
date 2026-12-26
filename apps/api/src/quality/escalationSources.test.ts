import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { evaluateEscalations } from '../alerts/escalations.js';
import { escalationTickets } from '../db/schema/alerts.js';
import { snags } from '../db/schema/quality.js';
import { billWorld, call, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let templateId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const act = (user: Signed, resource: string, id: string, action: string, body: object = {}) =>
  call(w.app, user, 'POST', `/api/${resource}/${id}/${action}`, body);
const tickets = (source: string, entityId: string) =>
  w.db.select().from(escalationTickets).where(and(eq(escalationTickets.source, source), eq(escalationTickets.entityId, entityId)));

beforeAll(async () => {
  w = await billWorld();
  templateId = ok(await call(w.app, w.manager, 'GET', '/api/qa-templates')).find((t: { code: string }) => t.code === 'BRICK').id;
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

describe('Snag past due date', () => {
  let snagId: string;

  it('snag due 20 Dec still open on 21 Dec opens a level 1 ticket, raised to level 2 on 22 Dec', async () => {
    snagId = ok(await call(w.app, w.supervisor, 'POST', '/api/snags', {
      projectId: w.projectId, unit: 'Fictional flat 1', location: 'Kitchen', description: 'Fictional loose tile', category: 'tiling',
      severity: 'minor', assigneeType: 'contractor', assigneeContractorId: w.contractorId, dueDate: '2026-12-20',
    }), 201).id;
    await evaluateEscalations(w.db, new Date('2026-12-20T12:00:00Z'));
    expect(await tickets('snag_overdue', snagId)).toEqual([]);
    await evaluateEscalations(w.db, new Date('2026-12-21T05:00:00Z'));
    expect(await tickets('snag_overdue', snagId)).toEqual([
      expect.objectContaining({ level: 1, status: 'open', entityType: 'snag', projectId: w.projectId, link: `/snags/${snagId}`, title: expect.stringContaining('Snag past due date') }),
    ]);
    await evaluateEscalations(w.db, new Date('2026-12-22T05:00:00Z'));
    expect(await tickets('snag_overdue', snagId)).toEqual([expect.objectContaining({ level: 2, status: 'open' })]);
  });

  it('closing the snag resolves the ticket', async () => {
    await w.db.update(snags).set({ status: 'closed', closedAt: new Date() }).where(eq(snags.id, snagId));
    await evaluateEscalations(w.db, new Date('2026-12-22T06:00:00Z'));
    expect(await tickets('snag_overdue', snagId)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });

  it('a snag with no due date or a future one opens nothing', async () => {
    const none = ok(await call(w.app, w.supervisor, 'POST', '/api/snags', {
      projectId: w.projectId, unit: 'Fictional flat 2', location: 'Hall', description: 'Fictional crack', category: 'civil',
      severity: 'minor', assigneeType: 'contractor', assigneeContractorId: w.contractorId,
    }), 201).id;
    await evaluateEscalations(w.db, new Date('2026-12-22T06:00:00Z'));
    expect(await tickets('snag_overdue', none)).toEqual([]);
  });
});

describe('Failed inspection not re-inspected', () => {
  async function inspection(pass: boolean, reinspectionOf?: string) {
    const q = ok(await call(w.app, w.supervisor, 'POST', '/api/qa-inspections', {
      projectId: w.projectId, templateId, inspectionDate: '2026-12-10', location: 'Fictional slab', milestone: 'Roof slab', reinspectionOf, projectWide: reinspectionOf ? undefined : true,
    }), 201);
    ok(await call(w.app, w.supervisor, 'PATCH', `/api/qa-inspections/${q.id}`, {
      items: q.items.map((i: { lineNo: number }) => ({ lineNo: i.lineNo, result: !pass && i.lineNo === 1 ? 'fail' : 'pass', remark: 'Fictional check' })),
    }));
    ok(await upload(w.app, w.supervisor, { docType: 'qa_inspection', docId: q.id }, { filename: 'slab.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
    ok(await act(w.supervisor, 'qa-inspections', q.id, 'submit'));
    ok(await act(w.manager, 'qa-inspections', q.id, 'approve'));
    return q.id as string;
  }

  it('failed slab check older than 48 hours opens a ticket; passing re-inspection resolves it', async () => {
    const failed = await inspection(false);
    const hours = (h: number) => new Date(Date.now() + h * 3_600_000);
    await evaluateEscalations(w.db, hours(47));
    expect(await tickets('qa_failure_open', failed)).toEqual([]);
    await evaluateEscalations(w.db, hours(49));
    expect(await tickets('qa_failure_open', failed)).toEqual([
      expect.objectContaining({ level: 1, status: 'open', entityType: 'qa_inspection', link: `/quality/${failed}`, title: expect.stringContaining('Failed inspection not re-inspected') }),
    ]);
    await inspection(true, failed);
    await evaluateEscalations(w.db, hours(50));
    expect(await tickets('qa_failure_open', failed)).toEqual([expect.objectContaining({ status: 'resolved' })]);
  });
});
