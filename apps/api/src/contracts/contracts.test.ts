import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { raBillAmounts } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { postEntry } from '../accounting/posting.js';
import { measurementBooks } from '../db/schema/contracts.js';
import { auditLog } from '../db/schema/documents.js';
import { parties, projects } from '../db/schema/masters.js';
import { attachReceipt, billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let ram: string; // GST-registered contractor in MP (billWorld's contractor)
let shyam: string; // unregistered labour contractor, individual PAN
let cement: string;
let plasterNorm: string;
let ramCard: { id: string; items: Array<{ id: string; description: string; ratePaise: number }> };
let wo: { id: string; items: Array<{ id: string; description: string; ratePaise: number; qty: string }> };

const ok = (res: { statusCode: number; body: string }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return JSON.parse(res.body);
};
const code = (res: { statusCode: number; body: string }) => JSON.parse(res.body).code as string;
const act = (u: Signed, path: string, id: string, action: string, comment?: string) =>
  call(w.app, u, 'POST', `/api/${path}/${id}/${action}`, comment ? { comment } : {});

/** The database refuses the change (trigger reject_locked_child). */
async function expectLocked(q: Promise<unknown>) {
  const err = await q.then(() => null, (e: Error & { cause?: Error }) => e);
  expect(err, 'expected the database to refuse').not.toBeNull();
  expect(String(err!.cause?.message ?? err!.message)).toMatch(/locked/);
}

async function photo(u: Signed, docType: string, docId: string) {
  ok(await upload(w.app, u, { docType, docId }, { filename: 'site.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' }), 201);
}

/** Pays the contractor a mobilisation advance: Dr 1140 (party) / Cr 1110 bank. */
async function payAdvance(contractorId: string, paise: number) {
  await w.db.transaction(async (tx) =>
    postEntry(
      tx,
      {
        date: '2026-12-02',
        narration: 'Mobilisation advance',
        sourceType: 'test',
        sourceId: randomUUID(),
        prefix: 'PV',
        lines: [
          { accountId: (await systemAccount(tx, '1140')).id, partyId: contractorId, debitPaise: paise },
          { accountId: (await systemAccount(tx, '1110')).id, creditPaise: paise },
        ],
      },
      { id: w.owner.id, role: 'owner' },
    ),
  );
}

const brickLines = (woItemId: string) => [
  { woItemId, location: 'Block A, ground floor', description: 'Outer wall, north', nos: '2', length: '10', breadth: '0.23', height: '3' },
  { woItemId, location: 'Block A, ground floor', description: 'Main door opening', length: '1', breadth: '0.23', height: '2.1', deduction: true },
];
const plasterLines = (woItemId: string) => [
  { woItemId, location: 'Block A, ground floor', description: 'Bedroom walls', nos: '4', length: '12', height: '3' },
  { woItemId, location: 'Block A, ground floor', description: 'Door opening', length: '1', height: '2.1', deduction: true },
];

async function verifiedMb(woId: string, date: string, lines: unknown[]) {
  const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: woId, mbDate: date, lines }), 201);
  await photo(w.supervisor, 'measurement', mb.id);
  ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
  return ok(await act(w.manager, 'measurements', mb.id, 'approve'));
}

beforeAll(async () => {
  w = await billWorld();
  ram = w.contractorId;
  cement = ok(await call(w.app, w.accountant, 'POST', '/api/items', { code: 'CEM', name: 'Cement OPC 53', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800 }), 201).id;
}, 60_000);

afterAll(async () => {
  await w?.ctx.close();
});

