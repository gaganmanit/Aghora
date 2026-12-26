import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { todayIst } from '../approvals/workflow.js';
import { projects } from '../db/schema/masters.js';
import { salesInvoices } from '../db/schema/bills.js';
import { demandWorld, ok, refused, type DemandWorld } from '../test/demands.js';
import { raiseExtraDemand } from './extras.js';

/**
 * Pass 13, 2.7 (research J1): each project's GST scheme, plot fields, and a bill of supply for the
 * sale of land. Fictional projects, plots and buyers.
 */
let w: DemandWorld;
let landId: string;
let flatsId: string;
let sequence = 0;
const today = todayIst();
const month = today.slice(0, 7);

beforeAll(async () => {
  w = await demandWorld();
  const rows = await w.db
    .insert(projects)
    .values([
      { code: 'PLOTS-G2', name: 'Fictional Shivaji Nagar plots', type: 'development' as const, reraNo: 'P-BPL-26-0101', stateCode: '23', siteAddress: 'Fictional plots, Bhopal', gstScheme: 'land_sale' as const },
      { code: 'FLATS-G2', name: 'Fictional Arera flats', type: 'development' as const, reraNo: 'P-BPL-26-0102', stateCode: '23', siteAddress: 'Fictional flats, Bhopal', gstScheme: 'residential_no_credit' as const },
    ])
    .returning({ id: projects.id });
  landId = rows[0]!.id;
  flatsId = rows[1]!.id;
}, 60_000);
afterAll(async () => {
  await w?.ctx.close();
});

const plot = async (over: Record<string, unknown> = {}) =>
  ok(await w.go(w.owner, 'POST', '/api/units', { projectId: landId, unitNo: `P-${++sequence}`, unitType: 'Plot', kind: 'plot', plotLengthFt: '30', plotBreadthFt: '40.5', roadWidthFt: '30', corner: true, khasraNo: '112/3', ratePaise: 200_000, ...over }), 201);

/** Books unit `unitId` at `gstBps` and executes the agreement (owner); returns the booking. */
async function book(unitId: string, valuePaise: number, gstBps: number) {
  const b = ok(
    await w.go(w.accountant, 'POST', '/api/bookings', {
      unitId,
      client: { partyId: await w.client() },
      bookingDate: today,
      agreementValuePaise: valuePaise,
      gstBps,
      stages: [{ name: 'Booking', bps: 2000 }, { name: 'Registry', bps: 8000 }],
    }),
    201,
  );
  ok(await w.go(w.owner, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: today }));
  return ok(await w.go(w.owner, 'GET', `/api/bookings/${b.id}`));
}

