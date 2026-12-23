import { expect } from 'vitest';
import { call, SAMPLE, upload, type BillWorld } from './fixtures.js';

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

/**
 * An issued (approved) work order for `contractor` on `projectId` (the world's project by
 * default): one scope line of 100 cum, optionally with a material norm and milestones.
 */
export async function issuedWorkOrder(
  w: BillWorld,
  contractor: string,
  title: string,
  opts: { projectId?: string; normId?: string; woDate?: string; qty?: string; retentionBps?: number; milestones?: Array<{ name: string; dueDate?: string | null }> } = {},
): Promise<{ id: string; itemId: string; docNo: string }> {
  const card = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
    contractorId: contractor,
    title: `${title} rates`,
    validFrom: '2026-11-01',
    items: [{ description: `${title} labour`, uom: 'cum', measureType: 'volume', ratePaise: 120_000, gstBps: 0, ...(opts.normId ? { normId: opts.normId } : {}) }],
  }), 201);
  const wo = ok(await call(w.app, w.accountant, 'POST', '/api/work-orders', {
    contractorId: contractor, projectId: opts.projectId ?? w.projectId, rateCardId: card.id, contractModel: 'labour_only',
    title, woDate: opts.woDate ?? '2026-11-15', retentionBps: opts.retentionBps ?? 500, items: [{ rateItemId: card.items[0].id, qty: opts.qty ?? '100' }],
    ...(opts.milestones ? { milestones: opts.milestones } : {}),
  }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/verify`, {}));
  const issued = ok(await call(w.app, w.owner, 'POST', `/api/work-orders/${wo.id}/approve`, {}));
  return { id: wo.id, itemId: issued.items[0].id, docNo: issued.docNo };
}

/** A new labour contractor (labour only), by name and PAN. */
export async function contractor(w: BillWorld, name: string, pan: string): Promise<string> {
  return ok(await call(w.app, w.accountant, 'POST', '/api/contractors', { name, pan, profile: { model: 'labour_only' } }), 201).id;
}

/** A verified measurement sheet of `cum` on the order's scope line, dated `date`. */
export async function verifiedMeasurement(w: BillWorld, wo: { id: string; itemId: string }, date: string, cum: string) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', {
    workOrderId: wo.id, mbDate: date, lines: [{ woItemId: wo.itemId, location: 'Site', description: 'Work done', nos: '1', length: cum, breadth: '1', height: '1' }],
  }), 201);
  ok(await upload(w.app, w.supervisor, { docType: 'measurement', docId: mb.id }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
  ok(await call(w.app, w.supervisor, 'POST', `/api/measurements/${mb.id}/submit`, {}));
  return ok(await call(w.app, w.manager, 'POST', `/api/measurements/${mb.id}/approve`, {}));
}

/** A posted (approved) RA bill on the order, dated `billDate`. */
export async function postedRaBill(w: BillWorld, woId: string, billDate: string) {
  const ra = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate, deductions: [] }), 201);
  ok(await call(w.app, w.accountant, 'POST', `/api/ra-bills/${ra.id}/submit`, {}));
  ok(await call(w.app, w.manager, 'POST', `/api/ra-bills/${ra.id}/verify`, {}));
  return ok(await call(w.app, w.owner, 'POST', `/api/ra-bills/${ra.id}/approve`, {}));
}
