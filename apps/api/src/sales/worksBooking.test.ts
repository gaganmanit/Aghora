import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultAgreement } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { salesInvoices } from '../db/schema/bills.js';
import { signedConstructionAgreements } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { agreementPdfFixture, uploadSignedAgreement } from './agreementFixture.js';
import { addDays } from './common.js';

/** Pass 11, 2b.6: a trade works quotation accepted whole, converted and demanded stage by stage. Fictional names and rates. */
let w: VoucherWorld;
let sequence = 0;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};
const refused = (res: { statusCode: number; body: string; json(): any }, status: number, code: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().code).toBe(code);
};

/** Three trades, ₹2,50,000 before GST: brickwork ₹75,000, plaster ₹75,000 and painting ₹1,00,000. */
const LINES = [
  { trade: 'brickwork', description: 'Brickwork 9 inch in CM 1:6', unit: 'cum', qty: '10', ratePaise: 750_000 },
  { trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '2500', ratePaise: 3_000 },
  { trade: 'painting', description: 'Plastic emulsion, 2 coats on putty', unit: 'sqft', qty: '4000', ratePaise: 2_500 },
];
const STAGES = [{ name: 'Start of work', bps: 4000 }, { name: 'Walls plastered', bps: 3000 }, { name: 'On completion', bps: 3000 }];

