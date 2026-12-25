import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { items } from '../db/schema/procurement.js';
import { call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** Pass 9, 1.10: add items from a list. */
let w: VoucherWorld;
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
};
const go = (actor: Signed, path: string, body: unknown) => call(w.app, actor, 'POST', path, body);
const HEADER = 'code,name,category,uom,hsn,gst_pct';

beforeAll(async () => {
  w = await voucherWorld();
  ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'FIC-WPC', name: 'Fictional waterproofing compound', category: 'material', uom: 'kg', gstBps: 1800 }), 201);
});
afterAll(async () => {
  await w?.ctx.close();
});

const list = (...rows: string[]) => [HEADER, ...rows].join('\r\n');

describe('item import', () => {
  it('preview marks each row', async () => {
    const r = ok(await go(w.accountant, '/api/items/import/preview', {
      csv: list(
        'FIC-GROUT,Fictional tile grout,material,kg,3824,18',
        'FIC-WPC2,"Fictional Waterproofing  Compound",material,kg,,18',
        'FIC-PAINT,Fictional primer,consumable,litre,3209,7',
      ),
    }));
    expect(r.rows).toEqual([
      expect.objectContaining({ row: 1, code: 'FIC-GROUT', status: 'new' }),
      expect.objectContaining({ row: 2, code: 'FIC-WPC2', status: 'possible_duplicate', message: expect.stringContaining('Fictional waterproofing compound (FIC-WPC)') }),
      expect.objectContaining({ row: 3, code: 'FIC-PAINT', status: 'error', message: 'GST 7% is not one of the rates in Settings' }),
    ]);
    // Nothing is saved by a preview.
    expect(await w.db.select().from(items).where(inArray(items.code, ['FIC-GROUT', 'FIC-WPC2', 'FIC-PAINT']))).toHaveLength(0);
  });

  it('formulas, repeated codes and unknown categories are errors', async () => {
    const r = ok(await go(w.accountant, '/api/items/import/preview', {
      csv: list(
        'FIC-A1,=HYPERLINK("x"),material,kg,,18',
        'FIC-A2,Fictional sealant,material,kg,,18',
        'FIC-A2,Fictional sealant two,material,kg,,18',
        'FIC-A3,Fictional anchor,hardware,nos,,18',
        'FIC-WPC,Fictional new name,material,kg,,18',
      ),
    }));
    expect(r.rows.map((x: { status: string }) => x.status)).toEqual(['error', 'new', 'error', 'error', 'error']);
    expect(r.rows[0].message).toMatch(/formula/);
    expect(r.rows[2].message).toMatch(/already in this list/);
    expect(r.rows[4].message).toMatch(/code already exists/);
  });

  it('import adds only what was asked', async () => {
    const withError = list('FIC-GROUT,Fictional tile grout,material,kg,3824,18', 'FIC-WPC2,Fictional Waterproofing Compound,material,kg,,18', 'FIC-PAINT,Fictional primer,consumable,litre,3209,7');
    expect(ok(await go(w.accountant, '/api/items/import', { csv: withError, requestId: randomUUID() }), 422).code).toBe('IMPORT_HAS_ERRORS');
    expect(await w.db.select().from(items).where(eq(items.code, 'FIC-GROUT'))).toHaveLength(0);
    // The error row taken out: the new row is added, the possible duplicate only when asked.
    const fixed = list('FIC-GROUT,Fictional tile grout,material,kg,3824,18', 'FIC-WPC2,Fictional Waterproofing Compound,material,kg,,18');
    const r = ok(await go(w.accountant, '/api/items/import', { csv: fixed, requestId: randomUUID() }), 201);
    expect(r.added).toBe(1);
    const [grout] = await w.db.select().from(items).where(eq(items.code, 'FIC-GROUT'));
    expect(grout).toMatchObject({ name: 'Fictional tile grout', category: 'material', uom: 'kg', hsnSac: '3824', gstBps: 1800 });
    expect(await w.db.select().from(items).where(eq(items.code, 'FIC-WPC2'))).toHaveLength(0);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entity, 'items'), eq(auditLog.entityId, grout!.id), eq(auditLog.action, 'create')));
    expect(audits).toHaveLength(1);
    const again = ok(await go(w.accountant, '/api/items/import', { csv: list('FIC-WPC2,Fictional Waterproofing Compound,material,kg,,18'), createAnyway: [1], requestId: randomUUID() }), 201);
    expect(again.added).toBe(1);
  });

  it('the same list again adds nothing', async () => {
    const same = list('FIC-SAME1,Fictional same grout,material,kg,3824,18', 'FIC-SAME2,Fictional same primer,consumable,litre,,18');
    expect(ok(await go(w.accountant, '/api/items/import', { csv: same, requestId: randomUUID() }), 201).added).toBe(2);
    // A new request with the same list: every row is already there.
    const again = ok(await go(w.accountant, '/api/items/import', { csv: same, requestId: randomUUID() }), 201);
    expect(again.added).toBe(0);
    expect(again.rows.map((r: { status: string }) => r.status)).toEqual(['already_there', 'already_there']);
    // The same code under another name stays a mistake.
    const renamed = ok(await go(w.accountant, '/api/items/import/preview', { csv: list('FIC-SAME1,Fictional other grout,material,kg,3824,18') }));
    expect(renamed.rows[0]).toMatchObject({ status: 'error', message: 'An item with this code already exists' });
  });

  it('supervisor cannot import', async () => {
    ok(await go(w.supervisor, '/api/items/import/preview', { csv: list('FIC-X,Fictional x,material,kg,,18') }), 403);
    ok(await go(w.supervisor, '/api/items/import', { csv: list('FIC-X,Fictional x,material,kg,,18'), requestId: randomUUID() }), 403);
  });
});
