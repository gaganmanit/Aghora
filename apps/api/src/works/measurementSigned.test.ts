import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { parties } from '../db/schema/masters.js';
import { setSetting } from '../masters/settings.js';
import { call, COMPANY_GSTIN, multipart, SAMPLE, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { bookedWorks, onSite, photo } from '../test/worksJobs.js';

/** Pass 12, 1.5: the client's signed measurement sheet, filed in Documents. Fictional names. */
let w: VoucherWorld;
let phone = 9826015000;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const refused = (res: { statusCode: number; body: string; json(): any }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
};
function send(app: FastifyInstance, user: Signed, fields: Record<string, string>) {
  const body = multipart(fields, { filename: 'signed.jpg', content: SAMPLE.jpeg });
  return app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
const fileDoc = async (user: Signed, meta: Record<string, unknown>) => ok(await send(w.app, user, { meta: JSON.stringify({ title: 'Signed measurement (fictional)', ...meta }) }), 201).id as string;

async function sheet(verify = true) {
  ++phone;
  const { booking } = await bookedWorks(w, `Mrs A. Sharma ${phone} (fictional)`, String(phone), [
    { trade: 'painting', description: 'Interior paint', unit: 'sqft', qty: '1000', ratePaise: 2_800 },
  ]);
  await onSite(w, w.supervisor.id, booking.projectId);
  const lines = ok(await go(w.manager, 'GET', `/api/bookings/${booking.id}/job-lines`));
  const m = ok(await go(w.supervisor, 'POST', '/api/job-measurements', { bookingId: booking.id, measuredOn: today, rows: [{ jobLineId: lines[0].id, place: 'Hall', length: '30', height: '10' }], requestId: randomUUID() }), 201);
  if (verify) {
    await photo(w, w.supervisor, 'job_measurement', m.id);
    ok(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/submit`, {}));
    ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/approve`, {}));
  }
  return { booking, m };
}

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe("the client's signed measurement sheet (1.5)", () => {
  it('a signed copy on the client files the sheet as signed', async () => {
    const { booking, m } = await sheet();
    expect(ok(await go(w.supervisor, 'GET', `/api/job-measurements/${m.id}`))).toMatchObject({ signedDocumentId: null, signedAt: null });
    // The supervisor photographs the signed paper into the site's documents and files it.
    const onProject = await fileDoc(w.supervisor, { category: 'project', projectId: booking.projectId, folder: 'Measurements' });
    const signed = ok(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: onProject }));
    expect(signed).toMatchObject({ signedDocumentId: onProject, signedBy: w.supervisor.id, signedDocumentTitle: 'Signed measurement (fictional)' });
    expect(signed.signedAt).toBeTruthy();
    const list = ok(await go(w.supervisor, 'GET', `/api/bookings/${booking.id}/job-measurements`));
    expect(list.find((s: { id: string }) => s.id === m.id).signed).toBe(true);
    // A second copy, under the client, replaces the first; the audit keeps both.
    const onClient = await fileDoc(w.manager, { category: 'client', partyId: w.clientId });
    expect(ok(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: onClient }))).toMatchObject({ signedDocumentId: onClient, signedBy: w.manager.id });
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, m.id), eq(auditLog.action, 'signed_copy')));
    expect(audits).toHaveLength(2);
    expect(audits.map((a) => (a.before as { signedDocumentId: string | null } | null)?.signedDocumentId ?? null).sort()).toEqual([null, onProject].sort());
  });

  it('a draft sheet cannot take a signed copy', async () => {
    const { booking, m } = await sheet(false);
    const doc = await fileDoc(w.supervisor, { category: 'project', projectId: booking.projectId });
    refused(await go(w.supervisor, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: doc }), 409, 'NOT_VERIFIED');
  });

  it('a document of another client is refused', async () => {
    const { m } = await sheet();
    const [other] = await w.db.insert(parties).values({ type: 'client', name: 'Verma Traders (fictional)' }).returning({ id: parties.id });
    const doc = await fileDoc(w.manager, { category: 'client', partyId: other!.id });
    refused(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: doc }), 422, 'SIGNED_COPY_NOT_FILED');
    // Another site's document too.
    refused(await go(w.manager, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: await fileDoc(w.manager, { category: 'project', projectId: w.projectId }) }), 422, 'SIGNED_COPY_NOT_FILED');
  });

  it("another site's supervisor cannot file it, and an accountant can", async () => {
    const { booking, m } = await sheet();
    const stranger = await w.newUser('9800000391', 'supervisor', []);
    const doc = await fileDoc(w.manager, { category: 'project', projectId: booking.projectId });
    expect((await go(stranger, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: doc })).statusCode).toBe(403);
    ok(await go(w.accountant, 'POST', `/api/job-measurements/${m.id}/signed-copy`, { documentId: doc }));
  });
});
