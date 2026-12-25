import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { dmsDocuments } from '../db/schema/dms.js';
import { projects } from '../db/schema/masters.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { convertedBooking } from './signedBookingFixture.js';

// Pass 11, 2.5 (research J1): a development project books units only with a RERA number or a
// recorded exemption. Turnkey bookings are not asked.
let w: BillWorld;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const fails = (res: { statusCode: number; body: string }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  const body = JSON.parse(res.body);
  expect(body.code).toBe(code);
  return body;
};

async function devProject(code: string) {
  const [p] = await w.db
    .insert(projects)
    .values({ code, name: `Fictional tower ${code}`, type: 'development', siteAddress: 'Fictional Kolar Road, Bhopal', stateCode: '23' })
    .returning({ id: projects.id });
  ok(await call(w.app, w.manager, 'POST', '/api/units/bulk', { projectId: p!.id, units: [{ unitNo: `${code}-1`, unitType: '2BHK', areaSqft: '1200', ratePaise: 350_000 }] }), 201);
  const [unit] = ok(await call(w.app, w.accountant, 'GET', `/api/units?projectId=${p!.id}`)) as { id: string }[];
  return { projectId: p!.id, unitId: unit!.id };
}
const book = (unitId: string) =>
  call(w.app, w.accountant, 'POST', '/api/bookings', {
    unitId,
    client: { name: 'Fictional unit buyer' },
    bookingDate: '2026-12-20',
    agreementValuePaise: 400_000_000,
    gstBps: 500,
    stages: [{ name: 'All', bps: 10000 }],
  });
const rera = (projectId: string, body: Record<string, unknown>) =>
  call(w.app, w.owner, 'PUT', `/api/projects/${projectId}/rera`, { reraNo: null, reraAccountId: null, ...body });

beforeAll(async () => {
  w = await billWorld();
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('a RERA number, or a recorded exemption, before a unit booking', () => {
  it('neither refuses the booking', async () => {
    const p = await devProject('RB-1');
    const res = fails(await book(p.unitId), 422, 'RERA_REGISTRATION_MISSING');
    expect(res.message).toBe('Book units only after the project is registered with MP RERA, or record why it is exempt. CA or RERA consultant to confirm.');
    expect(res.message).toBe(ERROR_MESSAGES.RERA_REGISTRATION_MISSING);
  });

  it('a RERA number lets it book', async () => {
    const p = await devProject('RB-2');
    ok(await rera(p.projectId, { reraNo: 'P-BPL-26-0001' }));
    ok(await book(p.unitId), 201);
  });

  it('a recorded exemption lets it book', async () => {
    const p = await devProject('RB-3');
    const [paper] = await w.db
      .insert(dmsDocuments)
      .values({ title: 'Consultant note on the exemption (fictional)', category: 'project', projectId: p.projectId, createdBy: w.owner.id })
      .returning({ id: dmsDocuments.id });
    // A reason under ten characters is refused by the schema.
    expect((await rera(p.projectId, { exemptReason: 'small' })).statusCode).toBe(400);
    const after = ok(await rera(p.projectId, { exemptReason: 'Plot under 500 sq m, seven units in all', exemptDocumentId: paper!.id }));
    expect(after).toMatchObject({ reraNo: null, reraExemptReason: 'Plot under 500 sq m, seven units in all', reraExemptDocumentId: paper!.id });
    ok(await book(p.unitId), 201);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, p.projectId));
    const last = audits.find((a) => a.action === 'rera' && (a.after as { exemptReason?: string } | null)?.exemptReason);
    expect(last).toBeDefined();
  });

  it('turnkey is unaffected', async () => {
    const { b } = await convertedBooking(w);
    expect(b.kind).toBe('turnkey');
  });

  it('both together are refused', async () => {
    const p = await devProject('RB-4');
    const res = fails(await rera(p.projectId, { reraNo: 'P-BPL-26-0002', exemptReason: 'Plot under 500 sq m, seven units in all' }), 422, 'RERA_NUMBER_OR_EXEMPT');
    expect(res.message).toBe(ERROR_MESSAGES.RERA_NUMBER_OR_EXEMPT);
  });
});