async function demandOf(bookingId: string, stageId: string) {
  const { invoiceId } = ok(await w.go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stageId}/demand`, { invoiceDate: today, earlyReason: 'Fictional plot handed over' }), 201);
  await w.postInvoice(invoiceId);
  return ok(await w.go(w.owner, 'GET', `/api/sales-invoices/${invoiceId}`));
}

describe('plots and the GST scheme (Pass 13, 2.7)', () => {
  it("a plot's area is length × breadth", async () => {
    const u = await plot();
    expect(u).toMatchObject({ kind: 'plot', areaSqft: '1215.000', plotLengthFt: '30.000', plotBreadthFt: '40.500', roadWidthFt: '30.00', corner: true, khasraNo: '112/3' });
    expect(u.listPricePaise).toBe(1215 * 200_000);
    refused(await w.go(w.owner, 'POST', '/api/units', { projectId: landId, unitNo: 'P-BAD', unitType: 'Plot', kind: 'plot', plotLengthFt: '30', plotBreadthFt: '40', areaSqft: '1300', ratePaise: 200_000 }), 400, 'VALIDATION');
    refused(await w.go(w.owner, 'POST', '/api/units', { projectId: flatsId, unitNo: 'F-BAD', unitType: '2BHK', kind: 'flat', areaSqft: '900', khasraNo: '1/1', ratePaise: 400_000 }), 400, 'VALIDATION');
  });

  it('a plot booking on a land-sale project raises a bill of supply with no GST', async () => {
    const u = await plot();
    const b = await book(u.id, u.listPricePaise, 0);
    const inv = await demandOf(b.id, b.stages[0].id);
    expect(inv).toMatchObject({ documentKind: 'bill_of_supply', cgstPaise: 0, sgstPaise: 0, igstPaise: 0, taxablePaise: b.stages[0].amountPaise });
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0].gstBps).toBe(0);
  });

  it('its number is BOS/ and gapless', async () => {
    const posted = await w.db.select({ docNo: salesInvoices.docNo }).from(salesInvoices).where(eq(salesInvoices.documentKind, 'bill_of_supply'));
    const u = await plot();
    const b = await book(u.id, u.listPricePaise, 0);
    const first = await demandOf(b.id, b.stages[0].id);
    const second = await demandOf(b.id, b.stages[1].id);
    const seq = (no: string) => Number(no.split('/').pop());
    expect(first.docNo).toMatch(/^BOS\/\d{2}-\d{2}\/\d+$/);
    expect(seq(first.docNo)).toBe(posted.length + 1);
    expect(seq(second.docNo)).toBe(seq(first.docNo) + 1);
    // The tax invoice series is not used.
    expect(second.docNo.startsWith('SI/')).toBe(false);
  });

  it('a development charge on a land-sale project is a tax invoice with GST at its own rate', async () => {
    const u = await plot();
    const b = await book(u.id, u.listPricePaise, 0);
    expect(b.extraGstBps).toBe(1800);
    const extra = { id: '00000000-0000-4000-8000-000000000001', extraNo: 1, description: 'Fictional development charges: road and drain', amountPaise: 5_000_000 };
    const { id: invoiceId } = await w.db.transaction((tx) => raiseExtraDemand(tx, b, extra, { invoiceDate: today, dueDate: null }, { id: w.accountant.id, role: 'accountant' }));
    await w.postInvoice(invoiceId);
    const inv = ok(await w.go(w.owner, 'GET', `/api/sales-invoices/${invoiceId}`));
    expect(inv).toMatchObject({ documentKind: 'tax_invoice', taxablePaise: 5_000_000, cgstPaise: 450_000, sgstPaise: 450_000 });
    expect(inv.docNo).toMatch(/^SI\//);
  });

  it('GSTR-1 shows it only in the exempt and non-GST total', async () => {
    const g = ok(await w.go(w.owner, 'GET', `/api/gst/gstr1?period=${month}`));
    const boses = await w.db.select().from(salesInvoices).where(eq(salesInvoices.documentKind, 'bill_of_supply'));
    const nos = new Set(boses.map((i) => i.docNo));
    expect(g.b2b.some((i: { invoiceNo: string }) => nos.has(i.invoiceNo))).toBe(false);
    expect(g.b2cl.some((i: { invoiceNo: string }) => nos.has(i.invoiceNo))).toBe(false);
    expect(g.b2cs.some((r: { gstBps: number }) => r.gstBps === 0)).toBe(false);
    expect(g.hsn.some((r: { gstBps: number }) => r.gstBps === 0)).toBe(false);
    const total = boses.filter((i) => i.status === 'posted').reduce((s, i) => s + i.taxablePaise, 0);
    expect(g.exemptNonGst.rows).toEqual([{ supply: 'intra_unregistered', nilPaise: 0, exemptPaise: 0, nonGstPaise: total }]);
    expect(g.totals.exemptNonGst).toBe(total);
    expect(g.documents).toContainEqual(expect.objectContaining({ nature: 'Invoices for outward supply', from: expect.stringMatching(/^BOS\//), total: boses.length }));
  });

  it('a GST rate above 0 on a land-sale booking is refused', async () => {
    const u = await plot();
    refused(
      await w.go(w.accountant, 'POST', '/api/bookings', { unitId: u.id, client: { partyId: await w.client() }, bookingDate: today, agreementValuePaise: u.listPricePaise, gstBps: 500, stages: [{ name: 'Booking', bps: 10000 }] }),
      422,
      'LAND_SALE_NO_GST',
    );
  });

  it('a residential project raises a tax invoice at the unit rate', async () => {
    const u = ok(await w.go(w.owner, 'POST', '/api/units', { projectId: flatsId, unitNo: `F-${++sequence}`, unitType: '2BHK', kind: 'flat', areaSqft: '900', ratePaise: 400_000 }), 201);
    expect(u.kind).toBe('flat');
    const b = await book(u.id, u.listPricePaise, 500);
    const inv = await demandOf(b.id, b.stages[0].id);
    expect(inv.documentKind).toBe('tax_invoice');
    expect(inv.docNo).toMatch(/^SI\//);
    expect(inv.lines[0].gstBps).toBe(500);
    expect(inv.cgstPaise + inv.sgstPaise).toBeGreaterThan(0);
    // A manager executing at another rate still needs the owner, as before.
    const v = await plot({ projectId: flatsId, kind: 'house', unitType: 'Villa', areaSqft: '1500', plotLengthFt: undefined, plotBreadthFt: undefined, roadWidthFt: undefined, corner: undefined, khasraNo: undefined });
    const pre = ok(await w.go(w.accountant, 'POST', '/api/bookings', { unitId: v.id, client: { partyId: await w.client() }, bookingDate: today, agreementValuePaise: v.listPricePaise, gstBps: 1200, stages: [{ name: 'Booking', bps: 10000 }] }), 201);
    refused(await w.go(w.manager, 'POST', `/api/bookings/${pre.id}/agreement`, { agreementDate: today }), 403, 'OWNER_APPROVAL_REQUIRED');
  });

  it('changing the scheme after a posted invoice needs the owner', async () => {
    refused(await w.go(w.accountant, 'PATCH', `/api/projects/${landId}`, { gstScheme: 'residential_no_credit' }), 403, 'GST_SCHEME_NEEDS_OWNER');
    const p = ok(await w.go(w.owner, 'PATCH', `/api/projects/${landId}`, { gstScheme: 'residential_no_credit' }));
    expect(p.gstScheme).toBe('residential_no_credit');
    const back = ok(await w.go(w.owner, 'PATCH', `/api/projects/${landId}`, { gstScheme: 'land_sale' }));
    expect(back.gstScheme).toBe('land_sale');
    // A project with no posted invoice: the office sets it.
    const [fresh] = await w.db.insert(projects).values({ code: 'PLOTS-G2-NEW', name: 'Fictional new plots', type: 'development', stateCode: '23', siteAddress: 'Fictional' }).returning();
    ok(await w.go(w.accountant, 'PATCH', `/api/projects/${fresh!.id}`, { gstScheme: 'land_sale' }));
    // Read with none, a turnkey project is works with credit; a development project has none.
    const turnkey = ok(await w.go(w.owner, 'GET', `/api/projects/${w.projectId}`));
    expect(turnkey.gstSchemeShown).toBe('works_with_credit');
  });
});