async function approvedWorks(name: string, phone: string) {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name, phone, source: 'referral', location: 'Kolar Road, Bhopal' }), 201);
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), siteLocation: 'Kolar Road, Bhopal', lines: LINES, stages: STAGES }), 201);
  expect(q.works.taxablePaise).toBe(25_000_000);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  return ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
}
const conversion = (q: { id: string }, extra: Record<string, unknown> = {}) => ({
  quotationId: q.id,
  client: { partyId: w.clientId },
  project: { code: 'WORKS-' + ++sequence, name: 'Fictional repaint and plaster', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
  bookingDate: today,
  ...extra,
});
const signedFields = (q: { id: string; version: number }, b: { agreementValuePaise: number }) => ({
  clientSigner: 'Fictional Client', aghoraSigner: 'Fictional Partner', clientSignedOn: today, aghoraSignedOn: today,
  clientConfirmed: 'true', aghoraConfirmed: 'true', quotationId: q.id, quotationVersion: String(q.version), agreementRevision: '0',
  taxablePaise: String(b.agreementValuePaise),
});

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('accepting and booking a works quotation (Pass 11, 2b.6)', () => {
  it('accept, convert and demand: the works total is the contract value', async () => {
    const sent = await approvedWorks('Mr H. Tiwari (fictional)', '9826000401');
    const accepted = ok(await go(w.accountant, 'POST', `/api/quotations/${sent.id}/accept`, { note: 'Accepted on a call' }));
    expect(accepted).toMatchObject({ outcome: 'accepted', acceptedTier: null });
    const lead = ok(await go(w.accountant, 'GET', `/api/leads/${sent.leadId}`));
    expect(lead.stage).toBe('negotiation');

    const b = ok(await go(w.owner, 'POST', `/api/leads/${sent.leadId}/convert`, conversion(sent)), 201);
    expect(b).toMatchObject({ kind: 'turnkey', tier: null, agreementValuePaise: 25_000_000, gstBps: 1800, stage: 'pre_booking' });
    expect(b.stages.map((s: { name: string; bps: number; amountPaise: number }) => [s.name, s.bps, s.amountPaise])).toEqual([
      ['Start of work', 4000, 10_000_000],
      ['Walls plastered', 3000, 7_500_000],
      ['On completion', 3000, 7_500_000],
    ]);

    const booked = ok(await uploadSignedAgreement(w.app, w.owner, b.id, signedFields(sent, b), agreementPdfFixture('Signed works quotation')));
    expect(booked.stage).toBe('booked');

    const first = b.stages[0];
    const { invoiceId } = ok(await go(w.accountant, 'POST', `/api/bookings/${b.id}/stages/${first.id}/demand`, { invoiceDate: today, earlyReason: 'Advance before work starts' }), 201);
    const [invoice] = await w.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId));
    // 40% of ₹2,50,000 is ₹1,00,000, with GST at 18%.
    expect(invoice).toMatchObject({ status: 'draft', taxablePaise: 10_000_000, cgstPaise: 900_000, sgstPaise: 900_000, totalPaise: 11_800_000 });
  });

  it('a tier on a works acceptance is refused', async () => {
    const sent = await approvedWorks('Mrs I. Pandey (fictional)', '9826000402');
    refused(await go(w.accountant, 'POST', `/api/quotations/${sent.id}/accept`, { tier: 'smart' }), 422, 'QUOTE_WORKS_NO_TIER');
  });

  it('a turnkey acceptance without a tier is refused', async () => {
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr J. Yadav (fictional)', phone: '9826000403', source: 'referral' }), 201);
    const q = ok(await go(w.accountant, 'POST', '/api/quotations', {
      leadId: lead.id, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }],
      stages: [{ name: 'Advance', bps: 10000 }],
    }), 201);
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
    ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
    ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
    refused(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, {}), 422, 'QUOTE_TIER_REQUIRED');
  });

  it('another contract value needs the owner', async () => {
    const sent = await approvedWorks('Ms K. Bhatt (fictional)', '9826000404');
    ok(await go(w.accountant, 'POST', `/api/quotations/${sent.id}/accept`, {}));
    // A tier on the conversion of a works quotation is refused too.
    refused(await go(w.owner, 'POST', `/api/leads/${sent.leadId}/convert`, conversion(sent, { tier: 'smart' })), 422, 'QUOTE_WORKS_NO_TIER');
    const b = ok(await go(w.accountant, 'POST', `/api/leads/${sent.leadId}/convert`, conversion(sent, { agreementValuePaise: 24_000_000 })), 201);
    expect(b.agreementValuePaise).toBe(24_000_000);
    refused(await uploadSignedAgreement(w.app, w.manager, b.id, signedFields(sent, b)), 403, 'OWNER_APPROVAL_REQUIRED');
    expect(ok(await uploadSignedAgreement(w.app, w.owner, b.id, signedFields(sent, b))).stage).toBe('booked');
  });

  it('the signed copy executes it with no tier', async () => {
    const sent = await approvedWorks('Mr L. Chauhan (fictional)', '9826000405');
    ok(await go(w.accountant, 'POST', `/api/quotations/${sent.id}/accept`, {}));
    const b = ok(await go(w.accountant, 'POST', `/api/leads/${sent.leadId}/convert`, conversion(sent)), 201);
    // A manager may execute it at the quoted works total.
    const booked = ok(await uploadSignedAgreement(w.app, w.manager, b.id, signedFields(sent, b)));
    expect(booked).toMatchObject({ stage: 'booked', tier: null, agreementDate: today });
    const [copy] = await w.db.select().from(signedConstructionAgreements).where(eq(signedConstructionAgreements.bookingId, b.id));
    expect(copy).toMatchObject({ tier: null, agreementRevision: 0, taxablePaise: 25_000_000 });
  });

  it('the agreement draft is refused', async () => {
    const sent = await approvedWorks('Mrs M. Rathore (fictional)', '9826000406');
    const state = ok(await go(w.owner, 'GET', `/api/quotations/${sent.id}/agreement`));
    expect(state.editable).toBe(false);
    refused(await go(w.owner, 'PUT', `/api/quotations/${sent.id}/agreement`, { revision: 0, basis: state.basis, draft: defaultAgreement('smart') }), 422, 'AGREEMENT_TURNKEY_ONLY');
  });

  it('review I-1: the final account by area is not offered for trade works', async () => {
    const sent = await approvedWorks('Mrs N. Saxena (fictional)', '9826000407');
    ok(await go(w.accountant, 'POST', `/api/quotations/${sent.id}/accept`, {}));
    const b = ok(await go(w.accountant, 'POST', `/api/leads/${sent.leadId}/convert`, conversion(sent)), 201);
    expect(ok(await uploadSignedAgreement(w.app, w.manager, b.id, signedFields(sent, b))).stage).toBe('booked');
    // By area it would value ₹2,50,000 of work at nothing and show a refund.
    refused(await go(w.accountant, 'GET', `/api/bookings/${b.id}/final-account`), 409, 'FINAL_ACCOUNT_BY_TRADE_LATER');
    refused(await go(w.accountant, 'PUT', `/api/bookings/${b.id}/final-account`, { floors: [{ name: 'As agreed', areaSqft: '0.001' }], ratePaise: 100 }), 409, 'FINAL_ACCOUNT_BY_TRADE_LATER');
    refused(await go(w.owner, 'POST', `/api/bookings/${b.id}/final-account/sign`, { signedOn: today }), 409, 'FINAL_ACCOUNT_BY_TRADE_LATER');
    // Review M-12: the bookings list says it is trade works.
    const listed = ok(await go(w.accountant, 'GET', '/api/bookings')).find((r: { id: string }) => r.id === b.id);
    expect(listed).toMatchObject({ kind: 'turnkey', tier: null, quotationKind: 'works' });
    // Re-review nit: handover readiness does not ask for a final account that cannot be signed yet.
    const read = ok(await go(w.owner, 'GET', `/api/dashboard/handover-readiness?projectId=${b.projectId}`));
    const house = read.projects.flatMap((p: { houses: Array<{ bookingId: string; gates: Array<{ id: string; detail: string }> }> }) => p.houses).find((h: { bookingId: string }) => h.bookingId === b.id);
    const money = house.gates.find((g: { id: string }) => g.id === 'client_money');
    expect(money.detail).toMatch(/\. Final account by trade: comes later$/);
    expect(money.detail).not.toContain('not signed');
  });
});