describe('contractors', () => {
  it('creates a contractor with its profile; TDS section follows the PAN', async () => {
    expect((await call(w.app, w.supervisor, 'POST', '/api/contractors', { name: 'X', profile: { model: 'labour_only' } })).statusCode).toBe(403);
    const c = ok(
      await call(w.app, w.accountant, 'POST', '/api/contractors', {
        name: 'Shyam Labour Contractor',
        pan: 'ABCPS1234K',
        phone: '9826012345',
        trade: 'Masonry',
        profile: { model: 'labour_only', trades: 'Masonry, Plaster' },
      }),
      201,
    );
    shyam = c.id;
    expect(c).toMatchObject({ type: 'contractor', name: 'Shyam Labour Contractor', suggestedTdsSection: '194C-IND' });
    expect(c.profile).toMatchObject({ model: 'labour_only', defaultRetentionBps: 500, tdsSection: '194C-IND' });

    const p = ok(await call(w.app, w.manager, 'PUT', `/api/contractors/${ram}/profile`, { model: 'both', trades: 'Civil', defaultRetentionBps: 500, tdsSection: '194C-OTH' }));
    expect(p.profile).toMatchObject({ model: 'both', tdsSection: '194C-OTH' });
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, ram));
    expect(audits.some((a) => a.entity === 'contractor_profiles')).toBe(true);
  });

  it('shows supervisors names only; the office sees balances', async () => {
    const sup = ok(await call(w.app, w.supervisor, 'GET', '/api/contractors'));
    expect(sup.length).toBeGreaterThanOrEqual(2);
    expect(sup[0].payablePaise).toBeUndefined();
    const office = ok(await call(w.app, w.accountant, 'GET', '/api/contractors'));
    expect(office.find((c: { id: string }) => c.id === ram)).toMatchObject({ payablePaise: 0, retentionHeldPaise: 0 });
    expect((await call(w.app, w.supervisor, 'GET', `/api/contractors/${ram}`)).statusCode).toBe(403);
  });
});

describe('norms and rate cards', () => {
  it('managers keep material norms; accountants cannot', async () => {
    const body = { name: 'Internal plaster 12 mm, 1:6', activityUom: 'sqft', itemId: cement, qtyPerUnit: '0.1', tolerancePct: 10 };
    expect((await call(w.app, w.accountant, 'POST', '/api/norms', body)).statusCode).toBe(403);
    plasterNorm = ok(await call(w.app, w.manager, 'POST', '/api/norms', body), 201).id;
    expect(code(await call(w.app, w.manager, 'POST', '/api/norms', body))).toBe('NORM_NAME_TAKEN');
    const list = ok(await call(w.app, w.supervisor, 'GET', '/api/norms'));
    expect(list[0]).toMatchObject({ name: body.name, itemName: 'Cement OPC 53', qtyPerUnit: '0.100' });
  });

  it('creates a rate card; only the owner changes an agreed rate', async () => {
    ramCard = ok(
      await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
        contractorId: ram,
        title: 'Ram Civil 2026-27',
        validFrom: '2026-11-01',
        items: [
          { description: 'Brickwork 230 mm in CM 1:6', uom: 'cum', measureType: 'volume', ratePaise: 550000, gstBps: 1800, sac: '995454' },
          { description: 'Internal plaster 12 mm, 1:6', uom: 'sqft', measureType: 'area', ratePaise: 2500, gstBps: 1800, sac: '995454', normId: plasterNorm },
          { description: 'Door frame fixing', uom: 'nos', measureType: 'count', ratePaise: 30000, gstBps: 1800 },
        ],
      }),
      201,
    );
    expect(ramCard.items).toHaveLength(3);
    const items = ramCard.items.map((i) => ({ id: i.id, description: i.description, uom: (i as never as { uom: string }).uom, measureType: (i as never as { measureType: string }).measureType, ratePaise: i.ratePaise, gstBps: 1800 }));
    const raised = items.map((i, n) => (n === 2 ? { ...i, ratePaise: 32000 } : i));
    expect(code(await call(w.app, w.accountant, 'PATCH', `/api/rate-cards/${ramCard.id}`, { items: raised }))).toBe('RATE_CHANGE_OWNER_ONLY');
    const after = ok(await call(w.app, w.owner, 'PATCH', `/api/rate-cards/${ramCard.id}`, { items: raised }));
    expect(after.items[2].ratePaise).toBe(32000);
    expect((await call(w.app, w.supervisor, 'GET', `/api/rate-cards/${ramCard.id}`)).statusCode).toBe(403);
  });
});

