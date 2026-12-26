import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { handovers } from '../db/schema/quality.js';
import { bookings } from '../db/schema/sales.js';
import { call, multipart, SAMPLE, billWorld, type BillWorld, type Signed } from '../test/fixtures.js';

// Pass 10, 4.3 (research QA2, U6): the checklist starts unticked and every line is ticked or
// explained before issue; the signed certificate and the test records are filed in Documents and
// linked to the handover, shown on the booking and named in the pack.
let w: BillWorld;
let bookingId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => call(w.app, user, method, url, body);
function send(app: FastifyInstance, user: Signed, url: string, fields: Record<string, string>, file: { filename: string; content: Buffer }) {
  const body = multipart(fields, file);
  return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const fileDoc = async (title: string, projectId = w.projectId) =>
  ok(await send(w.app, w.manager, '/api/dms/documents', { meta: JSON.stringify({ title, category: 'project', projectId, folder: 'Handover' }) }, { filename: 'scan.pdf', content: SAMPLE.pdf }), 201).id as string;
const checklist = [
  { label: 'Main door keys', handed: true, note: null },
  { label: 'Electricity meter papers', handed: false, note: null },
];
async function draft(unit: string, lines = checklist) {
  return ok(await go(w.manager, 'POST', '/api/handovers', { projectId: w.projectId, unit, handoverDate: '2026-12-22', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths: 12, checklist: lines }), 201).id as string;
}

beforeAll(async () => {
  w = await billWorld();
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID().slice(0, 8), kind: 'turnkey', projectId: w.projectId, clientPartyId: w.gstClientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 100_000_000, gstBps: 0, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  bookingId = b!.id;
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('handover checklist and papers', () => {
  let issuedId: string;

  it('issue refused while a line is open', async () => {
    const id = await draft('Main house');
    const submit = await go(w.manager, 'POST', `/api/handovers/${id}/submit`, {});
    expect(submit.statusCode).toBe(422);
    expect(submit.json().code).toBe('HANDOVER_CHECKLIST_OPEN');
    expect(submit.json().message).toContain('Electricity meter papers');
    // A handover sent for issue before this pass may still carry an open line.
    await w.db.update(handovers).set({ status: 'submitted' }).where(eq(handovers.id, id));
    const issue = await go(w.owner, 'POST', `/api/handovers/${id}/approve`, {});
    expect(issue.statusCode, issue.body).toBe(422);
    expect(issue.json().code).toBe('HANDOVER_CHECKLIST_OPEN');
    expect(issue.json().message).toContain('Electricity meter papers');
    await w.db.update(handovers).set({ status: 'draft' }).where(eq(handovers.id, id));
    issuedId = id;
  });

  it('a noted line counts', async () => {
    ok(await go(w.manager, 'PATCH', `/api/handovers/${issuedId}`, { checklist: [checklist[0], { label: 'Electricity meter papers', handed: false, note: "Keys with the client's son (fictional)" }] }));
    ok(await go(w.manager, 'POST', `/api/handovers/${issuedId}/submit`, {}));
    const issued = ok(await go(w.owner, 'POST', `/api/handovers/${issuedId}/approve`, {}));
    expect(issued.status).toBe('posted');
  });

  it('signed scan shows on the handover and the booking', async () => {
    const pending = await draft('Garage', [{ label: 'Garage remote', handed: true, note: null }]);
    const scan = await fileDoc('Signed handover certificate, Main house (fictional)');
    const early = await go(w.manager, 'PUT', `/api/handovers/${pending}/papers`, { kind: 'signed_certificate', documentId: scan });
    expect(early.statusCode).toBe(409);
    expect(early.json().code).toBe('HANDOVER_NOT_ISSUED');
    const tests = await fileDoc('Pressure test of pipes (fictional)');
    ok(await go(w.manager, 'PUT', `/api/handovers/${pending}/papers`, { kind: 'test_records', documentId: tests }));

    const elsewhere = await fileDoc('Another site scan (fictional)', w.otherProjectId);
    const wrong = await go(w.manager, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'signed_certificate', documentId: elsewhere });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().code).toBe('PAPER_NOT_ON_PROJECT');

    const linked = ok(await go(w.manager, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'signed_certificate', documentId: scan }));
    expect(linked.papers.signedCertificate).toMatchObject({ documentId: scan, title: 'Signed handover certificate, Main house (fictional)' });
    expect(linked.papers.testRecords).toBeNull();
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'handovers'), eq(auditLog.entityId, issuedId), eq(auditLog.action, 'link_paper')));
    expect(audits).toHaveLength(1);

    const onBooking = ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}/handover-papers`));
    expect(onBooking).toMatchObject({ handoverId: issuedId, unit: 'Main house', papers: { signedCertificate: { documentId: scan }, testRecords: null } });
    expect((await go(w.supervisor, 'GET', `/api/bookings/${bookingId}/handover-papers`)).statusCode).toBe(403);
  });

  it('supervisor cannot remove it', async () => {
    const res = await go(w.supervisor, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'signed_certificate', documentId: null, reason: 'Wrong scan (fictional)' });
    expect(res.statusCode).toBe(403);
    const manager = await go(w.manager, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'signed_certificate', documentId: null, reason: 'Wrong scan (fictional)' });
    expect(manager.statusCode).toBe(403);
    const noReason = await go(w.owner, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'test_records', documentId: null });
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().code).toBe('PAPER_UNLINK_REASON');
    const [row] = await w.db.select().from(handovers).where(eq(handovers.id, issuedId));
    expect(row!.signedCertificateDocumentId).not.toBeNull();
  });

  it('pack lists the papers', async () => {
    const pack = ok(await go(w.manager, 'GET', `/api/handovers/${issuedId}/pack-text`));
    expect(pack.text).toContain('Papers given: Signed handover certificate');
    expect(pack.text).not.toContain('Test records');
    expect(pack.text).not.toMatch(/\.pdf|\/api\//);
    expect(pack.papers).toEqual(['Signed handover certificate']);
  });

  it('owner unlinks with a reason, audited', async () => {
    const res = ok(await go(w.owner, 'PUT', `/api/handovers/${issuedId}/papers`, { kind: 'signed_certificate', documentId: null, reason: 'Scan of the wrong unit (fictional)' }));
    expect(res.papers.signedCertificate).toBeNull();
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'handovers'), eq(auditLog.entityId, issuedId), eq(auditLog.action, 'unlink_paper')));
    expect(audits[0]!.after).toMatchObject({ reason: 'Scan of the wrong unit (fictional)' });
  });
});
