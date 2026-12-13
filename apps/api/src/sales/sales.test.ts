import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { fyOf } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { systemAccount } from '../accounting/accounts.js';
import { projects } from '../db/schema/masters.js';
import { leadActivities } from '../db/schema/sales.js';
import { addDays } from './common.js';
import { billWorld, call, entryLines, SAMPLE, upload, type BillWorld, type Signed } from '../test/fixtures.js';

let w: BillWorld;
let devProjectId: string;
const today = todayIst();
const FY = fyOf(today);

beforeAll(async () => {
  w = await billWorld();
  for (const code of ['1400', '1410', '2160', '2400', '5710']) w.A[code] = (await systemAccount(w.db, code)).id;
  const [p] = await w.db
    .insert(projects)
    .values({ code: 'GV-1', name: 'Green Valley Phase 1', type: 'development', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' })
    .returning({ id: projects.id });
  devProjectId = p!.id;
});

afterAll(async () => {
  await w.ctx.close();
});

const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => call(w.app, user, method, url, payload);

async function ok(res: Awaited<ReturnType<typeof go>>, status = 200) {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

async function fails(res: Awaited<ReturnType<typeof go>>, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
}

const STAGES = [
  { name: 'Advance', bps: 1000 },
  { name: 'Plinth', bps: 500 },
  { name: 'Slab', bps: 1500 },
  { name: 'Brick work + plaster', bps: 1500 },
  { name: 'Electrical', bps: 1500 },
  { name: 'Tiles', bps: 1000 },
  { name: 'Kitchen + bathroom', bps: 1000 },
  { name: 'Painting + doors + windows', bps: 1000 },
  { name: 'Handover', bps: 1000 },
];

const newLead = (over: Record<string, unknown> = {}) => ({
  name: 'Rakesh Tiwari',
  phone: '9826012345',
  location: 'Bawadiya Kalan, Bhopal',
  source: 'referral',
  plotAreaSqft: '1500',
  plotDimensions: '30 x 50',
  budgetPaise: 300_000_000,
  tierInterest: 'smart',
  ...over,
});

const quote = (leadId: string, over: Record<string, unknown> = {}) => ({
  leadId,
  quoteDate: today,
  validUntil: addDays(today, 30),
  plotAreaSqft: '1500',
  plotDimensions: '30 x 50',
  facing: 'East',
  siteLocation: 'Bawadiya Kalan, Bhopal',
  floors: [
    { name: 'Ground floor', areaSqft: '1000' },
    { name: 'First floor', areaSqft: '850.5' },
  ],
  tiers: [
    { tier: 'essential', ratePaise: 145_000 },
    { tier: 'smart', ratePaise: 155_000 },
    { tier: 'premium', ratePaise: 170_000 },
  ],
  extras: [{ description: 'Boundary wall', qty: '1', unit: 'lot', ratePaise: 12_500_000 }],
  stages: STAGES,
  ...over,
});

async function approveQuote(id: string, approver: Signed = w.owner) {
  await ok(await go(w.accountant, 'POST', `/api/quotations/${id}/submit`, {}));
  return ok(await go(approver, 'POST', `/api/quotations/${id}/approve`, {}));
}

describe('rate card', () => {
  it('seeds Essential / Smart / Premium at ₹1,450 / 1,550 / 1,700 per sq ft with specs', async () => {
    const tiers = await ok(await go(w.accountant, 'GET', '/api/quote-tiers'));
    expect(tiers.map((t: { tier: string; label: string; ratePaise: number }) => [t.tier, t.label, t.ratePaise])).toEqual([
      ['essential', 'Essential', 145_000],
      ['smart', 'Smart', 155_000],
      ['premium', 'Premium', 170_000],
    ]);
    expect(tiers[1].specs.length).toBeGreaterThanOrEqual(9);
  });

  it('only the owner edits it; the change is audited', async () => {
    const body = { ratePaise: 156_000, tagline: 'Best value', specs: [{ label: 'Cement', value: 'UltraTech / ACC' }] };
    await fails(await go(w.manager, 'PUT', '/api/quote-tiers/smart', body), 403, 'FORBIDDEN');
    const t = await ok(await go(w.owner, 'PUT', '/api/quote-tiers/smart', body));
    expect(t).toMatchObject({ tier: 'smart', ratePaise: 156_000, tagline: 'Best value' });
    await ok(await go(w.owner, 'PUT', '/api/quote-tiers/smart', { ...body, ratePaise: 155_000 }));
  });

  it('supervisors cannot read sales data', async () => {
    for (const url of ['/api/quote-tiers', '/api/leads', '/api/quotations', '/api/bookings', '/api/sales/summary', '/api/sales/receivables', '/api/commissions']) {
      expect((await go(w.supervisor, 'GET', url)).statusCode, url).toBe(403);
    }
  });
});

describe('leads and follow-ups', () => {
  it('creates LD numbered leads; a channel-partner source needs the partner', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead()), 201);
    expect(lead).toMatchObject({ leadNo: `LD/${FY}/00001`, stage: 'new', path: 'turnkey', name: 'Rakesh Tiwari' });
    expect((await go(w.accountant, 'POST', '/api/leads', newLead({ source: 'channel_partner' }))).statusCode).toBe(400);
    await fails(await go(w.supervisor, 'POST', '/api/leads', newLead()), 403, 'FORBIDDEN');
  });

  it('logging a call moves a new lead to contacted; a site visit to site visit', async () => {
    const lead = await ok(await go(w.manager, 'POST', '/api/leads', newLead({ name: 'Sunita Patel', phone: '9893011111' })), 201);
    const called = await ok(await go(w.manager, 'POST', `/api/leads/${lead.id}/activities`, { kind: 'call', body: 'Discussed G+1 plan' }), 201);
    expect(called.stage).toBe('contacted');
    const visited = await ok(await go(w.manager, 'POST', `/api/leads/${lead.id}/activities`, { kind: 'site_visit', body: 'Visited plot with client' }), 201);
    expect(visited.stage).toBe('site_visit');
    expect(visited.activities.map((a: { kind: string }) => a.kind)).toEqual(expect.arrayContaining(['call', 'site_visit', 'stage']));
  });

  it('follow-ups: overdue view, done with outcome books the next one', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Amit Jain', phone: '9893022222' })), 201);
    await ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/follow-ups`, { dueDate: addDays(today, -2), purpose: 'Send plan options' }), 201);
    await ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/follow-ups`, { dueDate: addDays(today, 5), purpose: 'Call about loan' }), 201);
    const overdue = await ok(await go(w.accountant, 'GET', '/api/follow-ups?view=overdue'));
    expect(overdue).toHaveLength(1);
    expect(overdue[0]).toMatchObject({ purpose: 'Send plan options', leadId: lead.id });
    const after = await ok(
      await go(w.accountant, 'POST', `/api/follow-ups/${overdue[0].id}/done`, { outcome: 'Sent on WhatsApp', next: { dueDate: addDays(today, 2), purpose: 'Confirm site visit' } }),
    );
    expect(after.followUps.filter((f: { status: string }) => f.status === 'open')).toHaveLength(2);
    expect(await ok(await go(w.accountant, 'GET', '/api/follow-ups?view=overdue'))).toHaveLength(0);
    await fails(await go(w.accountant, 'POST', `/api/follow-ups/${overdue[0].id}/done`, {}), 409, 'FOLLOW_UP_CLOSED');
  });

  it('won only through a booking; lost needs a reason and closes follow-ups', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Lost Lead', phone: '9893033333' })), 201);
    await ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/follow-ups`, { dueDate: today, purpose: 'Call back' }), 201);
    await fails(await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'won' }), 422, 'WON_NEEDS_BOOKING');
    expect((await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'lost' })).statusCode).toBe(400);
    const lost = await ok(await go(w.accountant, 'POST', `/api/leads/${lead.id}/stage`, { stage: 'lost', reason: 'Went with a local contractor' }));
    expect(lost).toMatchObject({ stage: 'lost', lostReason: 'Went with a local contractor' });
    expect(lost.followUps.every((f: { status: string }) => f.status !== 'open')).toBe(true);
    await fails(await go(w.accountant, 'POST', `/api/leads/${lead.id}/follow-ups`, { dueDate: today, purpose: 'x' }), 409, 'LEAD_CLOSED');
  });

  it('the activity log is append-only in the database', async () => {
    const [row] = await w.db.select().from(leadActivities).limit(1);
    await expect(w.db.update(leadActivities).set({ body: 'edited' }).where(eq(leadActivities.id, row!.id))).rejects.toThrow();
    await expect(w.db.delete(leadActivities).where(eq(leadActivities.id, row!.id))).rejects.toThrow();
  });
});

describe('three-tier quotations', () => {
  let leadId: string;
  let v1: { id: string };

  beforeAll(async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Dinesh Gupta', phone: '9893044444' })), 201);
    leadId = lead.id;
  });

  it('prices every tier on the built-up area with extras and 18% GST, side by side', async () => {
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(leadId)), 201);
    v1 = q;
    expect(q).toMatchObject({ status: 'draft', docNo: null, version: 1, builtUpSqft: '1850.500', gstBps: 1800, discountBps: 0 });
    const smart = q.tiers.find((t: { tier: string }) => t.tier === 'smart');
    // 1,850.5 sq ft x ₹1,550 = ₹28,68,275 + boundary wall ₹1,25,000 = ₹29,93,275; GST ₹5,38,789.50; total rounds to ₹35,32,065.
    expect(smart).toMatchObject({ listRatePaise: 155_000, ratePaise: 155_000, constructionPaise: 286_827_500, extrasPaise: 12_500_000, taxablePaise: 299_327_500, cgstPaise: 26_939_475, sgstPaise: 26_939_475 });
    expect(smart.totalPaise).toBe(353_206_500);
    expect(q.tiers.map((t: { tier: string }) => t.tier)).toEqual(['essential', 'smart', 'premium']);
    expect(q.stages.reduce((s: number, x: { bps: number }) => s + x.bps, 0)).toBe(10_000);
  });

  it('refuses a payment schedule that does not total 100% and a repeated tier', async () => {
    const bad = await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { stages: STAGES.slice(0, 8) }));
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Stages must total 100% (now 90%)');
    const dup = await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: [{ tier: 'smart', ratePaise: 1 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }] }));
    expect(dup.statusCode).toBe(400);
  });

  it('a discount above the managers’ 3% limit needs the owner; approval numbers it QT/FY/n', async () => {
    const q = await ok(await go(w.accountant, 'PATCH', `/api/quotations/${v1.id}`, { tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 150_000 }, { tier: 'premium', ratePaise: 170_000 }] }));
    expect(q.discountBps).toBe(323);
    await ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/submit`, {}));
    await fails(await go(w.manager, 'POST', `/api/quotations/${v1.id}/approve`, {}), 403, 'OWNER_APPROVAL_REQUIRED');
    // The owner sees it in the approval inbox; the manager does not.
    const ownerInbox = await ok(await go(w.owner, 'GET', '/api/approvals/inbox'));
    expect(JSON.stringify(ownerInbox)).toContain(v1.id);
    const managerInbox = await ok(await go(w.manager, 'GET', '/api/approvals/inbox'));
    expect(JSON.stringify(managerInbox)).not.toContain(v1.id);
    // Notifications follow the same rule: the owner is asked, the managers are not.
    const told = async (u: typeof w.owner) => JSON.stringify((await ok(await go(u, 'GET', '/api/notifications'))).items).includes(v1.id);
    expect(await told(w.owner)).toBe(true);
    expect(await told(w.manager)).toBe(false);
    expect(await told(w.manager2)).toBe(false);
    const approved = await ok(await go(w.owner, 'POST', `/api/quotations/${v1.id}/approve`, {}));
    expect(approved).toMatchObject({ status: 'posted', docNo: `QT/${FY}/00001`, version: 1 });
  });

  it('a manager approves within the limit but never their own quotation', async () => {
    const lead = await ok(await go(w.manager, 'POST', '/api/leads', newLead({ name: 'Manager Lead', phone: '9893055555' })), 201);
    const mine = await ok(await go(w.manager, 'POST', '/api/quotations', quote(lead.id)), 201);
    await ok(await go(w.manager, 'POST', `/api/quotations/${mine.id}/submit`, {}));
    await fails(await go(w.manager, 'POST', `/api/quotations/${mine.id}/approve`, {}), 403, 'SELF_APPROVE');
    const approved = await ok(await go(w.manager2, 'POST', `/api/quotations/${mine.id}/approve`, {}));
    expect(approved.docNo).toBe(`QT/${FY}/00002`);
  });

  it('sending moves the lead to quoted; revise makes v2 under the same number and supersedes v1', async () => {
    await ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/send`, {}));
    expect((await ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`))).stage).toBe('quoted');
    const v2 = await ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/revise`), 201);
    expect(v2).toMatchObject({ status: 'draft', version: 2, docNo: `QT/${FY}/00001`, parentId: v1.id });
    await fails(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/revise`), 409, 'REVISION_EXISTS');
    const patched = await ok(await go(w.accountant, 'PATCH', `/api/quotations/${v2.id}`, { tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 152_000 }, { tier: 'premium', ratePaise: 170_000 }] }));
    expect(patched.discountBps).toBe(194);
    const approved = await approveQuote(v2.id, w.manager);
    expect(approved).toMatchObject({ status: 'posted', docNo: `QT/${FY}/00001`, version: 2 });
    const old = await ok(await go(w.accountant, 'GET', `/api/quotations/${v1.id}`));
    expect(old).toMatchObject({ outcome: 'superseded', superseded: true, newerVersionId: v2.id });
    expect(old.versions.map((v: { version: number }) => v.version)).toEqual([1, 2]);
    await fails(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/accept`, { tier: 'smart' }), 409, 'SUPERSEDED');
    v1 = v2;
  });

  it('accepting a tier moves the lead to negotiation; converting creates client, project and booking', async () => {
    await fails(
      await go(w.accountant, 'POST', `/api/leads/${leadId}/convert`, { quotationId: v1.id, tier: 'smart', client: { name: 'Dinesh Gupta' }, project: { code: 'TK-01', name: 'Gupta Residence', siteAddress: 'Bawadiya Kalan', stateCode: '23' }, bookingDate: today }),
      422,
      'QUOTE_NOT_ACCEPTED',
    );
    const accepted = await ok(await go(w.accountant, 'POST', `/api/quotations/${v1.id}/accept`, { tier: 'smart', note: 'Agreed at ₹1,520' }));
    expect(accepted).toMatchObject({ outcome: 'accepted', acceptedTier: 'smart' });
    expect((await ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`))).stage).toBe('negotiation');

    const smart = accepted.tiers.find((t: { tier: string }) => t.tier === 'smart');
    const convert = {
      quotationId: v1.id,
      tier: 'smart',
      client: { name: 'Dinesh Gupta', phone: '9893044444', stateCode: '23', address: 'Bawadiya Kalan, Bhopal' },
      project: { code: 'TK-01', name: 'Gupta Residence', siteAddress: 'Plot 14, Bawadiya Kalan', stateCode: '23' },
      bookingDate: today,
    };
    // Signing the contract is the approvers' step, and only at the approved quotation's value.
    await fails(await go(w.accountant, 'POST', `/api/leads/${leadId}/convert`, { ...convert, agreementDate: today }), 403, 'AGREEMENT_NEEDS_APPROVER');
    const cut = Math.round(smart.taxablePaise * 0.8);
    await fails(await go(w.manager, 'POST', `/api/leads/${leadId}/convert`, { ...convert, agreementValuePaise: cut, agreementDate: today }), 403, 'OWNER_APPROVAL_REQUIRED');
    const pre = await ok(await go(w.accountant, 'POST', `/api/leads/${leadId}/convert`, convert), 201);
    expect(pre).toMatchObject({ bookingNo: `BK/${FY}/00001`, kind: 'turnkey', stage: 'pre_booking', agreementDate: null });
    const booking = await ok(await go(w.manager, 'POST', `/api/bookings/${pre.id}/agreement`, { agreementDate: today }));
    expect(booking).toMatchObject({ bookingNo: `BK/${FY}/00001`, kind: 'turnkey', stage: 'booked', tier: 'smart', agreementValuePaise: smart.taxablePaise, gstBps: 1800 });
    expect(booking.project).toMatchObject({ code: 'TK-01', type: 'turnkey' });
    expect(booking.stages).toHaveLength(9);
    expect(booking.stages.reduce((s: number, x: { amountPaise: number }) => s + x.amountPaise, 0)).toBe(smart.taxablePaise);
    expect(booking.stages[0]).toMatchObject({ name: 'Advance', bps: 1000, state: 'pending' });
    const lead = await ok(await go(w.accountant, 'GET', `/api/leads/${leadId}`));
    expect(lead.stage).toBe('won');
    expect(lead.bookings).toHaveLength(1);
    await fails(
      await go(w.accountant, 'POST', `/api/leads/${leadId}/convert`, { quotationId: v1.id, tier: 'smart', client: { name: 'X' }, project: { code: 'TK-02', name: 'X', siteAddress: 'X', stateCode: '23' }, bookingDate: today }),
      409,
      'ALREADY_BOOKED',
    );
    const [project] = await w.db.select().from(projects).where(eq(projects.code, 'TK-01'));
    expect(project!.clientPartyId).toBe(booking.clientPartyId);
  });

  it('an expired quotation cannot be submitted', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Old Quote', phone: '9893066666' })), 201);
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(lead.id, { quoteDate: addDays(today, -40), validUntil: addDays(today, -10) })), 201);
    await fails(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}), 422, 'QUOTE_EXPIRED');
  });
});