describe('work orders', () => {
  it('needs a profile matching the contract model', async () => {
    const [noProfile] = await w.db.insert(parties).values({ type: 'contractor', name: 'No Profile Co' }).returning({ id: parties.id });
    const res = await call(w.app, w.accountant, 'POST', '/api/work-orders', {
      contractorId: noProfile!.id,
      projectId: w.projectId,
      rateCardId: ramCard.id,
      contractModel: 'sqft_rate',
      title: 'x',
      woDate: '2026-12-01',
      retentionBps: 500,
      items: [{ rateItemId: ramCard.items[0]!.id, qty: '1' }],
    });
    expect(code(res)).toBe('CONTRACTOR_PROFILE_REQUIRED');
  });

  it('runs maker-checker; a rate override needs the approver to say why', async () => {
    wo = ok(
      await call(w.app, w.accountant, 'POST', '/api/work-orders', {
        contractorId: ram,
        projectId: w.projectId,
        rateCardId: ramCard.id,
        contractModel: 'sqft_rate',
        title: 'Brickwork and plaster, Block A',
        scope: 'All brickwork and internal plaster of Block A as per drawings A-101 to A-104.',
        woDate: '2026-12-01',
        startDate: '2026-12-02',
        endDate: '2027-03-31',
        retentionBps: 500,
        advancePaise: 5_000_000,
        advanceRecoveryBps: 1000,
        items: [
          { rateItemId: ramCard.items[0]!.id, qty: '100' },
          { rateItemId: ramCard.items[1]!.id, qty: '2000', ratePaise: 2400 },
        ],
        milestones: [
          { name: 'Ground floor walls', dueDate: '2026-12-31', shareBps: 3000 },
          { name: 'First floor walls', dueDate: '2027-02-15', shareBps: 4000 },
        ],
      }),
      201,
    );
    expect(wo).toMatchObject({ status: 'draft', valuePaise: 55_000_000 + 4_800_000, tdsSection: '194C-OTH', hasRateOverride: true });
    expect(wo.items[1]).toMatchObject({ ratePaise: 2400, cardRatePaise: 2500, rateOverride: true });

    ok(await act(w.accountant, 'work-orders', wo.id, 'submit'));
    expect((await act(w.accountant, 'work-orders', wo.id, 'verify')).statusCode).toBe(403);
    ok(await act(w.manager, 'work-orders', wo.id, 'verify'));
    expect(code(await act(w.owner, 'work-orders', wo.id, 'approve'))).toBe('RATE_OVERRIDE_COMMENT_REQUIRED');
    const issued = ok(await act(w.owner, 'work-orders', wo.id, 'approve', 'Plaster rate agreed at ₹24 for volume'));
    expect(issued).toMatchObject({ status: 'posted', docNo: 'WO/26-27/00001', workStatus: 'open' });
    expect(issued.issuedAt).toBeTruthy();
    wo = issued;
  });

  it('shows supervisors their sites’ issued orders without money', async () => {
    const list = ok(await call(w.app, w.supervisor, 'GET', '/api/work-orders'));
    expect(list.map((x: { id: string }) => x.id)).toEqual([wo.id]);
    expect(list[0].valuePaise).toBeUndefined();
    const one = ok(await call(w.app, w.supervisor, 'GET', `/api/work-orders/${wo.id}`));
    expect(one.items[0].ratePaise).toBeUndefined();
    expect(one.items[0]).toMatchObject({ qty: '100.000', uom: 'cum' });
  });

  it('marks milestones achieved (owner or manager)', async () => {
    const d = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    const m = d.milestones[0];
    expect((await call(w.app, w.accountant, 'POST', `/api/work-orders/${wo.id}/milestones/${m.id}/achieve`, { achievedOn: '2026-12-10' })).statusCode).toBe(403);
    const after = ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/milestones/${m.id}/achieve`, { achievedOn: '2026-12-10', note: 'Walls up to lintel' }));
    expect(after.milestones[0]).toMatchObject({ status: 'achieved', achievedOn: '2026-12-10' });
  });
});

describe('measurement book', () => {
  let mb1: { id: string };

  it('computes quantities with deductions and keeps the dimensions the item needs', async () => {
    const mb = ok(
      await call(w.app, w.supervisor, 'POST', '/api/measurements', {
        workOrderId: wo.id,
        mbDate: '2026-12-05',
        notes: 'Ground floor north side',
        lines: [...brickLines(wo.items[0]!.id), ...plasterLines(wo.items[1]!.id)],
      }),
      201,
    );
    mb1 = mb;
    expect(mb.lines.map((l: { qty: string }) => l.qty)).toEqual(['13.800', '-0.483', '144.000', '-2.100']);
    expect(mb.lines[2].breadth).toBeNull();
    const brick = mb.abstract.find((a: { woItemId: string }) => a.woItemId === wo.items[0]!.id);
    expect(brick).toMatchObject({ contractQty: '100.000', previousQty: '0.000', thisQty: '13.317', cumulativeQty: '13.317' });
  });

  it('refuses a missing dimension and a net negative item', async () => {
    const missing = await call(w.app, w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id,
      mbDate: '2026-12-05',
      lines: [{ woItemId: wo.items[0]!.id, length: '1', height: '1' }],
    });
    expect(code(missing)).toBe('MISSING_DIMENSION');
    const negative = await call(w.app, w.supervisor, 'POST', '/api/measurements', {
      workOrderId: wo.id,
      mbDate: '2026-12-05',
      lines: [{ woItemId: wo.items[1]!.id, length: '1', height: '1', deduction: true }],
    });
    expect(code(negative)).toBe('NEGATIVE_MEASUREMENT');
  });

  it('needs a photo; the writer cannot verify their own; verified sheets lock', async () => {
    expect(code(await act(w.supervisor, 'measurements', mb1.id, 'submit'))).toBe('PHOTO_REQUIRED');
    await photo(w.supervisor, 'measurement', mb1.id);
    ok(await act(w.supervisor, 'measurements', mb1.id, 'submit'));
    expect((await act(w.supervisor, 'measurements', mb1.id, 'approve')).statusCode).toBe(403);
    expect((await act(w.accountant, 'measurements', mb1.id, 'approve')).statusCode).toBe(403);
    const v = ok(await act(w.manager, 'measurements', mb1.id, 'approve'));
    expect(v).toMatchObject({ status: 'posted', docNo: 'MB/26-27/00001' });
    expect(v.verifiedAt).toBeTruthy();
    expect(code(await call(w.app, w.supervisor, 'PATCH', `/api/measurements/${mb1.id}`, { notes: 'x' }))).toBe('NOT_EDITABLE');
    await expectLocked(w.db.execute(sql`update measurement_lines set qty = 1 where mb_id = ${mb1.id}`));
  });

  it('shows progress on the work order', async () => {
    const d = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(d.items[0]).toMatchObject({ verifiedQty: '13.317', billedQty: '0.000', unbilledQty: '13.317' });
    expect(d.items[1]).toMatchObject({ verifiedQty: '141.900' });
  });
});

describe('RA bills', () => {
  let ra1: Record<string, any>;

  it('previews from verified, unbilled measurements; refuses advance not yet paid', async () => {
    const p = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}/ra-preview?billDate=2026-12-08`));
    expect(p.grossPaise).toBe(7_324_350 + 340_560);
    expect(p.advanceRecoveryPaise).toBe(0); // nothing on the 1140 ledger yet
    expect(p.measurements).toHaveLength(1);
    expect(p.lines[0]).toMatchObject({ contractQty: '100.000', prevQty: '0.000', thisQty: '13.317', cumulativeQty: '13.317' });
    const res = await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-08', advanceRecoveryPaise: 1000 });
    expect(code(res)).toBe('ADVANCE_NOT_PAID');
    expect((await call(w.app, w.supervisor, 'GET', `/api/work-orders/${wo.id}/ra-preview?billDate=2026-12-08`)).statusCode).toBe(403);
  });

  it('bills gross, GST, retention, advance, TDS and deductions to the paisa', async () => {
    await payAdvance(ram, 5_000_000);
    ra1 = ok(
      await call(w.app, w.accountant, 'POST', '/api/ra-bills', {
        workOrderId: wo.id,
        billDate: '2026-12-08',
        contractorBillNo: 'RCW/26/112',
        deductions: [{ kind: 'wastage', reason: 'Cement wastage over norm, 5 bags', amountPaise: 200_000 }],
      }),
      201,
    );
    const expected = raBillAmounts(
      [
        { qty: '13.317', ratePaise: 550000, gstBps: 1800 },
        { qty: '141.900', ratePaise: 2400, gstBps: 1800 },
      ],
      { interState: false, gstRegistered: true, retentionBps: 500, tdsBps: 200, advanceRecoveryPaise: 766_491, deductionsPaise: 200_000 },
    ).totals;
    expect(ra1).toMatchObject({
      status: 'draft',
      raSeq: 1,
      gstRegistered: true,
      interState: false,
      itcEligible: true,
      tdsSection: '194C-OTH',
      grossPaise: 7_664_910,
      cgstPaise: 689_842,
      sgstPaise: 689_842,
      igstPaise: 0,
      retentionPaise: 383_246,
      tdsPaise: 153_298,
      advanceRecoveryPaise: 766_491,
      deductionsPaise: 200_000,
      previousGrossPaise: 0,
    });
    expect(ra1.totalPaise).toBe(expected.totalPaise);
    expect(ra1.netPayablePaise).toBe(expected.netPayablePaise);
    expect(ra1.totalPaise % 100).toBe(0);
    expect(ra1.lines.map((l: { thisQty: string }) => l.thisQty)).toEqual(['13.317', '141.900']);
    expect(ra1.measurements.map((m: { id: string }) => m.id)).toHaveLength(1);
  });

  it('allows one open bill per work order and keeps billed sheets', async () => {
    expect(code(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-08' }))).toBe('OPEN_RA_BILL_EXISTS');
    const [mb] = await w.db.select().from(measurementBooks).where(eq(measurementBooks.raBillId, ra1.id));
    expect(code(await act(w.owner, 'measurements', mb!.id, 'cancel', 'wrong'))).toBe('MB_BILLED');
    expect((await call(w.app, w.supervisor, 'GET', `/api/ra-bills/${ra1.id}`)).statusCode).toBe(403);
    // On a bill still in approval: linked, but not numbered yet.
    const d = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(d.measurements.find((m: { id: string }) => m.id === mb!.id)).toMatchObject({ raBillId: ra1.id, raBillNo: null });
  });

  it('posts through maker-checker into the journal', async () => {
    ok(await act(w.accountant, 'ra-bills', ra1.id, 'submit'));
    ok(await act(w.manager, 'ra-bills', ra1.id, 'verify'));
    const posted = ok(await act(w.owner, 'ra-bills', ra1.id, 'approve'));
    expect(posted).toMatchObject({ status: 'posted', docNo: 'RA/26-27/00001' });
    const lines = await entryLines(w.db, posted.journalEntryId);
    const by = (c: string) => lines.filter((l) => l.code === c);
    expect(by('5300')).toEqual([{ code: '5300', debit: 7_664_910, credit: 0, partyId: null, projectId: w.projectId }]);
    expect(by('1170')[0]!.debit).toBe(689_842);
    expect(by('1171')[0]!.debit).toBe(689_842);
    expect(by('2110')[0]).toMatchObject({ credit: ra1.netPayablePaise, partyId: ram });
    expect(by('2150')[0]).toMatchObject({ credit: 383_246, partyId: ram });
    expect(by('2140')[0]).toMatchObject({ credit: 153_298, partyId: ram });
    expect(by('1140')[0]).toMatchObject({ credit: 766_491, partyId: ram });
    expect(by('5310')[0]).toMatchObject({ credit: 200_000, projectId: w.projectId });
    const dr = lines.reduce((s, l) => s + l.debit, 0);
    const cr = lines.reduce((s, l) => s + l.credit, 0);
    expect(dr).toBe(cr);
    await expectLocked(w.db.execute(sql`delete from ra_bill_deductions where ra_bill_id = ${ra1.id}`));

    const d = ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${wo.id}`));
    expect(d).toMatchObject({ retentionHeldPaise: 383_246, advanceOutstandingPaise: 5_000_000 - 766_491, billedGrossPaise: 7_664_910 });
    expect(d.items[0]).toMatchObject({ billedQty: '13.317', unbilledQty: '0.000' });
    expect(d.measurements.find((m: { raBillId: string | null }) => m.raBillId === ra1.id)).toMatchObject({ raBillNo: 'RA/26-27/00001' });
    const c = ok(await call(w.app, w.accountant, 'GET', `/api/contractors/${ram}`));
    expect(c).toMatchObject({ payablePaise: ra1.netPayablePaise, retentionHeldPaise: 383_246, advanceOutstandingPaise: 5_000_000 - 766_491 });
  });

  it("counts the bill's input credit in the month's GST and matches it to the contractor's invoice in GSTR-2B", async () => {
    const summary = ok(await call(w.app, w.accountant, 'GET', '/api/reports/gst-summary?month=2026-12'));
    expect(summary.input.totals).toEqual({ cgst: 689_842, sgst: 689_842, igst: 0 });
    expect(summary.input.rows).toEqual([
      { gstBps: 1800, head: 'cgst', taxablePaise: 7_664_910, taxPaise: 689_842 },
      { gstBps: 1800, head: 'sgst', taxablePaise: 7_664_910, taxPaise: 689_842 },
    ]);

    // Before the 2B arrives the bill is listed as not reported yet; then it matches by GSTIN + their bill number.
    ok(await call(w.app, w.accountant, 'POST', '/api/gst/reconcile', { period: '2026-12' }));
    let items = ok(await call(w.app, w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12')).items;
    expect(items).toEqual([expect.objectContaining({ status: 'missing_in_2b', raBillId: ra1.id, billId: null, invoiceNo: 'RCW/26/112', itcAtRiskPaise: 1_379_684 })]);
    const file = JSON.stringify({
      data: {
        gstin: '23AAAFA1234B1Z9',
        rtnprd: '122026',
        docdata: {
          b2b: [
            {
              ctin: '23ABCDE1234F1Z5',
              trdnm: 'Ram Civil Works',
              inv: [{ inum: 'RCW/26/112', typ: 'R', dt: '08-12-2026', val: 90_444.94, pos: '23', rev: 'N', itcavl: 'Y', items: [{ num: 1, rt: 18, txval: 76_649.1, igst: 0, cgst: 6_898.42, sgst: 6_898.42, cess: 0 }] }],
            },
          ],
        },
      },
    });
    ok(await call(w.app, w.accountant, 'POST', '/api/gst/gstr2b/import', { content: file, fileName: 'GSTR2B_122026.json' }), 201);
    items = ok(await call(w.app, w.accountant, 'GET', '/api/gst/reconciliation?period=2026-12')).items;
    expect(items).toEqual([expect.objectContaining({ status: 'matched', raBillId: ra1.id, partyId: ram, itcAtRiskPaise: 0 })]);
  });

  it('keeps the RA bill and measurements intact until a release using its retention is reversed', async () => {
    const handover = ok(await call(w.app, w.manager, 'POST', '/api/handovers', {
      projectId: w.projectId, unit: 'Completed wing', handoverDate: '2025-11-01', receivedBy: 'Test recipient',
      dlpMonths: 12, checklist: [{ label: 'Keys', handed: true }],
    }), 201);
    ok(await act(w.manager, 'handovers', handover.id, 'submit'));
    ok(await act(w.owner, 'handovers', handover.id, 'approve'));
    const payment = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment', date: '2026-12-08', projectId: w.projectId, narration: 'Release part of retention',
      lines: [
        { accountId: (await systemAccount(w.db, '2150')).id, partyId: ram, debitPaise: 10_000 },
        { accountId: w.A['1110'], creditPaise: 10_000 },
      ],
    }), 201);
    await attachReceipt(w, payment.id);
    ok(await act(w.accountant, 'vouchers', payment.id, 'submit'));
    ok(await act(w.manager, 'vouchers', payment.id, 'verify'));
    ok(await act(w.owner, 'vouchers', payment.id, 'approve'));
    expect(code(await act(w.owner, 'ra-bills', ra1.id, 'cancel', 'Disputed measurement'))).toBe('RETENTION_EXCEEDED');
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/ra-bills/${ra1.id}`)).status).toBe('posted');
    expect((await w.db.select().from(measurementBooks).where(eq(measurementBooks.raBillId, ra1.id))).length).toBeGreaterThan(0);
    expect(ok(await call(w.app, w.accountant, 'GET', `/api/contractors/${ram}`)).retentionHeldPaise).toBe(373_246);
    ok(await call(w.app, w.owner, 'POST', `/api/vouchers/${payment.id}/cancel`, { date: '2026-12-08', comment: 'Release withdrawn' }));
  });

  it('carries previous quantities into the next bill; cancels only the latest', async () => {
    await verifiedMb(wo.id, '2026-12-09', [{ woItemId: wo.items[0]!.id, location: 'Block A, first floor', length: '10', breadth: '0.23', height: '3' }]);
    const ra2 = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-10' }), 201);
    expect(ra2).toMatchObject({ raSeq: 2, previousGrossPaise: 7_664_910 });
    // A GST-registered contractor's own invoice number is needed before it goes for approval.
    expect(code(await act(w.accountant, 'ra-bills', ra2.id, 'submit'))).toBe('CONTRACTOR_BILL_NO_REQUIRED');
    expect(ra2.lines).toHaveLength(1);
    expect(ra2.lines[0]).toMatchObject({ prevQty: '13.317', thisQty: '6.900' });

    expect(code(await act(w.owner, 'ra-bills', ra1.id, 'cancel', 'Wrong rate'))).toBe('LATER_RA_BILL_EXISTS');
    ok(await act(w.accountant, 'ra-bills', ra2.id, 'discard'));
    const freed = await w.db.select().from(measurementBooks).where(eq(measurementBooks.workOrderId, wo.id));
    expect(freed.filter((m) => m.raBillId === ra2.id)).toHaveLength(0);

    const cancelled = ok(await act(w.owner, 'ra-bills', ra1.id, 'cancel', 'Plaster quantity disputed'));
    expect(cancelled.status).toBe('cancelled');
    const after = await w.db.select().from(measurementBooks).where(eq(measurementBooks.workOrderId, wo.id));
    expect(after.every((m) => m.raBillId === null)).toBe(true);
    const unbilledClose = await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Disputed contractor claim withdrawn' });
    expect(unbilledClose.statusCode).toBe(409);
    expect(code(unbilledClose)).toBe('UNBILLED_MEASUREMENTS');
    const c = ok(await call(w.app, w.accountant, 'GET', `/api/contractors/${ram}`));
    expect(c).toMatchObject({ payablePaise: 0, retentionHeldPaise: 0, advanceOutstandingPaise: 5_000_000 });
  });

  it('bills an unregistered labour contractor without GST at the individual TDS rate', async () => {
    const card = ok(
      await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
        contractorId: shyam,
        title: 'Shyam labour rates',
        validFrom: '2026-11-01',
        items: [{ description: 'Labour for brickwork', uom: 'cum', measureType: 'volume', ratePaise: 120000, gstBps: 0 }],
      }),
      201,
    );
    expect(
      code(
        await call(w.app, w.accountant, 'POST', '/api/work-orders', {
          contractorId: shyam,
          projectId: w.projectId,
          rateCardId: card.id,
          contractModel: 'sqft_rate',
          title: 'x',
          woDate: '2026-12-01',
          retentionBps: 0,
          items: [{ rateItemId: card.items[0].id, qty: '10' }],
        }),
      ),
    ).toBe('CONTRACT_MODEL_MISMATCH');
    const lwo = ok(
      await call(w.app, w.accountant, 'POST', '/api/work-orders', {
        contractorId: shyam,
        projectId: w.projectId,
        rateCardId: card.id,
        contractModel: 'labour_only',
        title: 'Brickwork labour, Block B',
        woDate: '2026-12-01',
        retentionBps: 0,
        items: [{ rateItemId: card.items[0].id, qty: '50' }],
      }),
      201,
    );
    ok(await act(w.accountant, 'work-orders', lwo.id, 'submit'));
    ok(await act(w.manager, 'work-orders', lwo.id, 'verify'));
    const lissued = ok(await act(w.owner, 'work-orders', lwo.id, 'approve'));
    await verifiedMb(lwo.id, '2026-12-06', [{ woItemId: lissued.items[0].id, length: '10', breadth: '0.23', height: '3' }]);
    const b = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: lwo.id, billDate: '2026-12-07', contractorBillNo: 'RCW/26/140' }), 201);
    expect(b).toMatchObject({ gstRegistered: false, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, grossPaise: 828_000, tdsBps: 100, tdsPaise: 8_280, retentionPaise: 0 });
    expect(b.netPayablePaise).toBe(828_000 - 8_280);
  });

  it('puts GST into cost where the project cannot take credit', async () => {
    await w.db.update(projects).set({ type: 'development' }).where(eq(projects.id, w.projectId));
    try {
      const r = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: wo.id, billDate: '2026-12-10', contractorBillNo: 'RCW/26/141' }), 201);
      expect(r.itcEligible).toBe(false);
      ok(await act(w.accountant, 'ra-bills', r.id, 'submit'));
      ok(await act(w.manager, 'ra-bills', r.id, 'verify'));
      const p = ok(await act(w.owner, 'ra-bills', r.id, 'approve'));
      const lines = await entryLines(w.db, p.journalEntryId);
      expect(lines.find((l) => l.code === '5300')!.debit).toBe(r.grossPaise + r.cgstPaise + r.sgstPaise);
      expect(lines.some((l) => l.code === '1170' || l.code === '1171')).toBe(false);
    } finally {
      await w.db.update(projects).set({ type: 'turnkey' }).where(eq(projects.id, w.projectId));
    }
  });
});

