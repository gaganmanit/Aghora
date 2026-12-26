import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { auditLog } from '../db/schema/documents.js';
import { bookingChosenOptions } from '../db/schema/sales.js';
import { setSetting } from '../masters/settings.js';
import { COMPANY_GSTIN, call, voucherWorld, type Signed, type VoucherWorld } from '../test/fixtures.js';
import { addDays } from './common.js';

/** Pass 13, 2.1 (research Q1): optional lines on a works quotation. Fictional names and rates. */
let w: VoucherWorld;
let seq = 0;
const today = todayIst();
const go = (user: Signed, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => call(w.app, user, method, path, body);
const ok = (res: { statusCode: number; body: string; json(): any }, status = 200) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
};

/** ₹40,000 of plaster, and a waterproofing coat of ₹6,000 if the client wants it. */
const LINES = [
  { trade: 'plaster', description: 'Internal plaster 12 mm', unit: 'sqft', qty: '1000', ratePaise: 4_000 },
  { trade: 'waterproofing', description: 'Waterproofing coat on the terrace', unit: 'sqft', qty: '300', ratePaise: 2_000, optional: true },
];

async function sentWorks(name: string, phone: string) {
  const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name, phone, source: 'referral', location: 'Kolar Road, Bhopal' }), 201);
  const q = ok(await go(w.accountant, 'POST', '/api/quotations', { leadId: lead.id, kind: 'works', quoteDate: today, validUntil: addDays(today, 30), lines: LINES, stages: [{ name: 'Start of work', bps: 5000 }, { name: 'On completion', bps: 5000 }] }), 201);
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/submit`, {}));
  ok(await go(w.owner, 'POST', `/api/quotations/${q.id}/approve`, {}));
  ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/send`, {}));
  return ok(await go(w.accountant, 'POST', `/api/quotations/${q.id}/accept`, {}));
}
const convert = (q: { id: string; leadId: string }, extra: Record<string, unknown> = {}) =>
  go(w.accountant, 'POST', `/api/leads/${q.leadId}/convert`, {
    quotationId: q.id, client: { partyId: w.clientId },
    project: { code: `OPT-${++seq}`, name: 'Fictional plaster job', siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
    bookingDate: today, ...extra,
  });

beforeAll(async () => {
  w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
});
afterAll(async () => {
  await w?.ctx.close();
});

describe('optional lines on a works quotation (Pass 13, 2.1)', () => {
  it('₹40,000 with a ₹6,000 option totals ₹40,000 + GST', async () => {
    const q = await sentWorks('Mrs A. Sharma (fictional)', '9826001301');
    expect(q.works).toMatchObject({ taxablePaise: 4_000_000, cgstPaise: 360_000, sgstPaise: 360_000, totalPaise: 4_720_000, optionalPaise: 600_000 });
    expect(q.lines.map((l: { optional: boolean; amountPaise: number }) => [l.optional, l.amountPaise])).toEqual([[false, 4_000_000], [true, 600_000]]);
  });

  it('booking with the option makes job lines of ₹46,000', async () => {
    const q = await sentWorks('Mr B. Gupta (fictional)', '9826001302');
    const optionId = q.lines[1].id;
    expect(optionId).toBeTruthy();
    const b = ok(await convert(q, { chosenOptionalLineIds: [optionId] }), 201);
    expect(b.agreementValuePaise).toBe(4_600_000);
    const job = ok(await go(w.owner, 'GET', `/api/bookings/${b.id}/job-lines`));
    const lines = job.lines ?? job;
    expect(lines.reduce((s: number, l: { amountPaise: number }) => s + l.amountPaise, 0)).toBe(4_600_000);
    expect(await w.db.select().from(bookingChosenOptions).where(eq(bookingChosenOptions.bookingId, b.id))).toHaveLength(1);
    const audits = await w.db.select().from(auditLog).where(eq(auditLog.entityId, b.id));
    expect(audits.some((a) => a.action === 'choose_options')).toBe(true);
  });

  it('without it, ₹40,000', async () => {
    const q = await sentWorks('Ms C. Joshi (fictional)', '9826001303');
    const b = ok(await convert(q), 201);
    expect(b.agreementValuePaise).toBe(4_000_000);
    const job = ok(await go(w.owner, 'GET', `/api/bookings/${b.id}/job-lines`));
    const lines = job.lines ?? job;
    expect(lines).toHaveLength(1);
    expect(lines[0].amountPaise).toBe(4_000_000);
  });

  it('a line that is not an option of this quotation is refused', async () => {
    const q = await sentWorks('Mr D. Verma (fictional)', '9826001304');
    const res = await convert(q, { chosenOptionalLineIds: [q.lines[0].id] });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('OPTION_NOT_ON_QUOTATION');
  });

  it('the share text lists the option under Optional', async () => {
    const q = await sentWorks('Mrs E. Rao (fictional)', '9826001305');
    const { text } = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}/share-text`));
    expect(text).toContain('₹47,200 including GST');
    expect(text).toContain('Optional, not included unless you ask:\nWaterproofing coat on the terrace ₹6,000');
    const hi = ok(await go(w.accountant, 'GET', `/api/quotations/${q.id}/share-text?lang=hi`));
    expect(hi.text).toContain('Waterproofing coat on the terrace ₹6,000');
  });

  it('a turnkey quotation refuses an optional line', async () => {
    const lead = ok(await go(w.accountant, 'POST', '/api/leads', { name: 'Mr F. Khan (fictional)', phone: '9826001306', source: 'referral' }), 201);
    const res = await go(w.accountant, 'POST', '/api/quotations', {
      leadId: lead.id, quoteDate: today, validUntil: addDays(today, 30), floors: [{ name: 'Ground floor', areaSqft: '1000' }],
      tiers: [{ tier: 'essential', ratePaise: 145_000 }, { tier: 'smart', ratePaise: 155_000 }, { tier: 'premium', ratePaise: 170_000 }],
      stages: [{ name: 'Advance', bps: 10000 }], lines: [LINES[1]],
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe('OPTIONAL_WORKS_ONLY');
  });

  it('the margin leaves out unchosen options', async () => {
    const q = await sentWorks('Mr G. Das (fictional)', '9826001307');
    const shown = ok(await go(w.owner, 'GET', `/api/quotations/${q.id}`));
    // Neither line has a cost (typed lines), so both are left out; the option is never counted at all.
    expect(shown.worksMargin).toMatchObject({ salePaise: 0, linesWithoutCost: 1 });
  });
});
