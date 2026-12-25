import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_STAGES } from '@aghora/shared';
import { auditLog } from '../db/schema/documents.js';
import { leads } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, SAMPLE, upload, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

// Pass 9, 2.2 (research Q2): photos of the plot on the lead, read again from the booking.
let w: VoucherWorld;
let leadId: string;
const go = (user: Signed, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) =>
  method === 'DELETE' ? w.app.inject({ method, url: path, headers: { authorization: `Bearer ${user.token}` } }) : call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => { expect(res.statusCode, res.body).toBe(status); return res.json(); };
const photo = (user: Signed, id: string, name: string) =>
  upload(w.app, user, { docType: 'lead', docId: id }, { filename: name, content: SAMPLE.jpeg, contentType: 'image/jpeg' });

beforeAll(async () => {
  w = await voucherWorld();
  // Pass 11, 2.1: a quotation adding GST goes out with the firm's GSTIN (or the approver's confirmation).
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  leadId = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mrs A. Sharma', phone: '9826077701', source: 'walk_in', location: 'Kolar Road' }), 201).id;
});
afterAll(async () => { await w?.ctx.close(); });

it('office attaches two photos', async () => {
  ok(await photo(w.accountant, leadId, 'road-width.jpg'), 201);
  ok(await photo(w.manager, leadId, 'neighbour-setback.jpg'), 201);
  const lead = ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`));
  expect(lead.attachments).toHaveLength(2);
  expect(lead.attachments.map((a: { filename: string }) => a.filename).sort()).toEqual(['neighbour-setback.jpg', 'road-width.jpg']);
  // Any office role reads them.
  const file = await go(w.owner, 'GET', `/api/files/${lead.attachments[0].id}`);
  expect(file.statusCode).toBe(200);
});

it('supervisor cannot attach', async () => {
  ok(await photo(w.supervisor, leadId, 'plot.jpg'), 403);
  const lead = ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`));
  ok(await go(w.supervisor, 'GET', `/api/files/${lead.attachments[0].id}`), 403);
});

it('office removes a photo; a lost lead takes none', async () => {
  const other = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr B. Verma', phone: '9826077702', source: 'walk_in' }), 201);
  const extra = ok(await photo(w.accountant, other.id, 'wrong-plot.jpg'), 201);
  ok(await go(w.supervisor, 'DELETE', `/api/files/${extra.id}`), 403);
  ok(await go(w.manager, 'DELETE', `/api/files/${extra.id}`));
  expect(ok(await go(w.accountant, 'GET', `/api/leads/${other.id}`)).attachments).toHaveLength(0);
  const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, extra.id));
  expect(audits.map((a) => a.action).sort()).toEqual(['delete', 'upload']);
  await w.db.update(leads).set({ stage: 'lost', lostReason: 'Budget' }).where(eq(leads.id, other.id));
  ok(await photo(w.accountant, other.id, 'late.jpg'), 409);
});

it("booking shows the lead's photos", async () => {
  const before = ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`)).attachments.map((a: { id: string }) => a.id).sort();
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
    leadId, quoteDate: '2026-12-23', validUntil: '2027-01-22', floors: [{ name: 'Ground floor', areaSqft: '1000' }],
    tiers: [{ tier: 'essential', ratePaise: 145000 }, { tier: 'smart', ratePaise: 155000 }, { tier: 'premium', ratePaise: 170000 }],
    stages: DEFAULT_PAYMENT_STAGES,
  }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'smart' }));
  const booking = ok(await go(w.manager, 'POST', `/api/leads/${leadId}/convert`, {
    quotationId: q.id, tier: 'smart', client: { name: 'Mrs A. Sharma', phone: '9826077701' }, project: { code: 'P-SH', name: 'Sharma House', siteAddress: 'Kolar Road', stateCode: '23' },
    bookingDate: '2026-12-23',
  }), 201);
  const detail = ok(await go(w.accountant, 'GET', `/api/bookings/${booking.id}`));
  expect(detail.leadAttachments.map((a: { id: string }) => a.id).sort()).toEqual(before);
});