describe('closing and the summary', () => {
  it('will not close a work order with sheets awaiting verification', async () => {
    const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: '2026-12-11', lines: [{ woItemId: wo.items[0]!.id, length: '1', breadth: '0.23', height: '1' }] }), 201);
    expect(code(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Done' }))).toBe('OPEN_MEASUREMENTS');
    ok(await act(w.supervisor, 'measurements', mb.id, 'discard'));
  });

  it('reports work orders, bills, retention and measurements awaiting verification', async () => {
    const mb = ok(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: '2026-12-11', lines: [{ woItemId: wo.items[0]!.id, length: '2', breadth: '0.23', height: '1' }] }), 201);
    await photo(w.supervisor, 'measurement', mb.id);
    ok(await act(w.supervisor, 'measurements', mb.id, 'submit'));
    expect((await call(w.app, w.supervisor, 'GET', '/api/contracts/summary')).statusCode).toBe(403);
    const s = ok(await call(w.app, w.manager, 'GET', '/api/contracts/summary'));
    expect(s.workOrders.active).toBe(2);
    expect(s.measurements.awaitingVerification).toBe(1);
    expect(s.retentionHeldPaise).toBeGreaterThan(0);
    expect(s.raBills.approvedFy).toBe(1);
    expect(s.projects.find((p: { projectId: string }) => p.projectId === w.projectId)).toBeTruthy();
  });

  it('closes a work order with nothing open', async () => {
    const mbs = ok(await call(w.app, w.accountant, 'GET', `/api/measurements?workOrderId=${wo.id}&status=submitted`));
    for (const m of mbs) ok(await act(w.manager, 'measurements', m.id, 'reject', 'Remeasure'));
    for (const m of mbs) ok(await act(w.supervisor, 'measurements', m.id, 'discard'));
    const closed = ok(await call(w.app, w.manager, 'POST', `/api/work-orders/${wo.id}/close`, { reason: 'Block A brickwork complete' }));
    expect(closed).toMatchObject({ workStatus: 'closed', closeReason: 'Block A brickwork complete' });
    expect(code(await call(w.app, w.supervisor, 'POST', '/api/measurements', { workOrderId: wo.id, mbDate: '2026-12-11', lines: [{ woItemId: wo.items[0]!.id, length: '1', breadth: '1', height: '1' }] }))).toBe('WO_NOT_OPEN');
  });
});