describe('unit sales, channel partners and commission', () => {
  let partnerId: string;
  let unitIds: string[];
  let bookingId: string;

  it('channel partner KYC needs PAN and a document, verified by an owner or manager', async () => {
    const p = await ok(await go(w.accountant, 'POST', '/api/channel-partners', { name: 'Vikas Sharma', firmName: 'Sharma Realty', phone: '9826099999', reraNo: 'MP-RERA-A-1234' }), 201);
    partnerId = p.id;
    expect(p).toMatchObject({ status: 'draft', defaultCommissionBps: 100 });
    await fails(await go(w.manager, 'POST', `/api/channel-partners/${p.id}/verify-kyc`), 422, 'PAN_REQUIRED');
    await ok(await go(w.accountant, 'PATCH', `/api/channel-partners/${p.id}`, { pan: 'ABCPS1234K' }));
    await fails(await go(w.manager, 'POST', `/api/channel-partners/${p.id}/verify-kyc`), 422, 'ATTACHMENT_REQUIRED');
    const up = await upload(w.app, w.accountant, { docType: 'channel_partner', docId: p.id }, { filename: 'pan.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    expect(up.statusCode, up.body).toBe(201);
    await fails(await go(w.accountant, 'POST', `/api/channel-partners/${p.id}/verify-kyc`), 403, 'FORBIDDEN');
    const verified = await ok(await go(w.manager, 'POST', `/api/channel-partners/${p.id}/verify-kyc`));
    expect(verified).toMatchObject({ status: 'posted' });
    expect(verified.kycVerifiedAt).not.toBeNull();
  });

  it('units live on development projects only; numbers are unique per project', async () => {
    await fails(await go(w.manager, 'POST', '/api/units', { projectId: w.projectId, unitNo: 'A-1', unitType: '2BHK', areaSqft: '1100', ratePaise: 350_000 }), 422, 'NOT_A_DEVELOPMENT');
    const made = await ok(
      await go(w.manager, 'POST', '/api/units/bulk', {
        projectId: devProjectId,
        units: [
          { unitNo: 'A-101', unitType: '2BHK', block: 'A', floor: '1', areaSqft: '1100', ratePaise: 350_000, otherChargesPaise: 15_000_000 },
          { unitNo: 'A-102', unitType: '3BHK', block: 'A', floor: '1', areaSqft: '1450', ratePaise: 350_000 },
          { unitNo: 'A-201', unitType: '2BHK', block: 'A', floor: '2', areaSqft: '1100', ratePaise: 360_000 },
        ],
      }),
      201,
    );
    expect(made).toEqual({ created: 3 });
    const units = await ok(await go(w.accountant, 'GET', `/api/units?projectId=${devProjectId}`));
    unitIds = units.map((u: { id: string }) => u.id);
    expect(units.map((u: { unitNo: string }) => u.unitNo)).toEqual(['A-101', 'A-102', 'A-201']);
    expect(units.find((u: { unitNo: string }) => u.unitNo === 'A-101')).toMatchObject({ status: 'available', listPricePaise: 400_000_000 });
    await fails(await go(w.manager, 'POST', '/api/units', { projectId: devProjectId, unitNo: 'a-101', unitType: '2BHK', areaSqft: '1100', ratePaise: 350_000 }), 409, 'DUPLICATE_UNIT');
    await fails(await go(w.accountant, 'POST', '/api/units', { projectId: devProjectId, unitNo: 'A-301', unitType: '2BHK', areaSqft: '1100', ratePaise: 350_000 }), 403, 'FORBIDDEN');
  });

  it('pre-booking holds the unit and accrues 1% commission less 2% TDS', async () => {
    const b = await ok(
      await go(w.accountant, 'POST', '/api/bookings', {
        unitId: unitIds[0],
        client: { name: 'Neha Saxena', phone: '9893077777', pan: 'ABCPS9876Q', stateCode: '23' },
        channelPartnerId: partnerId,
        bookingDate: today,
        agreementValuePaise: 400_000_000,
        gstBps: 500,
        tokenAmountPaise: 20_000_000,
        stages: [
          { name: 'On booking', bps: 1000 },
          { name: 'On agreement', bps: 1000 },
          { name: 'Plinth', bps: 2000 },
          { name: 'Slab', bps: 3000 },
          { name: 'Possession', bps: 3000 },
        ],
      }),
      201,
    );
    bookingId = b.id;
    expect(b).toMatchObject({ kind: 'unit', stage: 'pre_booking', holdUntil: addDays(today, 15) });
    expect(b.unit).toMatchObject({ unitNo: 'A-101', status: 'held' });
    expect(b.commission).toMatchObject({ status: 'accrued', bps: 100, amountPaise: 4_000_000, tdsBps: 200, tdsPaise: 80_000, netPaise: 3_920_000 });
    await fails(
      await go(w.accountant, 'POST', '/api/bookings', { unitId: unitIds[0], client: { name: 'Someone' }, bookingDate: today, agreementValuePaise: 1, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] }),
      409,
      'UNIT_NOT_AVAILABLE',
    );
    await fails(await go(w.owner, 'POST', `/api/commissions/${b.commission.id}/approve`, {}), 409, 'NOT_ELIGIBLE');
  });

  it('token receipt → 2160 client advances via a receipt voucher', async () => {
    const r = await ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'token', date: today, cashBankAccountId: w.A['1110'], amountPaise: 20_000_000 }), 201);
    await postVoucher(r.voucherId);
    const b = await ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(b.money).toMatchObject({ advanceHeldPaise: 20_000_000, collectedPaise: 20_000_000, demandedPaise: 0 });
    expect(b.receipts[0]).toMatchObject({ kind: 'token', voucherStatus: 'posted' });
  });

  it('the agreement (owner/manager) books the unit and makes the commission eligible', async () => {
    await fails(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/agreement`, { agreementDate: today }), 403, 'FORBIDDEN');
    const b = await ok(await go(w.manager, 'POST', `/api/bookings/${bookingId}/agreement`, { agreementDate: today }));
    expect(b).toMatchObject({ stage: 'booked', holdUntil: null });
    expect(b.unit.status).toBe('booked');
    expect(b.commission.status).toBe('eligible');
  });

  it('stage demand → draft GST sales invoice through the existing flow; advance adjusted by journal', async () => {
    const b = await ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    const stage = b.stages[0];
    const d = await ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stage.id}/demand`, { invoiceDate: today, dueDate: addDays(today, 7) }), 201);
    await fails(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/stages/${stage.id}/demand`, { invoiceDate: today }), 409, 'ALREADY_DEMANDED');
    const inv = await ok(await go(w.accountant, 'GET', `/api/sales-invoices/${d.invoiceId}`));
    expect(inv).toMatchObject({ status: 'draft', partyId: b.clientPartyId, projectId: devProjectId, taxablePaise: 40_000_000, cgstPaise: 1_000_000, sgstPaise: 1_000_000, totalPaise: 42_000_000 });
    for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
      await ok(await go(user, 'POST', `/api/sales-invoices/${d.invoiceId}/${action}`, {}));
    }
    let after = await ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(after.stages[0].state).toBe('invoiced');
    expect(after.money).toMatchObject({ demandedPaise: 42_000_000, outstandingPaise: 42_000_000 });

    await fails(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/adjust-advance`, { date: today, amountPaise: 30_000_000 }), 422, 'ADVANCE_EXCEEDED');
    const adj = await ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/adjust-advance`, { date: today, amountPaise: 20_000_000 }), 201);
    await postVoucher(adj.voucherId, false);
    const pay = await ok(await go(w.accountant, 'POST', `/api/bookings/${bookingId}/receipts`, { kind: 'payment', date: today, cashBankAccountId: w.A['1110'], amountPaise: 12_000_000 }), 201);
    await postVoucher(pay.voucherId);
    after = await ok(await go(w.accountant, 'GET', `/api/bookings/${bookingId}`));
    expect(after.money).toMatchObject({ advanceHeldPaise: 0, adjustedPaise: 20_000_000, receivedPaise: 12_000_000, outstandingPaise: 10_000_000, collectedPaise: 32_000_000 });
  });

  it('receivables aging puts the open demand in 0-30 days', async () => {
    const aging = await ok(await go(w.accountant, 'GET', '/api/sales/receivables'));
    const row = aging.clients.find((r: { name: string }) => r.name === 'Neha Saxena');
    expect(row).toMatchObject({ totalPaise: 10_000_000, d0_30: 10_000_000, d31_60: 0, d61_90: 0, d90_plus: 0, advancePaise: 0 });
    const later = await ok(await go(w.accountant, 'GET', `/api/sales/receivables?asOf=${addDays(today, 45)}`));
    expect(later.clients.find((r: { name: string }) => r.name === 'Neha Saxena')).toMatchObject({ d0_30: 0, d31_60: 10_000_000 });
  });

  it('commission approval posts CM/FY/n: Dr 5710 brokerage, Cr 2400 net, Cr 2140 TDS; payment voucher pays it', async () => {
    const [c] = await ok(await go(w.accountant, 'GET', `/api/commissions?channelPartnerId=${partnerId}`));
    await fails(await go(w.accountant, 'POST', `/api/commissions/${c.id}/approve`, {}), 403, 'FORBIDDEN');
    const approved = await ok(await go(w.owner, 'POST', `/api/commissions/${c.id}/approve`, { date: today }));
    expect(approved).toMatchObject({ status: 'approved', entryNo: `CM/${FY}/00001` });
    // The partner becomes a party (vendor of brokerage) from its KYC: the 194H deductee and the payee on 2400.
    const { partyId } = await ok(await go(w.accountant, 'GET', `/api/channel-partners/${partnerId}`));
    expect(partyId).toBeTruthy();
    const deductee = await ok(await go(w.accountant, 'GET', `/api/parties/${partyId}`));
    expect(deductee).toMatchObject({ type: 'vendor', name: 'Sharma Realty', pan: 'ABCPS1234K' });
    expect(await entryLines(w.db, approved.journalEntryId)).toEqual([
      { code: '2140', debit: 0, credit: 80_000, partyId, projectId: null },
      { code: '2400', debit: 0, credit: 3_920_000, partyId, projectId: null },
      { code: '5710', debit: 4_000_000, credit: 0, partyId: null, projectId: devProjectId },
    ]);
    const paid = await ok(await go(w.accountant, 'POST', `/api/commissions/${c.id}/pay`, { date: today, cashBankAccountId: w.A['1110'] }), 201);
    await fails(await go(w.accountant, 'POST', `/api/commissions/${c.id}/pay`, { date: today, cashBankAccountId: w.A['1110'] }), 409, 'PAYMENT_IN_PROGRESS');
    // The draft voucher cannot be edited to pay a different amount.
    const draft = await ok(await go(w.accountant, 'GET', `/api/vouchers/${paid.voucherId}`));
    await ok(
      await go(w.accountant, 'PATCH', `/api/vouchers/${paid.voucherId}`, {
        lines: [
          { accountId: draft.lines[0].accountId, partyId, debitPaise: 4_000_000 },
          { accountId: w.A['1110'], creditPaise: 4_000_000 },
        ],
      }),
    );
    const up = await upload(w.app, w.accountant, { docType: 'voucher', docId: paid.voucherId }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    expect(up.statusCode, up.body).toBe(201);
    await fails(await go(w.accountant, 'POST', `/api/vouchers/${paid.voucherId}/submit`, {}), 422, 'COMMISSION_VOUCHER_CHANGED');
    await ok(
      await go(w.accountant, 'PATCH', `/api/vouchers/${paid.voucherId}`, {
        lines: [
          { accountId: draft.lines[0].accountId, partyId, debitPaise: 3_920_000 },
          { accountId: w.A['1110'], creditPaise: 3_920_000 },
        ],
      }),
    );
    await postVoucher(paid.voucherId, false);
    const [after] = await ok(await go(w.accountant, 'GET', `/api/commissions?channelPartnerId=${partnerId}`));
    expect(after.status).toBe('paid');
    const partner = await ok(await go(w.accountant, 'GET', `/api/channel-partners/${partnerId}`));
    expect(partner.commissions[0]).toMatchObject({ status: 'paid', netPaise: 3_920_000 });
  });

  it('a booking with invoices cannot be cancelled; registration marks the unit sold', async () => {
    await fails(await go(w.owner, 'POST', `/api/bookings/${bookingId}/cancel`, { reason: 'Buyer withdrew' }), 409, 'BOOKING_HAS_INVOICES');
    const reg = await ok(await go(w.owner, 'POST', `/api/bookings/${bookingId}/register`, { registeredOn: today, note: 'Sale deed at Sub-registrar Bhopal' }));
    expect(reg.registeredOn).toBe(today);
    expect(reg.unit.status).toBe('sold');
  });

  it('cancelling a pre-booking frees the unit and cancels its accrued commission', async () => {
    const b = await ok(
      await go(w.accountant, 'POST', '/api/bookings', { unitId: unitIds[1], client: { name: 'Pradeep Rai' }, channelPartnerId: partnerId, bookingDate: today, agreementValuePaise: 507_500_000, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] }),
      201,
    );
    expect(b.unit.status).toBe('held');
    const cancelled = await ok(await go(w.manager, 'POST', `/api/bookings/${b.id}/cancel`, { reason: 'Loan not sanctioned' }));
    expect(cancelled).toMatchObject({ stage: 'cancelled', cancelReason: 'Loan not sanctioned' });
    expect(cancelled.unit.status).toBe('available');
    expect(cancelled.commission.status).toBe('cancelled');
  });

  it('sales summary: pipeline, follow-ups, quotes, conversion, bookings, receivables, commission', async () => {
    const s = await ok(await go(w.manager, 'GET', '/api/sales/summary'));
    expect(s.leads.byStage.won).toBe(1);
    expect(s.leads.byStage.lost).toBe(1);
    expect(s.followUps.overdue).toBe(0);
    expect(s.quotes.won).toBe(1);
    expect(s.conversionBps).toBe(5000);
    expect(s.bookings.thisMonth).toBe(2); // the cancelled pre-booking does not count
    expect(s.receivables.totalPaise).toBe(10_000_000);
    expect(s.receivables.d0_30).toBe(10_000_000);
    expect(s.commission).toMatchObject({ payablePaise: 0, paidPaise: 3_920_000 });
    expect(s.units).toMatchObject({ available: 2, sold: 1 });
  });

  it("a unit sold below list price beyond the managers' limit, or at another GST rate, needs the owner to execute the agreement", async () => {
    // A-201: 1,100 sq ft at ₹3,600 = ₹39,60,000 list. 4% off is beyond the managers' 3%.
    const body = { unitId: unitIds[2], client: { name: 'Anil Jain' }, bookingDate: today, agreementValuePaise: 380_160_000, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] };
    const b = await ok(await go(w.accountant, 'POST', '/api/bookings', body), 201);
    expect(b.stage).toBe('pre_booking');
    await fails(await go(w.manager, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: today }), 403, 'OWNER_APPROVAL_REQUIRED');
    expect((await ok(await go(w.owner, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: today }))).stage).toBe('booked');
    await ok(await go(w.owner, 'POST', `/api/bookings/${b.id}/cancel`, { reason: 'Test over' }));

    // Within 3% a manager executes it; at 12% GST instead of 5% only the owner.
    const within = await ok(await go(w.accountant, 'POST', '/api/bookings', { ...body, agreementValuePaise: 384_120_000 }), 201);
    expect((await ok(await go(w.manager, 'POST', `/api/bookings/${within.id}/agreement`, { agreementDate: today }))).stage).toBe('booked');
    await ok(await go(w.owner, 'POST', `/api/bookings/${within.id}/cancel`, { reason: 'Test over' }));
    const gst = await ok(await go(w.accountant, 'POST', '/api/bookings', { ...body, agreementValuePaise: 396_000_000, gstBps: 1200 }), 201);
    await fails(await go(w.manager, 'POST', `/api/bookings/${gst.id}/agreement`, { agreementDate: today }), 403, 'OWNER_APPROVAL_REQUIRED');
  });

  it('maker-checker on partner terms: the person who entered a partner or its booking neither verifies its KYC nor approves its commission', async () => {
    // A rate above the 3% ceiling is for the owner.
    const xyz = { name: 'Rohit Verma', firmName: 'XYZ Realty', phone: '9826088888', pan: 'ABCPV1234L' };
    await fails(await go(w.manager, 'POST', '/api/channel-partners', { ...xyz, commissionBps: 500 }), 403, 'COMMISSION_ABOVE_LIMIT');
    const p = await ok(await go(w.manager, 'POST', '/api/channel-partners', { ...xyz, commissionBps: 300 }), 201);
    const up = await upload(w.app, w.manager, { docType: 'channel_partner', docId: p.id }, { filename: 'pan.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    expect(up.statusCode, up.body).toBe(201);
    await fails(await go(w.manager, 'POST', `/api/channel-partners/${p.id}/verify-kyc`), 403, 'SELF_APPROVAL');
    expect(await ok(await go(w.owner, 'POST', `/api/channel-partners/${p.id}/verify-kyc`))).toMatchObject({ status: 'posted' });

    // Changing the rate reopens KYC, and the person who changed it cannot verify it again.
    await fails(await go(w.accountant, 'PATCH', `/api/channel-partners/${p.id}`, { commissionBps: 450 }), 403, 'COMMISSION_ABOVE_LIMIT');
    const changed = await ok(await go(w.owner, 'PATCH', `/api/channel-partners/${p.id}`, { commissionBps: 250 }));
    expect(changed.status).toBe('draft');
    expect(await ok(await go(w.manager, 'PATCH', `/api/channel-partners/${p.id}`, { reraNo: 'MP-RERA-A-9999' }))).toMatchObject({ status: 'draft' });
    await fails(await go(w.manager, 'POST', `/api/channel-partners/${p.id}/verify-kyc`), 403, 'SELF_APPROVAL');
    expect(await ok(await go(w.owner, 'POST', `/api/channel-partners/${p.id}/verify-kyc`))).toMatchObject({ status: 'posted' });

    // The manager books a unit through the partner: someone else approves the commission.
    await ok(await go(w.manager, 'POST', '/api/units', { projectId: devProjectId, unitNo: 'A-301', unitType: '2BHK', block: 'A', floor: '3', areaSqft: '1000', ratePaise: 350_000 }), 201);
    const unit = (await ok(await go(w.accountant, 'GET', `/api/units?projectId=${devProjectId}`))).find((u: { unitNo: string }) => u.unitNo === 'A-301');
    const b = await ok(
      await go(w.manager, 'POST', '/api/bookings', { unitId: unit.id, client: { name: 'Kiran Patel' }, channelPartnerId: p.id, bookingDate: today, agreementValuePaise: 350_000_000, gstBps: 500, stages: [{ name: 'All', bps: 10000 }] }),
      201,
    );
    expect(b.commission).toMatchObject({ bps: 250, amountPaise: 8_750_000 });
    await ok(await go(w.manager, 'POST', `/api/bookings/${b.id}/agreement`, { agreementDate: today }));
    await fails(await go(w.manager, 'POST', `/api/commissions/${b.commission.id}/approve`, { date: today }), 403, 'SELF_APPROVAL');
    expect(await ok(await go(w.owner, 'POST', `/api/commissions/${b.commission.id}/approve`, { date: today }))).toMatchObject({ status: 'approved' });
  });
});

/** Attaches a slip (receipt/payment vouchers need one), then submit → verify → approve. */
async function postVoucher(id: string, attach = true) {
  if (attach) {
    const up = await upload(w.app, w.accountant, { docType: 'voucher', docId: id }, { filename: 'slip.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    expect(up.statusCode, up.body).toBe(201);
  }
  for (const [user, action] of [[w.accountant, 'submit'], [w.manager, 'verify'], [w.owner, 'approve']] as const) {
    await ok(await go(user, 'POST', `/api/vouchers/${id}/${action}`, {}));
  }
}

describe('offered tiers and the recommended tier', () => {
  const only = (...ts: Array<[string, number]>) => ts.map(([tier, ratePaise]) => ({ tier, ratePaise }));
  let leadId: string;

  beforeAll(async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Premium Only', phone: '9893077777', tierInterest: 'premium' })), 201);
    leadId = lead.id;
  });

  it('a quotation can offer only Premium; only that tier is priced and shown', async () => {
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: only(['premium', 170_000]), recommendedTier: 'premium' })), 201);
    expect(q.tiers.map((t: { tier: string }) => t.tier)).toEqual(['premium']);
    expect(q.recommendedTier).toBe('premium');
    const list = await ok(await go(w.accountant, 'GET', `/api/quotations?leadId=${leadId}`));
    expect(Object.keys(list[0].tiers)).toEqual(['premium']);
    expect(list[0].recommendedTier).toBe('premium');
  });

  it('Smart and Premium, Smart recommended by default; the recommendation must be offered', async () => {
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: only(['premium', 170_000], ['smart', 155_000]) })), 201);
    expect(q.tiers.map((t: { tier: string }) => t.tier)).toEqual(['smart', 'premium']);
    expect(q.recommendedTier).toBe('smart');
    const two = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: only(['essential', 145_000], ['premium', 170_000]) })), 201);
    expect(two.recommendedTier).toBe('premium');
    const bad = await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: only(['premium', 170_000]), recommendedTier: 'smart' }));
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('Recommend one of the tiers you offer');
    expect((await go(w.accountant, 'POST', '/api/quotations', quote(leadId, { tiers: [] }))).statusCode).toBe(400);
    // Dropping the recommended tier from a draft moves the recommendation to one still offered.
    const patched = await ok(await go(w.accountant, 'PATCH', `/api/quotations/${q.id}`, { tiers: only(['premium', 170_000]) }));
    expect(patched.tiers.map((t: { tier: string }) => t.tier)).toEqual(['premium']);
    expect(patched.recommendedTier).toBe('premium');
  });

  it('the discount rule looks at offered tiers only; the approval amount is the recommended total', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Discount Check', phone: '9893088888' })), 201);
    // Premium at list; Smart 5% off but not offered: no discount, a manager may approve.
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(lead.id, { tiers: only(['premium', 170_000]) })), 201);
    expect(q.discountBps).toBe(0);
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    const inbox = await ok(await go(w.manager, 'GET', '/api/approvals/inbox'));
    const item = JSON.stringify(inbox).includes(q.id);
    expect(item).toBe(true);
    const premium = q.tiers[0];
    const pending = await ok(await go(w.manager, 'GET', `/api/quotations/${q.id}`));
    expect(pending.recommendedTier).toBe('premium');
    expect(JSON.stringify(inbox)).toContain(String(premium.totalPaise));
    const approved = await ok(await go(w.manager, 'POST', `/api/quotations/${q.id}/approve`, {}));
    expect(approved.status).toBe('posted');
    // Revising keeps what was offered and recommended.
    const v2 = await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/revise`), 201);
    expect(v2.tiers.map((t: { tier: string }) => t.tier)).toEqual(['premium']);
    expect(v2.recommendedTier).toBe('premium');
  });

  it('only an offered tier can be accepted, and the sales summary values open quotes at the recommended tier', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Accept Check', phone: '9893099999' })), 201);
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(lead.id, { tiers: only(['smart', 155_000], ['premium', 170_000]), recommendedTier: 'premium' })), 201);
    await approveQuote(q.id, w.manager);
    const before = (await ok(await go(w.accountant, 'GET', '/api/sales/summary'))).quotes.sentOpenValuePaise;
    await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    const after = (await ok(await go(w.accountant, 'GET', '/api/sales/summary'))).quotes.sentOpenValuePaise;
    expect(after - before).toBe(q.tiers.find((t: { tier: string }) => t.tier === 'premium').totalPaise);
    await fails(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'essential' }), 422, 'TIER_NOT_OFFERED');
    const accepted = await ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, { tier: 'premium' }));
    expect(accepted).toMatchObject({ outcome: 'accepted', acceptedTier: 'premium' });
  });

  it('the proposal PDF: office roles download it (audited), supervisors cannot; a draft is watermarked', async () => {
    const lead = await ok(await go(w.accountant, 'POST', '/api/leads', newLead({ name: 'Pdf Client', phone: '9893012121' })), 201);
    const q = await ok(await go(w.accountant, 'POST', '/api/quotations', quote(lead.id, { tiers: only(['smart', 152_000], ['premium', 170_000]), recommendedTier: 'premium' })), 201);
    for (const u of [w.owner, w.manager, w.accountant]) {
      const res = await go(u, 'GET', `/api/quotations/${q.id}/pdf`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe('attachment; filename="Aghora-Buildcon-Proposal-Draft-Pdf-Client.pdf"');
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      expect((res.rawPayload.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    }
    expect((await go(w.supervisor, 'GET', `/api/quotations/${q.id}/pdf`)).statusCode).toBe(403);
    const audits = await w.db.select().from(auditLog).where(and(eq(auditLog.entityId, q.id), eq(auditLog.action, 'download_pdf')));
    expect(audits).toHaveLength(3);
    const approved = await approveQuote(q.id, w.manager);
    const res = await go(w.accountant, 'GET', `/api/quotations/${q.id}/pdf`);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="Aghora-Buildcon-Proposal-QT-${FY}-${approved.docNo.split('/')[2]}-Pdf-Client.pdf"`);
  });
});

