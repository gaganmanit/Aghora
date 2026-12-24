import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../db/schema/documents.js';
import { handovers } from '../db/schema/quality.js';
import { setSetting } from '../masters/settings.js';
import { signedBooking } from '../sales/signedBookingFixture.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { handoverDlpDefault } from './dlpDefault.js';

// Pass 10, 4.1 (research Q2): the defect repair months come from the signed agreement.
let w: BillWorld;
let signed: Awaited<ReturnType<typeof signedBooking>>;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const handover = (projectId: string, unit: string, dlpMonths: number, extra: Record<string, unknown> = {}) =>
  call(w.app, w.manager, 'POST', '/api/handovers', { projectId, unit, handoverDate: '2026-12-22', receivedBy: 'Mrs A. Sharma (fictional)', dlpMonths, checklist: [], ...extra });

beforeAll(async () => {
  w = await billWorld();
  await setSetting(w.db, 'dlp.default_months', 6);
  signed = await signedBooking(w);
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('defect repair months from the signed agreement', () => {
  it('signed agreement gives twelve even when the setting is six', async () => {
    const d = ok(await call(w.app, w.manager, 'GET', `/api/handovers/dlp-default?projectId=${signed.projectId}&unit=Main%20house`));
    expect(d).toMatchObject({ months: 12, source: 'agreement', minimum: null });
    expect(d.agreementNo).toMatch(/^AGR-FIX-/);
  });

  it('six needs a reason', async () => {
    const res = await handover(signed.projectId, 'Main house', 6);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('DLP_SHORTER_REASON');
    const short = await handover(signed.projectId, 'Main house', 6, { dlpReason: 'no' });
    expect(short.json().code).toBe('DLP_SHORTER_REASON');
  });

  it('with a reason it saves and records it', async () => {
    const h = ok(await handover(signed.projectId, 'Main house', 6, { dlpReason: 'Client agreed six months in writing (fictional)' }), 201);
    expect(h).toMatchObject({ dlpMonths: 6, dlpSource: 'agreement', dlpReason: 'Client agreed six months in writing (fictional)' });
    expect(h.dlpAgreementNo).toMatch(/^AGR-FIX-/);
    const [row] = await w.db.select().from(handovers).where(eq(handovers.id, h.id));
    expect(row!.dlpReason).toBe('Client agreed six months in writing (fictional)');
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'handovers'), eq(auditLog.entityId, h.id), eq(auditLog.action, 'create')));
    expect(audit!.after).toMatchObject({ dlpReason: 'Client agreed six months in writing (fictional)', dlpSource: 'agreement' });
  });

  it('a longer period needs no reason', async () => {
    const d = await handoverDlpDefault(w.db, { projectId: signed.projectId, unit: 'Garden' });
    expect(d.source).toBe('agreement');
  });

  it('no booking keeps the setting', async () => {
    const d = await handoverDlpDefault(w.db, { projectId: signed.projectId, unit: 'Clubhouse', noBookingReason: 'A common area, no booking (fictional)' });
    expect(d).toMatchObject({ months: 6, source: 'setting', agreementNo: null });
    const none = ok(await call(w.app, w.manager, 'GET', `/api/handovers/dlp-default?projectId=${w.projectId}&unit=Flat%201`));
    expect(none).toMatchObject({ months: 6, source: 'setting', agreementNo: null });
  });
});