describe('advance recovered across work orders', () => {
  it('two pending bills on different orders cannot both recover the same advance: approval re-checks 1140', async () => {
    const card = ok(
      await call(w.app, w.accountant, 'POST', '/api/rate-cards', {
        contractorId: shyam,
        title: 'Shyam labour rates, Block C',
        validFrom: '2026-11-01',
        items: [{ description: 'Labour for brickwork', uom: 'cum', measureType: 'volume', ratePaise: 120000, gstBps: 0 }],
      }),
      201,
    );
    const issue = async (title: string) => {
      const o = ok(
        await call(w.app, w.accountant, 'POST', '/api/work-orders', {
          contractorId: shyam, projectId: w.projectId, rateCardId: card.id, contractModel: 'labour_only', title, woDate: '2026-12-01',
          retentionBps: 0, advancePaise: 600_000, advanceRecoveryBps: 1000, items: [{ rateItemId: card.items[0].id, qty: '50' }],
        }),
        201,
      );
      ok(await act(w.accountant, 'work-orders', o.id, 'submit'));
      ok(await act(w.manager, 'work-orders', o.id, 'verify'));
      const issued = ok(await act(w.owner, 'work-orders', o.id, 'approve'));
      await verifiedMb(o.id, '2026-12-06', [{ woItemId: issued.items[0].id, length: '10', breadth: '0.23', height: '3' }]);
      return o.id as string;
    };
    const woA = await issue('Brickwork labour, Block C');
    const woB = await issue('Brickwork labour, Block D');
    // ₹6,000 paid as advance on the contractor's 1140 ledger; each bill tries to recover ₹5,000 of it.
    const before = (await ok(await call(w.app, w.accountant, 'GET', `/api/work-orders/${woA}`))).advancePaidPaise as number;
    await payAdvance(shyam, 600_000 - before);
    const bills = [];
    for (const woId of [woA, woB]) {
      const b = ok(await call(w.app, w.accountant, 'POST', '/api/ra-bills', { workOrderId: woId, billDate: '2026-12-07', advanceRecoveryPaise: 500_000 }), 201);
      ok(await act(w.accountant, 'ra-bills', b.id, 'submit'));
      ok(await act(w.manager, 'ra-bills', b.id, 'verify'));
      bills.push(b.id as string);
    }
    ok(await act(w.owner, 'ra-bills', bills[0]!, 'approve'));
    expect(code(await act(w.owner, 'ra-bills', bills[1]!, 'approve'))).toBe('ADVANCE_NOT_PAID');
  });
});
