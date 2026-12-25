import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { billWorld, call, type BillWorld } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';

/** Pass 11, 3.3 (research C1): copy or import a contractor's rate card. Names are fictional. */

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};

const MEASURES = ['area', 'volume', 'length', 'count', 'direct'] as const;

describe('a rate card copied or brought in from a list', () => {
  let w: BillWorld;
  let ram: string;
  let shyam: string;
  let source: { id: string; items: Array<Record<string, unknown>> };
  beforeAll(async () => {
    w = await billWorld();
    ram = await contractor(w, 'Ram Lal Civil Labour (fictional)', 'AAAPL1234C');
    shyam = await contractor(w, 'Shyam Masonry Labour (fictional)', 'AAAPS5678D');
    source = ok(
      await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
        contractorId: ram,
        title: 'Villa civil labour rates (fictional)',
        validFrom: '2026-11-01',
        items: Array.from({ length: 15 }, (_, i) => ({
          description: `Work item ${i + 1}`,
          uom: i % 2 ? 'sqm' : 'cum',
          measureType: MEASURES[i % 5],
          ratePaise: 10_000 * (i + 1),
          gstBps: i % 3 ? 0 : 1800,
          sac: '995454',
        })),
      }),
      201,
    );
  }, 60_000);
  afterAll(async () => {
    await w?.ctx.close();
  });

  it('copying a 15-line card gives 15 editable lines and leaves the source', async () => {
    const copy = ok(await call(w.app, w.accountant, 'POST', `/api/rate-cards/${source.id}/copy`, { contractorId: shyam, requestId: randomUUID() }), 201);
    expect(copy.id).not.toBe(source.id);
    expect(copy.contractorId).toBe(shyam);
    expect(copy.items).toHaveLength(15);
    const pick = (l: Record<string, unknown>) => [l.description, l.uom, l.measureType, l.ratePaise, l.gstBps, l.sac, l.normId];
    expect(copy.items.map(pick)).toEqual(source.items.map(pick));
    // The copy's lines are its own: a change to one leaves the source as it was.
    const lines = copy.items.map((l: Record<string, unknown>) => ({ id: l.id, description: l.description, uom: l.uom, measureType: l.measureType, ratePaise: l.ratePaise, gstBps: l.gstBps, sac: l.sac }));
    lines[0].ratePaise = 99_000;
    ok(await call(w.app, w.owner, 'PATCH', `/api/rate-cards/${copy.id}`, { items: lines }));
    const after = ok(await call(w.app, w.accountant, 'GET', `/api/rate-cards/${source.id}`));
    expect(after.items.map(pick)).toEqual(source.items.map(pick));
    const [audit] = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'rate_cards'), eq(auditLog.entityId, copy.id), eq(auditLog.action, 'create')));
    expect(audit!.after).toMatchObject({ copiedFrom: source.id });
  });

  it('a retry returns the first card', async () => {
    const requestId = randomUUID();
    const first = ok(await call(w.app, w.accountant, 'POST', `/api/rate-cards/${source.id}/copy`, { contractorId: shyam, name: 'Second copy (fictional)', requestId }), 201);
    const again = ok(await call(w.app, w.accountant, 'POST', `/api/rate-cards/${source.id}/copy`, { contractorId: shyam, name: 'Second copy (fictional)', requestId }), 200);
    expect(again.id).toBe(first.id);
    expect(first.title).toBe('Second copy (fictional)');
    const cards = ok(await call(w.app, w.accountant, 'GET', `/api/rate-cards?contractorId=${shyam}`));
    expect(cards.filter((c: { title: string }) => c.title === 'Second copy (fictional)')).toHaveLength(1);
    // The same id with another contractor or name is refused.
    const changed = await call(w.app, w.accountant, 'POST', `/api/rate-cards/${source.id}/copy`, { contractorId: shyam, name: 'Third copy', requestId });
    expect(changed.statusCode, changed.body).toBe(409);
  });

  it('a bad measure type is listed by row', async () => {
    const csv = ['description,uom,measure_type,rate,gst_pct,sac', 'Brickwork 230 mm,sqm,area,180,0,995454', 'Plaster 12 mm,sqm,square,45,0,', 'PCC 1:4:8,cum,volume,0,0,'].join('\n');
    const preview = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards/import/preview', { csv }));
    expect(preview.rows.map((r: { row: number; status: string }) => [r.row, r.status])).toEqual([
      [1, 'new'],
      [2, 'error'],
      [3, 'error'],
    ]);
    expect(preview.rows[1].message).toMatch(/area, volume, length, count or direct/);
    const refused = await call(w.app, w.accountant, 'POST', '/api/rate-cards/import', { contractorId: shyam, title: 'From a list (fictional)', validFrom: '2026-12-01', csv, requestId: randomUUID() });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().code).toBe('IMPORT_HAS_ERRORS');
    expect(refused.json().details.rows[1]).toMatchObject({ row: 2, status: 'error' });
  });

  it('a good list makes a new card, once', async () => {
    const csv = ['description,uom,measure_type,rate,gst_pct,sac', 'Brickwork 230 mm,sqm,area,180,0,995454', 'Plaster 12 mm,sqm,area,45.50,18,'].join('\n');
    const requestId = randomUUID();
    const body = { contractorId: shyam, title: 'From a list (fictional)', validFrom: '2026-12-01', csv, requestId };
    const made = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards/import', body), 201);
    expect(made.added).toBe(2);
    const card = ok(await call(w.app, w.accountant, 'GET', `/api/rate-cards/${made.cardId}`));
    expect(card.items.map((l: Record<string, unknown>) => [l.description, l.measureType, l.ratePaise, l.gstBps, l.sac])).toEqual([
      ['Brickwork 230 mm', 'area', 18_000, 0, '995454'],
      ['Plaster 12 mm', 'area', 4_550, 1800, null],
    ]);
    const again = ok(await call(w.app, w.accountant, 'POST', '/api/rate-cards/import', body), 200);
    expect(again.cardId).toBe(made.cardId);
  });
});
