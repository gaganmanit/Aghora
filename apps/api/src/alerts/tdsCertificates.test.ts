import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { complianceFilings, tdsCertificates } from '../db/schema/compliance.js';
import { billWorld, call, multipart, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';
import { contractor } from '../test/workOrders.js';
import { complianceDue } from './statutoryDue.js';

// Pass 10, 4.6 (research A5): the certificates (Form 16A, may now be Form 131; CA to confirm) owed
// to each deductee once the quarter's statement is filed.
let w: BillWorld;
let documentId: string;
const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
function send(app: FastifyInstance, user: Signed, url: string, fields: Record<string, string>, file: { filename: string; content: Buffer }) {
  const body = multipart(fields, file);
  return app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${user.token}`, ...body.headers }, payload: body.payload });
}
async function billWithTds(partyId: string, billNo: string, billDate: string) {
  const bill = ok(await call(w.app, w.accountant, 'POST', '/api/purchase-bills', {
    placeOfSupply: '23', partyId, billNo, billDate, projectId: w.projectId, tdsSection: '194C-OTH',
    lines: [{ description: 'Plaster (fictional)', accountId: w.A['5100'], qty: '1', unit: 'job', ratePaise: 5_000_000, gstBps: 0 }],
  }), 201);
  ok(await upload(w.app, w.accountant, { docType: 'purchase_bill', docId: bill.id }, { filename: 'b.jpg', content: SAMPLE.jpeg }), 201);
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) ok(await call(w.app, user, 'POST', `/api/purchase-bills/${bill.id}/${action}`));
}
const rows = (quarter: string) => w.db.select().from(tdsCertificates).where(eq(tdsCertificates.quarter, quarter));

beforeAll(async () => {
  w = await billWorld();
  const mason = await contractor(w, 'Mohan Masonry (fictional)', 'ABCPM1234K');
  await billWithTds(w.contractorId, 'D-1', '2026-12-10');
  await billWithTds(mason, 'D-2', '2026-11-12');
  await billWithTds(mason, 'S-1', '2026-09-10');
  // A Q2 statement recorded before migration 0111 made any certificate rows.
  await w.db.insert(complianceFilings).values({ kind: 'tds_return', period: '2026-Q2', filedOn: '2026-10-25', reference: 'TOKEN-Q2-0001', filedBy: w.owner.id });
  documentId = ok(await send(w.app, w.accountant, '/api/dms/documents', { meta: JSON.stringify({ title: 'Form 16A Q3 (fictional)', category: 'statutory', folder: 'TDS' }) }, { filename: '16a.pdf', content: SAMPLE.pdf }), 201).id;
}, 120_000);
afterAll(async () => {
  await w?.ctx.close();
});

describe('TDS certificates to give', () => {
  it('filing the quarter makes one row per deductee', async () => {
    expect(await rows('2026-Q3')).toHaveLength(0);
    ok(await call(w.app, w.accountant, 'POST', '/api/compliance/filings', { kind: 'tds_return', period: '2026-Q3', filedOn: '2026-12-24', reference: 'TOKEN-Q3-0001' }), 201);
    const made = await rows('2026-Q3');
    expect(made).toHaveLength(2);
    expect(made.map((r) => r.dueOn)).toEqual(['2027-02-15', '2027-02-15']);
    expect(made.map((r) => r.deductee).sort()).toEqual(['Mohan Masonry (fictional)', 'Ram Civil Works']);
    expect(made.every((r) => r.tdsPaise > 0 && r.givenOn === null)).toBe(true);
    const list = ok(await call(w.app, w.accountant, 'GET', '/api/tds-certificates?quarter=2026-Q3'));
    expect(list.rows).toHaveLength(2);
    expect(list.rows[0].sections).toEqual(['194C-OTH']);
    expect(list.statementFiled).toMatchObject({ reference: 'TOKEN-Q3-0001' });
    expect((await call(w.app, w.supervisor, 'GET', '/api/tds-certificates?quarter=2026-Q3')).statusCode).toBe(403);
  });

  it('certificates cannot be marked as one filing', async () => {
    const res = await call(w.app, w.accountant, 'POST', '/api/compliance/filings', { kind: 'tds_certificate', period: '2026-Q3', filedOn: '2026-12-24', reference: 'ALL-GIVEN' });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('CERTIFICATES_MARKED_EACH');
  });

  it('open certificates are on the due list on 10 February', async () => {
    const due = await complianceDue(w.db, '2026-12', '2027-02');
    const item = due.find((d) => d.kind === 'tds_certificate' && d.period === '2026-Q3');
    expect(item).toMatchObject({ dueOn: '2027-02-15', filed: null, certificates: { total: 2, open: 2, statementFiled: true } });
  });

  it('given needs the file', async () => {
    const [first] = await rows('2026-Q3');
    const none = await call(w.app, w.accountant, 'POST', `/api/tds-certificates/${first!.id}/given`, { givenOn: '2026-12-24' });
    expect(none.statusCode).toBe(422);
    expect(none.json().code).toBe('CERTIFICATE_NEEDS_FILE');
    const missing = await call(w.app, w.accountant, 'POST', `/api/tds-certificates/${first!.id}/given`, { givenOn: '2026-12-24', documentId: '00000000-0000-4000-8000-000000000000' });
    expect(missing.json().code).toBe('CERTIFICATE_NEEDS_FILE');
  });

  it('all given closes the item', async () => {
    for (const r of await rows('2026-Q3')) {
      const given = ok(await call(w.app, w.accountant, 'POST', `/api/tds-certificates/${r.id}/given`, { givenOn: '2026-12-24', documentId }));
      expect(given).toMatchObject({ givenOn: '2026-12-24', documentId });
    }
    const due = await complianceDue(w.db, '2026-12', '2027-02');
    const item = due.find((d) => d.kind === 'tds_certificate' && d.period === '2026-Q3');
    expect(item!.filed).toMatchObject({ filedOn: '2026-12-24' });
    expect(item).toMatchObject({ certificates: { total: 2, open: 0 } });
  });

  it('review M-7: a quarter filed before the list was made is not done', async () => {
    expect(await rows('2026-Q2')).toHaveLength(0);
    const due = await complianceDue(w.db, '2026-09', '2026-11');
    const item = due.find((d) => d.kind === 'tds_certificate' && d.period === '2026-Q2');
    expect(item).toMatchObject({ filed: null, certificates: { total: 0, open: 0, statementFiled: true, listNotMade: true } });
  });

  it('make certificate list for an earlier filing, once', async () => {
    expect(await rows('2026-Q2')).toHaveLength(0);
    const first = ok(await call(w.app, w.accountant, 'POST', '/api/tds-certificates/make', { quarter: '2026-Q2' }));
    expect(first.added).toBe(1);
    const again = ok(await call(w.app, w.accountant, 'POST', '/api/tds-certificates/make', { quarter: '2026-Q2' }));
    expect(again.added).toBe(0);
    const q2 = await rows('2026-Q2');
    expect(q2).toHaveLength(1);
    expect(q2[0]).toMatchObject({ deductee: 'Mohan Masonry (fictional)', dueOn: '2026-11-15' });
    const notFiled = await call(w.app, w.accountant, 'POST', '/api/tds-certificates/make', { quarter: '2026-Q1' });
    expect(notFiled.statusCode).toBe(409);
    expect(notFiled.json().code).toBe('TDS_RETURN_NOT_FILED');
    const rowsQ1 = await w.db.select().from(tdsCertificates).where(and(eq(tdsCertificates.quarter, '2026-Q1')));
    expect(rowsQ1).toHaveLength(0);
  });
});
