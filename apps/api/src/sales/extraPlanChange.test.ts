import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projects } from '../db/schema/masters.js';
import { bookingExtras, bookings } from '../db/schema/sales.js';
import { call, multipart, SAMPLE, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { ok, refused } from '../works/billFixture.js';

/** Pass 12, 3.2: does an extra change the sanctioned plan? Fictional names and figures. */
let w: VoucherWorld;
let reraProject: string;
let ownPlot: string;

async function project(code: string, reraNo: string | null) {
  const [p] = await w.db.insert(projects).values({ code, name: `Fictional ${code}`, type: reraNo ? 'development' : 'turnkey', siteAddress: 'Bhopal (fictional)', stateCode: '23', reraNo }).returning({ id: projects.id });
  return p!.id;
}

async function booking(projectId: string) {
  const [b] = await w.db.insert(bookings).values({
    bookingNo: 'BK/FIX/' + randomUUID(), kind: 'turnkey', projectId, clientPartyId: w.clientId,
    bookingDate: '2026-12-01', agreementDate: '2026-12-01', agreementValuePaise: 300_000_000, gstBps: 1800, stage: 'booked', createdBy: w.accountant.id,
  }).returning();
  return b!.id;
}

async function filed(meta: Record<string, unknown>) {
  const body = multipart({ meta: JSON.stringify({ title: 'Fictional paper', ...meta }) }, { filename: 'paper.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  const res = await w.app.inject({ method: 'POST', url: '/api/dms/documents', headers: { authorization: `Bearer ${w.manager.token}`, ...body.headers }, payload: body.payload });
  return ok(res, 201).id as string;
}

async function proposed(projectId: string) {
  const bookingId = await booking(projectId);
  const e = ok(await call(w.app, w.accountant, 'POST', `/api/bookings/${bookingId}/extras`, { description: 'Extra room on the terrace', amountPaise: 45_000_000 }), 201);
  return e.id as string;
}

const agree = async (extraId: string, body: Record<string, unknown>) =>
  call(w.app, w.manager, 'POST', `/api/booking-extras/${extraId}/agree`, { note: 'Client replied YES (fictional)', documentId: await filed({ category: 'client', partyId: w.clientId }), ...body });

beforeAll(async () => {
  w = await voucherWorld();
  reraProject = await project('RERA-FIX', 'P-BPL-26-9999');
  ownPlot = await project('PLOT-FIX', null);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a plan change on a registered project (3.2)', () => {
  it('yes with no file is refused', async () => {
    const id = await proposed(reraProject);
    const res = refused(await agree(id, { planChange: true }), 422, 'EXTRA_PLAN_CHANGE_PAPERS');
    expect(res.message).toContain('RERA consultant to confirm');
    const consent = await filed({ category: 'client', partyId: w.clientId });
    refused(await agree(id, { planChange: true, consentDocumentId: consent }), 422, 'EXTRA_PLAN_CHANGE_PAPERS');
  });

  it('no answer on a registered project is refused', async () => {
    const id = await proposed(reraProject);
    refused(await agree(id, {}), 422, 'EXTRA_PLAN_CHANGE_ANSWER');
  });

  it("a turnkey villa on the client's own plot is not asked", async () => {
    const id = await proposed(ownPlot);
    const e = ok(await agree(id, {}));
    expect(e).toMatchObject({ status: 'agreed', planChange: null });
  });

  it('yes with both papers agrees, and both ids are kept', async () => {
    const id = await proposed(reraProject);
    const consent = await filed({ category: 'client', partyId: w.clientId });
    const note = await filed({ category: 'project', projectId: reraProject });
    const e = ok(await agree(id, { planChange: true, consentDocumentId: consent, architectNoteDocumentId: note }));
    expect(e).toMatchObject({ status: 'agreed', planChange: true, consentDocumentId: consent, architectNoteDocumentId: note });
    const [row] = await w.db.select().from(bookingExtras).where(eq(bookingExtras.id, id));
    expect(row).toMatchObject({ planChange: true, consentDocumentId: consent, architectNoteDocumentId: note });
  });

  it('no change on a registered project agrees without papers', async () => {
    const id = await proposed(reraProject);
    expect(ok(await agree(id, { planChange: false }))).toMatchObject({ status: 'agreed', planChange: false });
  });
});
